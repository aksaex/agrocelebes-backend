const test = require('node:test');
const assert = require('node:assert/strict');
const { hitungLYRI } = require('../services/lyri.service');
const { hitungSkorPortofolio } = require('../utils/portfolioScore');

test('LYRI weights vegetation, agroclimate, and portfolio scores at 40/30/30', () => {
  const result = hitungLYRI({
    ndviScore: 80,
    bmkgScore: 80,
    portofolioScore: 80
  });

  assert.deepEqual(result, {
    skor_akhir: 80,
    breakdown: { vegetasi: 80, agroklimat: 80, portofolio: 80 }
  });
});

test('a vegetation score of 100 contributes 40 points to LYRI', () => {
  const result = hitungLYRI({
    ndviScore: 100,
    bmkgScore: 0,
    portofolioScore: 0
  });

  assert.equal(result.skor_akhir, 40);
});

test('empty inputs default to 50 and out-of-range scores are clamped', () => {
  assert.deepEqual(hitungLYRI({}), {
    skor_akhir: 50,
    breakdown: { vegetasi: 50, agroklimat: 50, portofolio: 50 }
  });
  assert.equal(hitungLYRI({ ndviScore: ' ' }).skor_akhir, 50);
  assert.deepEqual(hitungLYRI({
    ndviScore: -10,
    bmkgScore: 110,
    portofolioScore: 50
  }), {
    skor_akhir: 45,
    breakdown: { vegetasi: 0, agroklimat: 100, portofolio: 50 }
  });
});

test('LYRI rejects non-numeric score inputs', () => {
  assert.throws(() => hitungLYRI({ ndviScore: 'unknown' }), TypeError);
});

test('portfolio score defaults to 50 without harvest history', () => {
  assert.equal(hitungSkorPortofolio({
    riwayat_panen: [],
    catatan_keuangan: [{ nominal: 1000 }]
  }), 50);
});

test('portfolio score uses harvest success per farming year and financial history', () => {
  assert.equal(hitungSkorPortofolio({
    lama_berusaha_tani: 2,
    riwayat_panen: [{ volume_ton: 5 }],
    catatan_keuangan: [{ nominal: 1000 }]
  }), 85);
  assert.equal(hitungSkorPortofolio({
    lama_berusaha_tani: 1,
    riwayat_panen: [{ volume_ton: 5 }],
    catatan_keuangan: [{ nominal: 1000 }]
  }), 90);
});
