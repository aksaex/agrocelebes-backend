const EARTH_RADIUS_METERS = 6371008.8;
const COORDINATE_EPSILON = 1e-10;

function isValidPosition(position) {
  return Array.isArray(position) &&
    position.length >= 2 &&
    Number.isFinite(position[0]) &&
    Number.isFinite(position[1]) &&
    position[0] >= -180 && position[0] <= 180 &&
    position[1] >= -90 && position[1] <= 90;
}

function validatePolygon(polygon) {
  if (
    !polygon ||
    polygon.type !== 'Polygon' ||
    !Array.isArray(polygon.coordinates) ||
    polygon.coordinates.length === 0
  ) {
    throw new TypeError('lahan_polygon must be a GeoJSON Polygon.');
  }

  for (const ring of polygon.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4 || !ring.every(isValidPosition)) {
      throw new TypeError('Each polygon ring must contain at least four valid WGS84 positions.');
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (
      Math.abs(first[0] - last[0]) > COORDINATE_EPSILON ||
      Math.abs(first[1] - last[1]) > COORDINATE_EPSILON
    ) {
      throw new TypeError('Each GeoJSON polygon ring must be closed.');
    }
  }
  return polygon;
}

function ringAreaSquareMeters(ring) {
  let sum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const current = ring[index];
    const next = ring[index + 1];
    let longitudeDelta = (next[0] - current[0]) * Math.PI / 180;
    if (longitudeDelta > Math.PI) longitudeDelta -= 2 * Math.PI;
    if (longitudeDelta < -Math.PI) longitudeDelta += 2 * Math.PI;
    const currentLatitude = current[1] * Math.PI / 180;
    const nextLatitude = next[1] * Math.PI / 180;
    sum += longitudeDelta * (2 + Math.sin(currentLatitude) + Math.sin(nextLatitude));
  }
  return Math.abs(sum * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS / 2);
}

function calculatePolygonAreaHa(polygon) {
  validatePolygon(polygon);
  const [outerRing, ...holes] = polygon.coordinates;
  const area = ringAreaSquareMeters(outerRing) -
    holes.reduce((total, ring) => total + ringAreaSquareMeters(ring), 0);
  if (!Number.isFinite(area) || area <= 0) {
    throw new TypeError('GeoJSON Polygon area must be greater than zero.');
  }
  return area / 10000;
}

function polygonCenter(polygon) {
  validatePolygon(polygon);
  const points = polygon.coordinates[0].slice(0, -1);
  return [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length
  ];
}

function isPointInsidePolygon(position, polygon) {
  validatePolygon(polygon);
  if (!isValidPosition(position)) return false;
  const [longitude, latitude] = position;
  const insideRing = ring => {
    let inside = false;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
      const [x1, y1] = ring[index];
      const [x2, y2] = ring[previous];
      const intersects = ((y1 > latitude) !== (y2 > latitude)) &&
        (longitude < ((x2 - x1) * (latitude - y1)) / (y2 - y1) + x1);
      if (intersects) inside = !inside;
    }
    return inside;
  };
  return insideRing(polygon.coordinates[0]) &&
    !polygon.coordinates.slice(1).some(insideRing);
}

module.exports = {
  calculatePolygonAreaHa,
  isPointInsidePolygon,
  isValidPosition,
  polygonCenter,
  validatePolygon
};
