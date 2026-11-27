const test = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzeSatellite,
  buildSearchPayload,
  calculateIndices,
  calculateRadarScore,
  classifyScl,
  pixelWindow,
  wgs84ToUtm
} = require('../utils/stacSatellite');

test('buildSearchPayload scopes Sentinel-2 to 60 days and cloud cover below 30%', () => {
  const now = new Date('2026-04-20T12:00:00.000Z');
  const geometry = { type: 'Point', coordinates: [119, -4] };
  const payload = buildSearchPayload('sentinel-2-l2a', geometry, 60, now);

  assert.equal(payload.datetime, '2026-02-19T12:00:00.000Z/2026-04-20T12:00:00.000Z');
  assert.deepEqual(payload.collections, ['sentinel-2-l2a']);
  assert.deepEqual(payload.intersects, geometry);
  assert.deepEqual(payload.query, { 'eo:cloud_cover': { lt: 30 } });
  assert.equal(buildSearchPayload('sentinel-1-grd', geometry, 30, now).query, undefined);
});

test('calculateIndices converts Sentinel integer reflectance and computes NDVI/EVI', () => {
  const result = calculateIndices({ red: 1000, nir: 6000, blue: 500 });

  assert.equal(result.ndvi, (0.6 - 0.1) / (0.6 + 0.1));
  assert.ok(result.evi > 0);
  assert.ok(result.optical_score > 0 && result.optical_score <= 100);
});

test('SCL prevents water/unclassified pixels from being treated as crops', () => {
  assert.equal(classifyScl(4).agricultural, true);
  assert.equal(classifyScl(5).agricultural, true);
  assert.equal(classifyScl(6).reason, 'water_or_unclassified_land');
  assert.equal(classifyScl(9).cloud_or_invalid, true);
});

test('radar-only fallback transparently fuses radar with historical cluster values', async () => {
  const result = await analyzeSatellite({
    geometry: { type: 'Point', coordinates: [119, -4] },
    historical: { ndvi: 0.6, evi: 0.3 },
    search: async collection => collection === 'sentinel-2-l2a' ? [] : [{}],
    readRadar: async () => ({ vv: -15, vh: -22, ratio: 0.5 })
  });

  assert.equal(result.tersedia, true);
  assert.equal(result.sumber_data, 'sentinel-1-grd+historical-cluster');
  assert.equal(result.ndvi, 0.6);
  assert.ok(result.sar_vv_vh);
  assert.equal(result.vegetation_score, (
    (0.7 * 0.6 + 0.3 * 0.3) * 100 +
    calculateRadarScore({ vv: -15, vh: -22 }) * 1
  ) / 2);
});

test('cloudy optical data falls back instead of failing satellite analysis', async () => {
  const result = await analyzeSatellite({
    geometry: { type: 'Point', coordinates: [119, -4] },
    historical: { ndvi: 0.4, evi: 0.2 },
    search: async collection => collection === 'sentinel-2-l2a' ? [{}] : [],
    readOptical: async () => ({ red: 1000, nir: 5000, blue: 500, scl: 9 })
  });

  assert.equal(result.tersedia, true);
  assert.equal(result.sumber_data, 'historical-cluster-only');
  assert.equal(result.ndvi, 0.4);
  assert.match(result.warnings[0], /cloud_or_invalid_pixel/);
});

test('reports when analysis is using a default baseline instead of historical data', async () => {
  const result = await analyzeSatellite({
    geometry: { type: 'Point', coordinates: [119, -4] },
    search: async () => []
  });

  assert.equal(result.sumber_data, 'default-baseline-only');
  assert.equal(result.vegetation_score, 42.5);
  assert.equal(result.ndvi, null);
  assert.equal(result.evi, null);
});

test('pixelWindow projects WGS84 positions to a COG UTM grid', () => {
  const projected = wgs84ToUtm([119, -4], 32750);
  const image = {
    getBoundingBox: () => [projected[0] - 100, projected[1] - 100, projected[0] + 100, projected[1] + 100],
    getGeoKeys: () => ({ ProjectedCSTypeGeoKey: 32750 }),
    getWidth: () => 200,
    getHeight: () => 200
  };

  assert.deepEqual(pixelWindow(image, [119, -4]), [100, 100, 101, 101]);
});
