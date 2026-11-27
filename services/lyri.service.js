function normalizeScore(value, fieldName) {
  if (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return 50;
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new TypeError(`${fieldName} must be a number from 0 to 100.`);
  }

  const score = Number(value);
  if (!Number.isFinite(score)) {
    throw new TypeError(`${fieldName} must be a finite number from 0 to 100.`);
  }
  return Math.max(0, Math.min(100, score));
}

function hitungLYRI({ ndviScore, bmkgScore, portofolioScore } = {}) {
  const vegetasi = normalizeScore(ndviScore, 'ndviScore');
  const agroklimat = normalizeScore(bmkgScore, 'bmkgScore');
  const portofolio = normalizeScore(portofolioScore, 'portofolioScore');
  const weightedScore = (0.4 * vegetasi) + (0.3 * agroklimat) + (0.3 * portofolio);

  return {
    skor_akhir: Math.round(weightedScore),
    breakdown: { vegetasi, agroklimat, portofolio }
  };
}

module.exports = { hitungLYRI };
