const axios = require('axios');

const STAC_SEARCH_URL = 'https://earth-search.aws.element84.com/v1/search';
const STAC_TIMEOUT_MS = 10000;
const COG_TIMEOUT_MS = 12000;
const WGS84_A = 6378137;
const WGS84_ECC_SQUARED = 0.00669437999014;
const UTM_SCALE = 0.9996;
const CLOUD_SCL_CLASSES = new Set([0, 1, 3, 8, 9, 10, 11]);
const NON_AGRICULTURAL_SCL_CLASSES = new Set([2, 6, 7]);

function buildSearchPayload(collection, geometry, days, now = new Date()) {
  const end = new Date(now);
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  const payload = {
    collections: [collection],
    datetime: `${start.toISOString()}/${end.toISOString()}`,
    intersects: geometry,
    limit: 10,
    sortby: [{ field: 'properties.datetime', direction: 'desc' }
    ]
  };
  if (collection === 'sentinel-2-l2a') {
    payload.query = { 'eo:cloud_cover': { lt: 30 } };
  }
  return payload;
}

function reflectance(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.abs(number) > 1 ? number / 10000 : number;
}

function clamp(value, minimum = 0, maximum = 100) {
  return Math.max(minimum, Math.min(maximum, value));
}

function calculateIndices({ red, nir, blue }) {
  const redReflectance = reflectance(red);
  const nirReflectance = reflectance(nir);
  const blueReflectance = reflectance(blue);
  if ([redReflectance, nirReflectance, blueReflectance].some(value => value === null)) {
    throw new TypeError('Optical reflectance values must be finite.');
  }
  const ndviDenominator = nirReflectance + redReflectance;
  const eviDenominator = nirReflectance + (6 * redReflectance) -
    (7.5 * blueReflectance) + 1;
  const ndvi = ndviDenominator === 0
    ? null
    : (nirReflectance - redReflectance) / ndviDenominator;
  const evi = eviDenominator === 0
    ? null
    : 2.5 * (nirReflectance - redReflectance) / eviDenominator;
  if (ndvi === null || evi === null || !Number.isFinite(ndvi) || !Number.isFinite(evi)) {
    throw new TypeError('Optical reflectance values cannot produce valid vegetation indices.');
  }
  const boundedNdvi = clamp(ndvi, -1, 1);
  const boundedEvi = clamp(evi, -1, 1);
  return {
    ndvi: boundedNdvi,
    evi: boundedEvi,
    optical_score: clamp((0.7 * boundedNdvi + 0.3 * boundedEvi) * 100)
  };
}

function normalizeSclClass(value) {
  if (value === null || value === undefined || value === '') return null;
  const scl = Number(value);
  return Number.isInteger(scl) ? scl : null;
}

function classifyScl(value) {
  const scl = normalizeSclClass(value);
  if (scl === null) return { agricultural: false, cloud_or_invalid: true, reason: 'scl_unavailable' };
  if (NON_AGRICULTURAL_SCL_CLASSES.has(scl)) {
    return { agricultural: false, cloud_or_invalid: false, reason: 'water_or_unclassified_land' };
  }
  if (CLOUD_SCL_CLASSES.has(scl)) {
    return { agricultural: false, cloud_or_invalid: true, reason: 'cloud_or_invalid_pixel' };
  }
  if (scl === 4 || scl === 5) {
    return { agricultural: true, cloud_or_invalid: false, reason: null };
  }
  return { agricultural: false, cloud_or_invalid: true, reason: 'unsupported_scl_class' };
}

function valueToDecibels(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return number > 0 ? 10 * Math.log10(number) : number;
}

function calculateRadarScore(sar) {
  if (
    !sar ||
    sar.vv === null || sar.vv === undefined || sar.vv === '' ||
    sar.vh === null || sar.vh === undefined || sar.vh === '' ||
    !Number.isFinite(Number(sar.vv)) || !Number.isFinite(Number(sar.vh))
  ) {
    return null;
  }
  const vv = valueToDecibels(sar.vv);
  const vh = valueToDecibels(sar.vh);
  if (vv === null || vh === null) return null;
  const vvScore = clamp((vv + 25) * 4);
  const vhScore = clamp((vh + 35) * 4);
  return (0.6 * vvScore) + (0.4 * vhScore);
}

function getUtmZone(longitude) {
  return Math.min(60, Math.max(1, Math.floor((longitude + 180) / 6) + 1));
}

function wgs84ToUtm([longitude, latitude], projectedEpsg) {
  let zone = getUtmZone(longitude);
  let northernHemisphere = latitude >= 0;
  if (projectedEpsg >= 32601 && projectedEpsg <= 32660) {
    zone = projectedEpsg - 32600;
    northernHemisphere = true;
  } else if (projectedEpsg >= 32701 && projectedEpsg <= 32760) {
    zone = projectedEpsg - 32700;
    northernHemisphere = false;
  }

  const latitudeRadians = latitude * Math.PI / 180;
  const longitudeRadians = longitude * Math.PI / 180;
  const centralMeridianRadians = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
  const eccentricityPrimeSquared = WGS84_ECC_SQUARED / (1 - WGS84_ECC_SQUARED);
  const n = WGS84_A / Math.sqrt(1 - WGS84_ECC_SQUARED * Math.sin(latitudeRadians) ** 2);
  const t = Math.tan(latitudeRadians) ** 2;
  const c = eccentricityPrimeSquared * Math.cos(latitudeRadians) ** 2;
  const a = Math.cos(latitudeRadians) * (longitudeRadians - centralMeridianRadians);
  const m = WGS84_A * (
    (1 - WGS84_ECC_SQUARED / 4 - 3 * WGS84_ECC_SQUARED ** 2 / 64 -
      5 * WGS84_ECC_SQUARED ** 3 / 256) * latitudeRadians -
    (3 * WGS84_ECC_SQUARED / 8 + 3 * WGS84_ECC_SQUARED ** 2 / 32 +
      45 * WGS84_ECC_SQUARED ** 3 / 1024) * Math.sin(2 * latitudeRadians) +
    (15 * WGS84_ECC_SQUARED ** 2 / 256 +
      45 * WGS84_ECC_SQUARED ** 3 / 1024) * Math.sin(4 * latitudeRadians) -
    (35 * WGS84_ECC_SQUARED ** 3 / 3072) * Math.sin(6 * latitudeRadians)
  );
  const easting = UTM_SCALE * n * (
    a + (1 - t + c) * a ** 3 / 6 +
      (5 - 18 * t + t ** 2 + 72 * c - 58 * eccentricityPrimeSquared) * a ** 5 / 120
  ) + 500000;
  let northing = UTM_SCALE * (
    m + n * Math.tan(latitudeRadians) * (
      a ** 2 / 2 +
      (5 - t + 9 * c + 4 * c ** 2) * a ** 4 / 24 +
      (61 - 58 * t + t ** 2 + 600 * c - 330 * eccentricityPrimeSquared) * a ** 6 / 720
    )
  );
  if (!northernHemisphere) northing += 10000000;
  return [easting, northing];
}

function pixelWindow(image, coordinates) {
  const [minX, minY, maxX, maxY] = image.getBoundingBox();
  const width = typeof image.getWidth === 'function' ? image.getWidth() : image.width;
  const height = typeof image.getHeight === 'function' ? image.getHeight() : image.height;
  if (
    !coordinates.every(Number.isFinite) ||
    ![minX, minY, maxX, maxY].every(Number.isFinite) ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0 || maxX <= minX || maxY <= minY
  ) return null;
  const geoKeys = image.getGeoKeys ? image.getGeoKeys() : {};
  const projectedEpsg = Number(geoKeys.ProjectedCSTypeGeoKey || 0);
  const projectedCoordinates = Math.abs(maxX) > 180 || Math.abs(maxY) > 90
    ? wgs84ToUtm(coordinates, projectedEpsg)
    : coordinates;
  const [x, y] = projectedCoordinates;
  const column = Math.floor((x - minX) / (maxX - minX) * width);
  const row = Math.floor((maxY - y) / (maxY - minY) * height);
  if (column < 0 || column >= width || row < 0 || row >= height) return null;
  return [column, row, column + 1, row + 1];
}

function isAllowedCogUrl(href) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' &&
      (url.hostname.endsWith('.amazonaws.com') || url.hostname.endsWith('.element84.com'));
  } catch {
    return false;
  }
}

async function readCogSample(href, coordinates) {
  if (!isAllowedCogUrl(href)) throw new Error('STAC COG asset URL is not an allowed HTTPS host.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), COG_TIMEOUT_MS);
  try {
    const { fromUrl } = await import('geotiff');
    const tiff = await fromUrl(href, {}, controller.signal);
    const image = await tiff.getImage();
    const window = pixelWindow(image, coordinates);
    if (!window) return null;
    const rasters = await image.readRasters({
      window,
      samples: [0],
      signal: controller.signal
    });
    const value = Number(rasters[0]?.[0]);
    return Number.isFinite(value) ? value : null;
  } finally {
    clearTimeout(timeout);
  }
}

function getRepresentativeCoordinate(geometry) {
  if (geometry?.type === 'Point' && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.slice(0, 2);
  }
  if (geometry?.type === 'Polygon' && Array.isArray(geometry.coordinates?.[0])) {
    const ring = geometry.coordinates[0].slice(0, -1);
    if (ring.length === 0) return null;
    return [
      ring.reduce((sum, point) => sum + point[0], 0) / ring.length,
      ring.reduce((sum, point) => sum + point[1], 0) / ring.length
    ];
  }
  return null;
}

async function readOpticalAssets(item, coordinates, readSample = readCogSample) {
  const assetNames = ['red', 'nir', 'blue', 'scl'];
  const samples = await Promise.all(assetNames.map(async name => {
    const href = item.assets?.[name]?.href;
    if (!href) throw new Error(`Sentinel-2 asset ${name} is unavailable.`);
    return readSample(href, coordinates);
  }));
  if (samples.some(value => value === null)) return null;
  return { red: samples[0], nir: samples[1], blue: samples[2], scl: samples[3] };
}

async function readRadarAssets(item, coordinates, readSample = readCogSample) {
  const [vv, vh] = await Promise.all(['vv', 'vh'].map(async name => {
    const href = item.assets?.[name]?.href;
    if (!href) return null;
    return readSample(href, coordinates);
  }));
  if (vv === null || vh === null) return null;
  return { vv, vh, ratio: vv / vh };
}

async function searchCollection(collection, geometry, days, {
  httpClient = axios,
  now = new Date()
} = {}) {
  const payload = buildSearchPayload(collection, geometry, days, now);
  const response = await httpClient.post(STAC_SEARCH_URL, payload, {
    timeout: STAC_TIMEOUT_MS,
    headers: { 'Content-Type': 'application/json' }
  });
  return Array.isArray(response.data?.features) ? response.data.features : [];
}

function historicalIndices(historical) {
  const ndvi = historical?.ndvi !== null && historical?.ndvi !== undefined &&
    historical?.ndvi !== '' && Number.isFinite(Number(historical.ndvi))
    ? Number(historical.ndvi)
    : 0.5;
  const evi = historical?.evi !== null && historical?.evi !== undefined &&
    historical?.evi !== '' && Number.isFinite(Number(historical.evi))
    ? Number(historical.evi)
    : 0.25;
  return {
    ndvi,
    evi,
    optical_score: clamp((0.7 * ndvi + 0.3 * evi) * 100)
  };
}

async function analyzeSatellite({
  geometry,
  coordinates = getRepresentativeCoordinate(geometry),
  historical,
  now = new Date(),
  httpClient = axios,
  search = (collection, shape, days) => searchCollection(collection, shape, days, { httpClient, now }),
  readSample = readCogSample,
  readOptical = (item, point) => readOpticalAssets(item, point, readSample),
  readRadar = (item, point) => readRadarAssets(item, point, readSample)
}) {
  if (!geometry || !coordinates || coordinates.length < 2) {
    throw new TypeError('A GeoJSON geometry and representative coordinate are required.');
  }
  const warnings = [];
  let optical = null;
  let radar = null;
  let rejectedLand = null;

  try {
    const items = await search('sentinel-2-l2a', geometry, 60);
    for (const item of items) {
      try {
        const bands = await readOptical(item, coordinates);
        if (!bands) continue;
        const classification = classifyScl(bands.scl);
        if (classification.reason === 'water_or_unclassified_land') {
          rejectedLand = { scl: normalizeSclClass(bands.scl), reason: classification.reason };
          break;
        }
        if (!classification.agricultural) {
          warnings.push(`Sentinel-2 pixel tidak dapat dipakai: ${classification.reason}.`);
          continue;
        }
        optical = { ...calculateIndices(bands), scl: normalizeSclClass(bands.scl) };
        break;
      } catch (error) {
        warnings.push(`COG Sentinel-2 gagal dibaca: ${error.message}`);
      }
    }
  } catch (error) {
    warnings.push(`STAC Sentinel-2 tidak tersedia: ${error.message}`);
  }

  if (rejectedLand) {
    return {
      tersedia: false,
      ditolak: true,
      alasan_penolakan: rejectedLand.reason,
      scl: rejectedLand.scl,
      sumber_data: 'sentinel-2-l2a',
      warnings
    };
  }

  try {
    const items = await search('sentinel-1-grd', geometry, 30);
    for (const item of items) {
      try {
        radar = await readRadar(item, coordinates);
        if (radar) break;
      } catch (error) {
        warnings.push(`COG Sentinel-1 gagal dibaca: ${error.message}`);
      }
    }
  } catch (error) {
    warnings.push(`STAC Sentinel-1 tidak tersedia: ${error.message}`);
  }

  if (radar) {
    radar = {
      ...radar,
      ratio: Number(radar.vh) === 0 ? null : Number(radar.vv) / Number(radar.vh)
    };
  }
  const historic = historicalIndices(historical);
  const hasHistoricalNdvi = historical?.ndvi !== null && historical?.ndvi !== undefined &&
    historical?.ndvi !== '' && Number.isFinite(Number(historical.ndvi));
  const hasHistoricalEvi = historical?.evi !== null && historical?.evi !== undefined &&
    historical?.evi !== '' && Number.isFinite(Number(historical.evi));
  const hasHistorical = hasHistoricalNdvi || hasHistoricalEvi;
  const radarScore = calculateRadarScore(radar);
  const resultIndices = optical || (hasHistorical
    ? {
      ndvi: hasHistoricalNdvi ? Number(historical.ndvi) : null,
      evi: hasHistoricalEvi ? Number(historical.evi) : null,
      optical_score: historic.optical_score
    }
    : { ndvi: null, evi: null, optical_score: historic.optical_score });
  let vegetationScore = resultIndices.optical_score;
  let source = optical
    ? 'sentinel-2-l2a'
    : (hasHistorical ? 'historical-cluster-only' : 'default-baseline-only');

  if (optical && radar) {
    vegetationScore = 0.8 * vegetationScore + 0.2 * radarScore;
    source = 'sentinel-2-l2a+sentinel-1-grd';
  } else if (!optical && radar) {
    vegetationScore = 0.5 * historic.optical_score + 0.5 * radarScore;
    source = hasHistorical
      ? 'sentinel-1-grd+historical-cluster'
      : 'sentinel-1-grd+default-history';
  }

  return {
    tersedia: true,
    ditolak: false,
    ndvi: resultIndices.ndvi,
    evi: resultIndices.evi,
    sar_vv_vh: radar,
    vegetation_score: clamp(vegetationScore),
    scl: optical?.scl ?? null,
    anti_fraud_status: optical ? 'lolos_scl' : 'perlu_verifikasi_manual',
    sumber_data: source,
    warnings
  };
}

module.exports = {
  STAC_SEARCH_URL,
  analyzeSatellite,
  buildSearchPayload,
  calculateIndices,
  calculateRadarScore,
  classifyScl,
  getRepresentativeCoordinate,
  isAllowedCogUrl,
  pixelWindow,
  readCogSample,
  searchCollection,
  wgs84ToUtm
};
