const express = require('express');
const xml2js = require('xml2js');
const axios = require('axios');
const User = require('../models/User');
const ClusterSatelliteAudit = require('../models/ClusterSatelliteAudit');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { hitungLYRI } = require('../services/lyri.service');
const { hitungSkorPortofolio } = require('../utils/portfolioScore');
const { analyzeSatellite } = require('../utils/stacSatellite');
const { calculateBufferMetrics, calculateYieldProjection } = require('../utils/clusterMetrics');
const { isPointInsidePolygon, validatePolygon } = require('../utils/geo');
const { workspaceFilter } = require('../utils/workspace');
const ledger = require('../services/ledger.service');

const router = express.Router();

function getFarmerGeometry(farmer) {
  if (farmer.lahan_polygon) {
    const polygon = farmer.lahan_polygon.toObject
      ? farmer.lahan_polygon.toObject()
      : farmer.lahan_polygon;
    if (polygon.type === 'Polygon' && Array.isArray(polygon.coordinates)) return polygon;
  }
  const { lat, lng } = farmer.koordinat_lokasi || {};
  if (isCoordinateNumber(lat) && isCoordinateNumber(lng)) {
    return { type: 'Point', coordinates: [Number(lng), Number(lat)] };
  }
  return null;
}

function isCoordinateNumber(value) {
  return value !== null && value !== undefined && value !== '' &&
    Number.isFinite(Number(value));
}

function getFarmerCoordinate(farmer, geometry) {
  const { lat, lng } = farmer.koordinat_lokasi || {};
  if (isCoordinateNumber(lat) && isCoordinateNumber(lng)) {
    return [Number(lng), Number(lat)];
  }
  if (geometry.type === 'Polygon') {
    const points = geometry.coordinates[0].slice(0, -1);
    if (points.length) {
      return [
        points.reduce((sum, point) => sum + point[0], 0) / points.length,
        points.reduce((sum, point) => sum + point[1], 0) / points.length
      ];
    }
  }
  return null;
}

function getSkorCuacaDinamis(lat, lng) {
  return (async () => {
    try {
      let kodeWilayah = '73.11.04.1001';
      if (lat > -4.2 && lng < 119.7) kodeWilayah = '73.72.01.1001';
      else if (lat > -4.2 && lng >= 119.7) kodeWilayah = '73.14.01.1001';
      else if (lat < -4.8) kodeWilayah = '73.09.01.1001';

      const response = await axios.get(
        'https://data.bmkg.go.id/DataMKG/MEWS/DigitalForecast/DigitalForecast-SulawesiSelatan.xml',
        { timeout: 8000 }
      );
      const parser = new xml2js.Parser({ explicitArray: false });
      const result = await parser.parseStringPromise(response.data);
      const areas = result?.data?.forecast?.area;
      const areaList = Array.isArray(areas) ? areas : [areas];
      const targetArea = areaList.find(area => area?.$.id === kodeWilayah) || areaList[0];
      if (!targetArea?.parameter) return 55;

      const parameters = Array.isArray(targetArea.parameter)
        ? targetArea.parameter
        : [targetArea.parameter];
      const rainParameter = parameters.find(parameter => parameter?.$.id === 'rain');
      const timeranges = Array.isArray(rainParameter?.timerange)
        ? rainParameter.timerange
        : (rainParameter?.timerange ? [rainParameter.timerange] : []);
      const rainValues = timeranges.slice(0, 3).map(timerange => {
        const value = Array.isArray(timerange?.value) ? timerange.value[0] : timerange?.value;
        return Number.parseFloat(value?._ || value);
      }).filter(Number.isFinite);
      const averageRain = rainValues.length
        ? rainValues.reduce((sum, value) => sum + value, 0) / rainValues.length
        : 5;

      if (averageRain >= 5 && averageRain <= 20) return 95;
      if (averageRain <= 40 && averageRain > 20) return 75;
      if (averageRain > 40) return 45;
      if (averageRain >= 1) return 70;
      return 40;
    } catch (error) {
      console.warn('BMKG API tidak tersedia; menggunakan skor cuaca fallback 55:', error.message);
      return 55;
    }
  })();
}

async function calculateFarmerLyri(farmer, geometry, coordinates, options = {}) {
  const previous = farmer.lyri_terakhir || {};
  const satellite = await analyzeSatellite({
    geometry,
    coordinates,
    historical: { ndvi: previous.ndvi, evi: previous.evi },
    ...options
  });
  if (satellite.ditolak) {
    return { rejected: true, satellite };
  }
  const coordinatesLatLng = { lat: coordinates[1], lng: coordinates[0] };
  const bmkgScore = await getSkorCuacaDinamis(
    coordinatesLatLng.lat,
    coordinatesLatLng.lng
  );
  const portfolioScore = hitungSkorPortofolio(farmer);
  const lyri = hitungLYRI({
    ndviScore: satellite.vegetation_score,
    bmkgScore,
    portofolioScore: portfolioScore
  });
  const areaHa = Number(farmer.profil_lahan?.luas_lahan_ha) || 0;
  return {
    rejected: false,
    satellite,
    lyri: {
      ...lyri,
      ndvi: satellite.ndvi,
      evi: satellite.evi,
      sar_vv_vh: satellite.sar_vv_vh,
      bmkg_score: bmkgScore,
      portofolio_score: portfolioScore,
      proyeksi_tonase_ha: calculateYieldProjection(1, lyri.skor_akhir),
      updated_at: new Date(),
      sumber_data: satellite.sumber_data
    },
    areaHa
  };
}

async function saveFarmerLyri(farmer, analysis) {
  farmer.lyri_terakhir = analysis.lyri;
  farmer.profil_lahan = {
    ...farmer.profil_lahan?.toObject?.() || farmer.profil_lahan || {},
    ndvi_score: analysis.satellite.ndvi,
    cuaca_score: analysis.lyri.bmkg_score / 100,
    last_verified: analysis.lyri.updated_at
  };
  await farmer.save();
}

function getWorkspaceId(req, body) {
  return req.isAdmin
    ? String(body.workspace_id || req.query.workspace_id || '')
    : String(req.workspaceId || '');
}

router.post('/analisis/:petaniId', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const { petaniId } = req.params;
    if (!/^[a-f\d]{24}$/i.test(petaniId)) {
      return res.status(400).json({ pesan: 'ID Petani tidak valid.' });
    }

    const farmer = await User.findOne(workspaceFilter(req, {
      _id: petaniId,
      role: 'petani'
    }));
    if (!farmer) return res.status(404).json({ pesan: 'Petani tidak ditemukan di workspace ini.' });

    const geometry = getFarmerGeometry(farmer);
    if (!geometry) return res.status(400).json({ pesan: 'Koordinat GPS atau poligon lahan petani belum tersedia.' });
    const coordinates = getFarmerCoordinate(farmer, geometry);
    if (!coordinates) return res.status(400).json({ pesan: 'Koordinat representatif lahan tidak valid.' });
    const [lng, lat] = coordinates;
    if (lat < -6 || lat > -2 || lng < 118 || lng > 121) {
      return res.status(400).json({ pesan: 'Verifikasi satelit saat ini difokuskan untuk wilayah Sulawesi Selatan.' });
    }

    const analysis = await calculateFarmerLyri(farmer, geometry, coordinates);
    if (analysis.rejected) {
      return res.status(422).json({
        pesan: 'Verifikasi anti-fraud menolak piksel lahan yang terdeteksi sebagai air/tutupan non-pertanian.',
        status: 'ditolak_jenis_lahan',
        sumber_data: analysis.satellite.sumber_data,
        scl: analysis.satellite.scl
      });
    }

    await saveFarmerLyri(farmer, analysis);
    await ledger.appendAuditLog({
      eventType: 'SATELLITE_AUDIT_EXECUTED',
      payload: {
        petani_id: String(farmer._id),
        lyri_score: analysis.lyri.skor_akhir,
        ndvi: analysis.lyri.ndvi,
        evi: analysis.lyri.evi,
        sumber_data: analysis.lyri.sumber_data,
        warnings: analysis.satellite.warnings
      },
      actorId: req.user.id,
      workspaceId: String(farmer.workspace_id)
    });

    res.json({
      pesan: 'Analisis LYRI selesai.',
      status_lahan: analysis.satellite.anti_fraud_status,
      ndvi: analysis.lyri.ndvi,
      evi: analysis.lyri.evi,
      sat_vv_vh: analysis.lyri.sar_vv_vh,
      satelit: analysis.lyri.sumber_data,
      sumber_data: analysis.lyri.sumber_data,
      lyri: analysis.lyri,
      lyri_score: analysis.lyri.skor_akhir,
      proyeksi_tonase_ha: analysis.lyri.proyeksi_tonase_ha,
      warnings: analysis.satellite.warnings
    });
  } catch (error) {
    console.error('Gagal menjalankan analisis satelit:', error);
    res.status(500).json({ pesan: 'Analisis satelit gagal diproses.', error: error.message });
  }
});

router.post('/klaster/audit', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const body = req.body || {};
    const workspaceId = getWorkspaceId(req, body);
    if (!workspaceId) {
      return res.status(400).json({ pesan: 'workspace_id wajib ditentukan untuk audit admin.' });
    }
    let macroPolygon = null;
    if (body.lahan_polygon) {
      validatePolygon(body.lahan_polygon);
      macroPolygon = body.lahan_polygon;
    }

    const filter = { role: 'petani', workspace_id: workspaceId };
    const farmers = await User.find(workspaceFilter(req, filter));
    const audited = [];
    const anomalies = [];
    const weeklyMap = new Map();
    let rejected = 0;
    let completed = 0;

    for (const farmer of farmers) {
      const geometry = getFarmerGeometry(farmer);
      const coordinates = geometry ? getFarmerCoordinate(farmer, geometry) : null;
      if (
        macroPolygon &&
        coordinates &&
        !isPointInsidePolygon(coordinates, macroPolygon)
      ) {
        continue;
      }
      if (!geometry || !coordinates) {
        rejected += 1;
        audited.push({ petani_id: String(farmer._id), status: 'koordinat_tidak_tersedia' });
        continue;
      }

      try {
        const previousScore = Number(farmer.lyri_terakhir?.skor_akhir);
        const analysis = await calculateFarmerLyri(farmer, geometry, coordinates);
        if (analysis.rejected) {
          rejected += 1;
          audited.push({
            petani_id: String(farmer._id),
            status: 'ditolak_non_pertanian',
            sumber_data: analysis.satellite.sumber_data
          });
          continue;
        }

        await saveFarmerLyri(farmer, analysis);
        completed += 1;
        audited.push({
          petani_id: String(farmer._id),
          status: 'berhasil',
          lyri_score: analysis.lyri.skor_akhir,
          sumber_data: analysis.lyri.sumber_data
        });
        if (Number.isFinite(previousScore)) {
          const decrease = previousScore - analysis.lyri.skor_akhir;
          if (decrease > 15) {
            anomalies.push({
              petani_id: farmer._id,
              skor_sebelumnya: previousScore,
              skor_terbaru: analysis.lyri.skor_akhir,
              penurunan_skor: decrease
            });
          }
        }

        const area = Number(farmer.profil_lahan?.luas_lahan_ha) || 0;
        const projectedTonnage = calculateYieldProjection(area, analysis.lyri.skor_akhir);
        const estimatedHarvest = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
        estimatedHarvest.setUTCHours(0, 0, 0, 0);
        estimatedHarvest.setUTCDate(
          estimatedHarvest.getUTCDate() - ((estimatedHarvest.getUTCDay() + 6) % 7)
        );
        const week = estimatedHarvest.toISOString().slice(0, 10);
        const entry = weeklyMap.get(week) || {
          minggu_panen: week,
          luas_ha: 0,
          proyeksi_tonase: 0,
          jumlah_petani: 0
        };
        entry.luas_ha += area;
        entry.proyeksi_tonase += projectedTonnage;
        entry.jumlah_petani += 1;
        weeklyMap.set(week, entry);
      } catch (error) {
        rejected += 1;
        audited.push({
          petani_id: String(farmer._id),
          status: 'gagal_dianalisis',
          pesan: error.message
        });
      }
    }

    const scopedFarmers = macroPolygon
      ? farmers.filter(farmer => {
        const geometry = getFarmerGeometry(farmer);
        const coordinate = geometry && getFarmerCoordinate(farmer, geometry);
        return coordinate && isPointInsidePolygon(coordinate, macroPolygon);
      })
      : farmers;
    const bufferMetrics = calculateBufferMetrics(scopedFarmers);
    const audit = await ClusterSatelliteAudit.create({
      workspace_id: workspaceId,
      kopdes_id: req.isAdmin ? body.kopdes_id : req.user.id,
      actor_id: req.user.id,
      jumlah_petani: scopedFarmers.length,
      jumlah_berhasil: completed,
      jumlah_ditolak: rejected,
      jumlah_anomali: anomalies.length,
      ...bufferMetrics,
      proyeksi_mingguan: [...weeklyMap.values()].map(week => ({
        ...week,
        luas_ha: Number(week.luas_ha.toFixed(2)),
        proyeksi_tonase: Number(week.proyeksi_tonase.toFixed(3))
      })),
      anomali: anomalies
    });
    await ledger.appendAuditLog({
      eventType: 'SATELLITE_CLUSTER_AUDIT_EXECUTED',
      payload: {
        audit_id: String(audit._id),
        jumlah_petani: scopedFarmers.length,
        jumlah_berhasil: completed,
        jumlah_ditolak: rejected,
        jumlah_anomali: anomalies.length,
        memenuhi_buffer_28: bufferMetrics.memenuhi_buffer_28
      },
      actorId: req.user.id,
      workspaceId
    });

    res.json({
      audit_id: String(audit._id),
      workspace_id: workspaceId,
      ...bufferMetrics,
      jumlah_petani: scopedFarmers.length,
      jumlah_berhasil: completed,
      jumlah_ditolak: rejected,
      jumlah_anomali: anomalies.length,
      proyeksi_mingguan: audit.proyeksi_mingguan,
      anomali,
      hasil_petani: audited
    });
  } catch (error) {
    if (error instanceof TypeError || error.name === 'ValidationError') {
      return res.status(400).json({ pesan: 'Geometri audit klaster tidak valid.', error: error.message });
    }
    console.error('Gagal menjalankan audit satelit klaster:', error);
    res.status(500).json({ pesan: 'Audit satelit klaster gagal diproses.', error: error.message });
  }
});

module.exports = router;
