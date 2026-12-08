/**
 * Spatial filter helpers for the structured WFS query compiler: input access and geometry.
 */

import type { MultiPolygon, Polygon } from "geojson";
import { bboxClip } from "@turf/bbox-clip";
import geodesic from "geographiclib-geodesic";
import type {
  SpatialFilterInput,
  SpatialFilter,
} from "./schema.js";
import { GPF_GET_FEATURES_SPATIAL_FILTER_KEYS } from "./schema.js";

const FILTER_KEY_TO_OPERATOR = Object.fromEntries(
  GPF_GET_FEATURES_SPATIAL_FILTER_KEYS.map((key) => [key, key.replace(/_filter$/, "")]),
) as Record<(typeof GPF_GET_FEATURES_SPATIAL_FILTER_KEYS)[number], string>;

/**
 * Reads the already-validated spatial filter from normalized tool input and
 * converts the selected per-operator object into the compiler's discriminated
 * representation.
 *
 * The mutual exclusivity of spatial filters is enforced upstream by the Zod
 * schema's `superRefine`; this function assumes a single filter at most.
 *
 * @param input Normalized tool input.
 * @returns The spatial filter, or `undefined` when no spatial filter is requested.
 */
export function getSpatialFilter(input: SpatialFilterInput): SpatialFilter | undefined {
  for (const key of GPF_GET_FEATURES_SPATIAL_FILTER_KEYS) {
    const value = input[key];
    if (value) {
      return { operator: FILTER_KEY_TO_OPERATOR[key], ...value } as SpatialFilter;
    }
  }
  return undefined;
}

/** Vertex count of the `dwithin_point` polygon. */
const DWITHIN_POINT_STEPS = 128;

const { Geodesic } = geodesic;
/** Squared eccentricity of the WGS84 ellipsoid. */
const WGS84_E2 = Geodesic.WGS84.f * (2 - Geodesic.WGS84.f);

/** Raised when a `dwithin_point` circle is too close to a pole to be drawn in lon/lat: an input error. */
export class CircleTooCloseToPoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CircleTooCloseToPoleError";
  }
}

/**
 * Builds the polygon circumscribed to the WGS84 geodesic circle of a distance filter.
 *
 * Each edge is tangent to the circle in the lon/lat plane: nothing within `distance_m` is missed.
 * Its vertices lie 0.03% beyond `distance_m`, up to 2% near the poles.
 * The WFS does not wrap longitudes, so it is split along the antimeridian.
 *
 * @param spatialFilter Normalized distance filter.
 * @returns The circumscribed polygon, a multipolygon across the antimeridian.
 * @throws {CircleTooCloseToPoleError} When the circle is too close to a pole.
 */
export function dwithinPointToPolygon(spatialFilter: Extract<SpatialFilter, { operator: "dwithin_point" }>): Polygon | MultiPolygon {
  const { lon, lat, distance_m } = spatialFilter;
  // Tangent at the middle of each edge: a point of the circle and a lon/lat direction
  const tangents = Array.from({ length: DWITHIN_POINT_STEPS }, (_, i) => {
    // Unrolled longitudes keep the ring continuous across the antimeridian
    const { lon2, lat2, azi2 } = Geodesic.WGS84.Direct(lat, lon, -360 * (i + 0.5) / DWITHIN_POINT_STEPS, distance_m, Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.AZIMUTH | Geodesic.LONG_UNROLL);
    // The tangent is perpendicular to the radius, of azimuth `azi2`. Eastward, a meter spans
    // M / (N cos φ) times the angle of a meter northward (M, N: radii of curvature).
    const phi = lat2! * Math.PI / 180;
    const alpha = azi2! * Math.PI / 180;
    const eastScale = (1 - WGS84_E2) / (1 - WGS84_E2 * Math.sin(phi) ** 2) / Math.cos(phi);
    return { point: [lon2!, lat2!], direction: [Math.cos(alpha) * eastScale, -Math.sin(alpha)] };
  });
  // Each vertex is the intersection of two consecutive tangents
  const cross = (u: number[], v: number[]) => u[0] * v[1] - u[1] * v[0];
  const ring = tangents.map(({ point: p, direction: u }, i) => {
    const { point: q, direction: v } = tangents.at(i - 1)!;
    const s = cross([q[0] - p[0], q[1] - p[1]], v) / cross(u, v);
    return [p[0] + s * u[0], p[1] + s * u[1]];
  });
  const poleDistance = Geodesic.WGS84.Inverse(lat, lon, lat < 0 ? -90 : 90, lon).s12!;
  // Vertices lie about `distance_m / cos(π / steps)` from the center: past the pole, tangents cross on the wrong side
  if (distance_m / Math.cos(Math.PI / DWITHIN_POINT_STEPS) >= poleDistance || !ring.every(([, y]) => Math.abs(y) <= 90)) {
    throw new CircleTooCloseToPoleError(`La zone de recherche est trop proche du pôle ${lat < 0 ? "Sud" : "Nord"}, situé à ${Math.round(poleDistance)} m du point.`);
  }
  const parts = [-360, 0, 360].map((shift) => { // antimeridian fix
    const shifted: Polygon = { type: "Polygon", coordinates: [[...ring, ring[0]].map(([x, y]) => [x + shift, y])] };
    return (bboxClip(shifted, [-180, -90, 180, 90]).geometry as Polygon).coordinates;
  }).filter((rings) => rings.length > 0);
  return parts.length === 1 ? { type: "Polygon", coordinates: parts[0] } : { type: "MultiPolygon", coordinates: parts };
}
