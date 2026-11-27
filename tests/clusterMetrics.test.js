const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateBufferMetrics, calculateYieldProjection } = require('../utils/clusterMetrics');
const { calculatePolygonAreaHa, isPointInsidePolygon } = require('../utils/geo');

test('buffer compliance uses the exact 28 percent threshold without rounding up', () => {
  const metrics = calculateBufferMetrics([
    { status_klaster: 'inti', profil_lahan: { luas_lahan_ha: 5.5 } },
    { status_klaster: 'cadangan_buffer', profil_lahan: { luas_lahan_ha: 1.5 } }
  ]);
  assert.equal(metrics.rasio_buffer_persen, 27.27);
  assert.equal(metrics.memenuhi_buffer_28, false);

  assert.equal(calculateBufferMetrics([
    { status_klaster: 'inti', profil_lahan: { luas_lahan_ha: 5 } },
    { status_klaster: 'cadangan_buffer', profil_lahan: { luas_lahan_ha: 1.4 } }
  ]).memenuhi_buffer_28, true);
});

test('buffer metrics handle zero core area and projections use LYRI weighting', () => {
  assert.deepEqual(calculateBufferMetrics([
    { status_klaster: 'cadangan_buffer', profil_lahan: { luas_lahan_ha: 2 } }
  ]), {
    luas_inti_ha: 0,
    luas_buffer_ha: 2,
    rasio_buffer_persen: null,
    memenuhi_buffer_28: false
  });
  assert.equal(calculateYieldProjection(2, 85), 10);
  assert.equal(calculateYieldProjection(2, 42.5), 5);
});

test('GeoJSON WGS84 polygon area and GPS containment are deterministic', () => {
  const polygon = {
    type: 'Polygon',
    coordinates: [[
      [119, -4],
      [119.001, -4],
      [119.001, -4.001],
      [119, -4.001],
      [119, -4]
    ]]
  };
  const area = calculatePolygonAreaHa(polygon);

  assert.ok(area > 1 && area < 1.3);
  assert.equal(isPointInsidePolygon([119.0005, -4.0005], polygon), true);
  assert.equal(isPointInsidePolygon([119.01, -4.01], polygon), false);
});
