import { vi, describe, expect, afterEach, it } from "vitest";
import type { OgcCollectionSchema } from "@ignfab/gpf-schema-store";
import type { GpfFeatureType } from "../../src/wfs/catalog.js";
import { getMatchedFeatureCount } from "../../src/wfs/response.js";

const mockPost = vi.fn<(request: any) => Promise<unknown>>();
const mockGetFeatureType = vi.fn<(typename: string) => Promise<unknown>>();

vi.doMock("../../src/wfs/transport.js", () => ({
  WfsTransport: class {
    post = mockPost;
  },
}));

vi.doMock("../../src/wfs/catalog.js", () => ({
  GPF_WFS_URL: "https://data.geopf.fr/wfs",
  wfsSchemaStore: {
    getFeatureType: mockGetFeatureType,
  },
}));

const {
  WfsClient,
  wfsClient,
} = await import("../../src/wfs/execution");

describe("WfsClient", () => {
  afterEach(() => {
    mockPost.mockReset();
    mockGetFeatureType.mockReset();
  });

  it("should execute multi-typename requests and preserve per-typename cql_filters", async () => {
    mockPost.mockResolvedValue({
      type: "FeatureCollection",
      features: [],
    });

    const response = await wfsClient.fetchMultiTypename({
      typenames: [
        "ADMINEXPRESS-COG.LATEST:commune",
        "ADMINEXPRESS-COG.LATEST:departement",
      ],
      cqlFilters: [
        "INTERSECTS(geometrie,SRID=4326;POINT(2.35 48.85))",
        "INTERSECTS(geometrie,SRID=4326;POINT(2.35 48.85)) AND code_insee = '25'",
      ],
      errorLabel: "ADMINEXPRESS",
    });

    expect(mockPost).toHaveBeenCalledTimes(1);
    const request = mockPost.mock.calls[0]?.[0];
    if (!request) {
      throw new Error("missing request");
    }

    expect(request.url).toEqual("https://data.geopf.fr/wfs");
    expect(request.query.service).toEqual("WFS");
    expect(request.query.version).toEqual("2.0.0");
    expect(request.query.request).toEqual("GetFeature");
    expect(request.query.typeNames).toEqual(
      "(ADMINEXPRESS-COG.LATEST:commune)(ADMINEXPRESS-COG.LATEST:departement)",
    );
    expect(request.query.srsName).toEqual("EPSG:4326");
    expect(request.query.outputFormat).toEqual("application/json");
    expect(request.query.exceptions).toEqual("application/json");
    expect(request.query.cql_filter).toBeUndefined();

    const parsedBody = new URLSearchParams(request.body);
    expect(parsedBody.get("cql_filter")).toEqual(
      "INTERSECTS(geometrie,SRID=4326;POINT(2.35 48.85));INTERSECTS(geometrie,SRID=4326;POINT(2.35 48.85)) AND code_insee = '25'",
    );

    expect(response).toMatchObject({
      type: "FeatureCollection",
      features: [],
    });
  });

  it("should fail when multi-typename response has no features array", async () => {
    mockPost.mockResolvedValue({
      type: "FeatureCollection",
      totalFeatures: 12,
    });

    await expect(wfsClient.fetchMultiTypename({
      typenames: ["ADMINEXPRESS-COG.LATEST:commune"],
      cqlFilter: "code_insee = '94080'",
      errorLabel: "ADMINEXPRESS",
    })).rejects.toThrow(
      "Le service ADMINEXPRESS n'a pas retourné de collection d'objets exploitable",
    );
  });

  it("should reject cqlFilters length mismatch before executing HTTP", async () => {
    await expect(wfsClient.fetchMultiTypename({
      typenames: [
        "ADMINEXPRESS-COG.LATEST:commune",
        "ADMINEXPRESS-COG.LATEST:departement",
      ],
      cqlFilters: [
        "INTERSECTS(geometrie,SRID=4326;POINT(2.35 48.85))",
      ],
      errorLabel: "ADMINEXPRESS",
    })).rejects.toThrow("Le nombre de filtres CQL");

    expect(mockPost).not.toHaveBeenCalled();
  });

  it("should accept structural test doubles as dependencies", async () => {
    const featureType: OgcCollectionSchema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "https://example.test/BDTOPO_V3/batiment.json",
      type: "object",
      title: "Batiment",
      description: "Description de test",
      properties: {
        cleabs: { type: "string" },
        geometrie: {
          format: "geometry-multipolygon",
          "x-ogc-role": "primary-geometry",
        },
      },
      required: [],
    };
    const post = vi.fn(async () => ({
      type: "FeatureCollection",
      features: [],
    }));
    const getFeatureType = vi.fn(async (typename: string) => ({
      typename,
      schema: featureType,
    } satisfies GpfFeatureType));

    const client = new WfsClient(
      { post },
      { getFeatureType },
    );

    await expect(client.getFeatureType("BDTOPO_V3:batiment")).resolves.toEqual({
      typename: "BDTOPO_V3:batiment",
      schema: featureType,
    });
    await expect(client.fetchFeatureCollection({
      method: "POST",
      url: "https://data.geopf.fr/wfs",
      query: { service: "WFS" },
      body: "",
    })).resolves.toMatchObject({
      type: "FeatureCollection",
      features: [],
    });
  });

  const request = { method: "POST" as const, url: "https://data.geopf.fr/wfs", query: { typeNames: "BDTOPO_V3:batiment" }, body: "" };

  describe.each([
    ["fetchFeatureCollection", () => wfsClient.fetchFeatureCollection(request)],
    ["fetchMultiTypename", () => wfsClient.fetchMultiTypename({ typenames: ["BDTOPO_V3:batiment"], errorLabel: "BDTOPO" })],
  ])("%s", (_method, fetchCollection) => {
    it.each([
      ["the WFS URN form", { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::4326" } }],
      ["the short EPSG:4326 form", { type: "name", properties: { name: "EPSG:4326" } }],
      ["null, as on an empty result", null],
    ])("should drop a WGS84 crs given as %s", async (_label, crs) => {
      mockPost.mockResolvedValue({ type: "FeatureCollection", features: [], crs });
      await expect(fetchCollection()).resolves.toStrictEqual({ type: "FeatureCollection", features: [] });
    });

    it("should reject a non-WGS84 crs as a 502", async () => {
      mockPost.mockResolvedValue({
        type: "FeatureCollection",
        features: [],
        crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::2154" } },
      });
      const promise = fetchCollection();
      await expect(promise).rejects.toMatchObject({ name: "ServiceResponseError", httpStatus: 502 });
      await expect(promise).rejects.toThrow(/CRS inattendu.*EPSG::2154/);
    });
  });

  it("should extract matched count from numberMatched", () => {
    expect(getMatchedFeatureCount({ numberMatched: 42 })).toEqual(42);
  });

  it("should reject unknown, legacy-only, or missing matched count", () => {
    expect(() => getMatchedFeatureCount({ numberMatched: "unknown" })).toThrow(
      "numberMatched=\"unknown\"",
    );
    expect(() => getMatchedFeatureCount({ totalFeatures: 11 })).toThrow(
      "n'a pas retourné de comptage exploitable dans `numberMatched`",
    );
    expect(() => getMatchedFeatureCount({})).toThrow(
      "n'a pas retourné de comptage exploitable dans `numberMatched`",
    );
  });
});
