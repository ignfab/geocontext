import { describe, expect, it } from "vitest";

import { CircleTooCloseToPoleError, dwithinPointToPolygon, getSpatialFilter } from "../../src/wfs/spatialFilter";
import {
  gpfGetFeaturesInputSchema,
  type GpfGetFeaturesInput,
} from "../../src/wfs/schema";
import { distance, ellipsoidalDistance } from "../../src/helpers/distance";
import area from "../../src/helpers/area";
import type { Polygon } from "geojson";

const baseInput: GpfGetFeaturesInput = {
  typename: "ADMINEXPRESS-COG.LATEST:commune",
  limit: 100,
  spatial_extras: [],
};

describe("getSpatialFilter", () => {
  it("should return undefined when no spatial filter is provided", () => {
    expect(getSpatialFilter(baseInput)).toBeUndefined();
  });

  it("should map a dwithin_point_filter to the compiler spatial filter", () => {
    const input: GpfGetFeaturesInput = {
      ...baseInput,
      dwithin_point_filter: {
        lon: 2.3522,
        lat: 48.8566,
        distance_m: 500,
      },
    };

    expect(getSpatialFilter(input)).toEqual({
      operator: "dwithin_point",
      lon: 2.3522,
      lat: 48.8566,
      distance_m: 500,
    });
  });

  it("should map a travel_time_filter to the compiler spatial filter", () => {
    const input: GpfGetFeaturesInput = {
      ...baseInput,
      travel_time_filter: {
        lon: 2.3522,
        lat: 48.8566,
        minutes: 15,
        profile: "pedestrian",
      },
    };

    expect(getSpatialFilter(input)).toEqual({
      operator: "travel_time",
      lon: 2.3522,
      lat: 48.8566,
      minutes: 15,
      profile: "pedestrian",
    });
  });
});

describe("gpfGetFeaturesInputSchema spatial filters", () => {
  it("should validate bbox filters", () => {
    expect(gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      bbox_filter: {
        west: 2.1,
        south: 48.7,
        east: 2.5,
        north: 48.9,
      },
    }).bbox_filter).toEqual({
      west: 2.1,
      south: 48.7,
      east: 2.5,
      north: 48.9,
    });
  });

  it("should reject incomplete spatial filters", () => {
    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      intersects_point_filter: {
        lon: 2.3522,
      },
    })).toThrow();
  });

  it("should reject fields from another spatial filter mode", () => {
    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      bbox_filter: {
        west: 2.1,
        south: 48.7,
        east: 2.5,
        north: 48.9,
        lon: 2.3,
      },
    })).toThrow();
  });

  it("should reject multiple spatial filters", () => {
    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      bbox_filter: {
        west: 2.1,
        south: 48.7,
        east: 2.5,
        north: 48.9,
      },
      intersects_point_filter: {
        lon: 2.3,
        lat: 48.8,
      },
    })).toThrow("Un seul filtre spatial est autorisé");
  });

  it("should validate travel-time filters", () => {
    expect(gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      travel_time_filter: {
        lon: 2.3522,
        lat: 48.8566,
        minutes: 120,
        profile: "car",
      },
    }).travel_time_filter).toEqual({
      lon: 2.3522,
      lat: 48.8566,
      minutes: 120,
      profile: "car",
    });
  });

  it("should reject invalid travel-time filters", () => {
    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      travel_time_filter: {
        lon: 2.3522,
        lat: 48.8566,
        minutes: 0,
        profile: "pedestrian",
      },
    })).toThrow();

    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      travel_time_filter: {
        lon: 2.3522,
        lat: 48.8566,
        minutes: 121,
        profile: "pedestrian",
      },
    })).toThrow();

    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      travel_time_filter: {
        lon: 2.3522,
        lat: 48.8566,
        minutes: 15,
        profile: "bicycle",
      },
    })).toThrow();
  });

  it("should reject legacy flat spatial parameters", () => {
    expect(() => gpfGetFeaturesInputSchema.parse({
      ...baseInput,
      spatial_operator: "bbox",
    })).toThrow();
  });
});

describe("dwithinPointToPolygon", () => {
  it.each([
    { lon: 2.3522, lat: 48.8566, distance_m: 100 },
    { lon: 5.0, lat: 43.0, distance_m: 0.2 },
    { lon: -51.7, lat: 64.2, distance_m: 30 },
    { lon: 0, lat: 0, distance_m: 50000 },
    { lon: 2.35, lat: 51, distance_m: 2_000_000 },
    { lon: 0, lat: -66.6, distance_m: 2_000_000 }, // near a pole
    { lon: -61, lat: 14.6, distance_m: 8_000_000 },
  ])("should circumscribe the circle of $distance_m m around ($lon, $lat)", (point) => {
    const ring = (dwithinPointToPolygon({ operator: "dwithin_point", ...point }) as Polygon).coordinates[0];
    const center = [point.lon, point.lat];

    expect(ring).toHaveLength(129);
    // Same distance in meters in every direction, unlike a DWITHIN in degrees
    for (const vertex of ring) {
      expect(ellipsoidalDistance(vertex, center) / point.distance_m).toBeGreaterThan(1);
      expect(ellipsoidalDistance(vertex, center) / point.distance_m).toBeLessThan(1.004);
    }
    // The edges, straight in lon/lat like in the WFS, are tangent to the circle
    const ringDistance = distance({ type: "LineString", coordinates: ring }, { type: "Point", coordinates: center }, "ellipsoidal").distance;
    expect(ringDistance).toBeCloseTo(point.distance_m, 2);
  });

  it("should split the circle along the antimeridian", () => {
    const split = dwithinPointToPolygon({ operator: "dwithin_point", lon: -178.12, lat: -14.3, distance_m: 300000 });
    const unsplit = dwithinPointToPolygon({ operator: "dwithin_point", lon: 0, lat: -14.3, distance_m: 300000 });

    expect(split.type).toBe("MultiPolygon");
    expect(split.coordinates.flat(3).filter((_, i) => i % 2 === 0).every((lon) => Math.abs(lon) <= 180)).toBe(true);
    expect(area(split) / area(unsplit)).toBeCloseTo(1, 9);
  });

  it.each([
    { lon: 0, lat: 80, distance_m: 1_200_000 }, // around the pole
    { lon: 0, lat: 80, distance_m: 1_100_000 }, // 17 km from the pole
    { lon: 0, lat: 80, distance_m: 1_116_726 }, // 100 m from the pole
    { lon: 0, lat: -90, distance_m: 10 }, // on the pole
  ])("should reject the circle of $distance_m m around ($lon, $lat), too close to a pole", (point) => {
    expect(() => dwithinPointToPolygon({ operator: "dwithin_point", ...point })).toThrow(CircleTooCloseToPoleError);
  });
});
