const DEFAULT_THRESHOLDS = Object.freeze({
  campus: 0.78,
  administrativeArea: 0.72,
  review: 0.55
});

function asPoint(value) {
  const lat = Number(value?.lat);
  const lng = Number(value?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lng, lat] : null;
}

function pointOnSegment(point, a, b, epsilon = 1e-10) {
  const lengthSquared = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  if (lengthSquared <= epsilon ** 2) {
    return Math.hypot(point[0] - a[0], point[1] - a[1]) <= epsilon;
  }
  const cross = (point[1] - a[1]) * (b[0] - a[0])
    - (point[0] - a[0]) * (b[1] - a[1]);
  if (Math.abs(cross) > epsilon) return false;
  const dot = (point[0] - a[0]) * (b[0] - a[0])
    + (point[1] - a[1]) * (b[1] - a[1]);
  if (dot < -epsilon) return false;
  return dot <= lengthSquared + epsilon;
}

function pointInRing(point, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    if (pointOnSegment(point, a, b)) return true;
    const intersects = ((b[1] > point[1]) !== (a[1] > point[1]))
      && point[0] < ((a[0] - b[0]) * (point[1] - b[1])) / (a[1] - b[1]) + b[0];
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygon(point, polygon) {
  if (!Array.isArray(polygon) || !pointInRing(point, polygon[0])) return false;
  return !polygon.slice(1).some(hole => pointInRing(point, hole));
}

export function containsCoordinate(geometry, coordinate) {
  const point = asPoint(coordinate);
  if (!point || !geometry) return false;
  if (geometry.type === 'Polygon') return pointInPolygon(point, geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some(polygon => pointInPolygon(point, polygon));
  }
  return false;
}

function bestEvidence(items, predicate = () => true) {
  return (items || [])
    .filter(predicate)
    .map(item => ({ ...item, confidence: Number(item.confidence) || 0 }))
    .sort((a, b) => b.confidence - a.confidence)[0] || null;
}

function result(state, confidence, source, details = {}) {
  return {
    state,
    confidence: Math.max(0, Math.min(1, confidence)),
    source,
    reviewRequired: state === 'UNKNOWN' || state === 'REVIEW_REQUIRED',
    ...details
  };
}

/**
 * Combines trusted image geotags with outputs from an OCR/landmark model.
 * It intentionally never invents an administrative area from visual similarity.
 */
export function classifyImageLocation(input, options = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const campus = input?.campus;
  const serviceAreas = input?.serviceAreas || [];
  const coordinate = input?.geotag || input?.estimatedCoordinate;
  const point = asPoint(coordinate);

  if (point && campus?.boundary) {
    if (containsCoordinate(campus.boundary, coordinate)) {
      return result('ON_CAMPUS', 1, input.geotag ? 'EXIF_GPS' : 'VISION_GEOLOCATION', {
        campusCode: campus.code,
        coordinate
      });
    }

    const area = serviceAreas.find(candidate =>
      candidate?.boundary && containsCoordinate(candidate.boundary, coordinate));
    return result('OFF_CAMPUS', input.geotag ? 1 : 0.8, input.geotag ? 'EXIF_GPS' : 'VISION_GEOLOCATION', {
      campusCode: campus.code,
      administrativeArea: area
        ? { code: area.code, name: area.name, level: area.administrativeLevel }
        : null,
      coordinate,
      areaResolution: area ? 'RESOLVED' : 'UNRESOLVED'
    });
  }

  const landmark = bestEvidence(input?.vision?.landmarks,
    item => item.campusCode === campus?.code);
  const text = bestEvidence(input?.vision?.textMatches,
    item => item.campusCode === campus?.code);
  // Independent evidence is combined conservatively; OCR alone is easy to spoof.
  const landmarkScore = landmark?.confidence || 0;
  const textScore = text?.confidence || 0;
  const campusScore = 1 - (1 - landmarkScore) * (1 - textScore * 0.65);

  if (landmarkScore >= thresholds.campus && campusScore >= thresholds.campus) {
    return result('ON_CAMPUS', campusScore, 'VISUAL_EVIDENCE', {
      campusCode: campus?.code,
      matchedLandmark: landmark?.label || null,
      matchedText: text?.text || null
    });
  }
  if (campusScore >= thresholds.review) {
    return result('REVIEW_REQUIRED', campusScore, 'VISUAL_EVIDENCE', {
      campusCode: campus?.code,
      reason: '위치 좌표 없이 시각 증거만 존재합니다.'
    });
  }
  return result('UNKNOWN', campusScore, 'INSUFFICIENT_EVIDENCE', {
    campusCode: campus?.code,
    reason: '캠퍼스 여부와 외부 행정구역을 확정할 근거가 부족합니다.'
  });
}
