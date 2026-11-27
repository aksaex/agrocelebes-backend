function calculateBufferMetrics(farmers) {
  const metrics = (farmers || []).reduce((result, farmer) => {
    const area = Number(farmer?.profil_lahan?.luas_lahan_ha);
    if (!Number.isFinite(area) || area <= 0) return result;
    if (farmer.status_klaster === 'cadangan_buffer') {
      result.luas_buffer_ha += area;
    } else {
      result.luas_inti_ha += area;
    }
    return result;
  }, { luas_inti_ha: 0, luas_buffer_ha: 0 });

  const ratio = metrics.luas_inti_ha > 0
    ? metrics.luas_buffer_ha / metrics.luas_inti_ha * 100
    : null;
  return {
    luas_inti_ha: Number(metrics.luas_inti_ha.toFixed(2)),
    luas_buffer_ha: Number(metrics.luas_buffer_ha.toFixed(2)),
    rasio_buffer_persen: ratio === null ? null : Number(ratio.toFixed(2)),
    memenuhi_buffer_28: ratio !== null &&
      ratio + Number.EPSILON * Math.max(1, Math.abs(ratio)) >= 28
  };
}

function calculateYieldProjection(areaHa, lyriScore) {
  const area = Number(areaHa);
  const score = Number(lyriScore);
  if (!Number.isFinite(area) || area < 0 || !Number.isFinite(score)) {
    throw new TypeError('Area and LYRI score must be finite numbers.');
  }
  return area * 5 * (score / 85);
}

module.exports = { calculateBufferMetrics, calculateYieldProjection };
