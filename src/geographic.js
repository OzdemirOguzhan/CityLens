// Geographic CRSs (latitude / longitude in degrees, e.g. Japan's PLATEAU in EPSG:6697) can't be drawn as they are:
// a degree is ~100 km, so buildings would collapse to needles. Their coordinates are moved into a local metric frame
// (metres east and north of a reference point) on the GRS80 ellipsoid, which WGS84 matches to well under a millimetre.

const GEOGRAPHIC_EPSG = new Set([
  4326, 4979, // WGS 84
  4258, 4937, // ETRS89
  4269, // NAD83
  4283, 7844, // GDA94, GDA2020
  4612, 6668, 6697, // JGD2000, JGD2011, JGD2011 + JGD2011 height (PLATEAU)
  4167, // NZGD2000
  4490, // CGCS2000
]);

/** For a geographic srsName: { latFirst } (EPSG order is latitude first, CRS84 longitude first); else null. */
export function geographicAxes(srsName) {
  if (!srsName) return null;
  if (/CRS:?84/i.test(srsName)) return { latFirst: false };
  // The first code is the horizontal one, also in compound names like "…EPSG::6697,crs:EPSG::6695".
  const m = srsName.match(/EPSG(?::+|\/\d+\/)(\d+)/i);
  return m && GEOGRAPHIC_EPSG.has(Number(m[1])) ? { latFirst: true } : null;
}

const A = 6378137;
const E2 = 0.00669438002290; // GRS80
const D = Math.PI / 180;

/** Metres per degree of longitude at a latitude (east-west), and of latitude (north-south). */
function scales(lat) {
  const s = Math.sin(lat * D);
  const w = 1 - E2 * s * s;
  const n = A / Math.sqrt(w);
  return { kx: n * Math.cos(lat * D) * D, ky: (A * (1 - E2)) / (w * Math.sqrt(w)) * D };
}

/**
 * A local frame around (lat0, lon0). North uses the meridian scale at the reference latitude; east the parallel's
 * scale at the point's own latitude, so a district a few km across keeps its shape to a few centimetres.
 */
export function geoFrame(lat0, lon0) {
  const { ky } = scales(lat0);
  return {
    lat0,
    lon0,
    toLocal(lat, lon) {
      return [(lon - lon0) * scales(lat).kx, (lat - lat0) * ky];
    },
    toGeographic(x, y) {
      const lat = lat0 + y / ky;
      return [lat, lon0 + x / scales(lat).kx];
    },
  };
}
