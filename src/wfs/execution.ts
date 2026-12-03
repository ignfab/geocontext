/**
 * WFS client facade for the structured WFS engine.
 *
 * This module provides `WfsClient`, a facade that composes:
 * - a `WfsSchemaStore` for feature-type catalog lookups
 * - a `WfsTransport` for rate-limited HTTP execution
 *
 * A default singleton `wfsClient` is exported for normal usage.
 * Consumers that need different rate limits or test doubles can
 * instantiate their own `WfsClient` with custom dependencies.
 */

import type { CompiledRequest } from "./request.js";
import { buildMultiTypenameRequest } from "./request.js";
import type { GpfFeatureType } from "./catalog.js";
import type { WfsFeatureCollectionResponse } from "./types.js";
import { wfsSchemaStore } from "./catalog.js";
import { WfsTransport } from "./transport.js";
import { RateLimiter } from "../helpers/RateLimiter.js";
import { ServiceResponseError } from "../helpers/http.js";
import { getEnv } from "../config/env.js";

// --- Multi-typename Input ---

/**
 * Input parameters for multi-typename WFS execution.
 */
export type MultiTypenameExecutionInput = {
  /** Fully qualified WFS type names to query. */
  typenames: string[];
  /** Pre-compiled CQL filter string, when one shared filter is intentionally reused for all typenames. */
  cqlFilter?: string;
  /** Pre-compiled CQL filters aligned with `typenames` (same length, same order). */
  cqlFilters?: string[];
  /** Service label used in error messages. */
  errorLabel: string;
};

// --- WfsClient Dependencies ---

export type WfsTransportLike = {
  post(request: CompiledRequest): Promise<WfsFeatureCollectionResponse>;
};

export type WfsSchemaStoreLike = {
  getFeatureType(typename: string): Promise<GpfFeatureType>;
};

// --- Response Normalization ---

/**
 * Drops the `crs` member, rejecting a non-WGS84 one (→ 502).
 *
 * For `srsName=EPSG:4326`, the WFS returns lon/lat coordinates under a
 * `urn:ogc:def:crs:EPSG::4326` crs (`null` on an empty result), which declares
 * lat/lon; RFC 7946 GeoJSON is lon/lat, without `crs`.
 *
 * @param featureCollection Parsed upstream body.
 * @param typeNames Requested `typeNames`, for the error message.
 * @returns The body without `crs`.
 */
function dropWGS84CRS(
  featureCollection: WfsFeatureCollectionResponse,
  typeNames: string,
): WfsFeatureCollectionResponse {
  if (featureCollection?.crs === undefined) return featureCollection;
  const { crs, ...rest } = featureCollection;
  if (crs && !/[:/]4326$/.test(crs.properties?.name ?? "")) {
    throw new ServiceResponseError(
      `Le service WFS a retourné un CRS inattendu pour '${typeNames}' : ${JSON.stringify(crs)}.`,
      { http: { status: 502, statusText: "Bad Gateway" } },
    );
  }
  return rest;
}

// --- WfsClient Facade ---

/**
 * Facade composing a schema store (catalog) and a transport (rate-limited HTTP).
 *
 * Provides the minimal surface consumed by the WFS engine modules:
 * - `getFeatureType`: load a feature type from the embedded catalog
 * - `fetchFeatureCollection`: execute a compiled WFS request
 * - `fetchMultiTypename`: multi-typename execution with response validation
 */
export class WfsClient {
  constructor(
    private transport: WfsTransportLike,
    private schemaStore: WfsSchemaStoreLike,
  ) {}

  /**
   * Loads a WFS feature type description from the embedded catalog.
   */
  async getFeatureType(typename: string) {
    return this.schemaStore.getFeatureType(typename);
  }

  /**
   * Executes a compiled WFS request as POST and returns the JSON FeatureCollection.
   */
  async fetchFeatureCollection(request: CompiledRequest): Promise<WfsFeatureCollectionResponse> {
    return dropWGS84CRS(await this.transport.post(request), request.query.typeNames);
  }

  /**
   * Executes a WFS GetFeature request targeting multiple typenames.
   *
   * Uses the WFS 2.0.0 multi-typename format expected by GeoServer:
   * - `typeNames=(type1)(type2)...`
   * - `cql_filter=filter1;filter2;...`
   */
  async fetchMultiTypename(
    input: MultiTypenameExecutionInput,
  ): Promise<WfsFeatureCollectionResponse> {
    const request = buildMultiTypenameRequest({
      typenames: input.typenames,
      cqlFilter: input.cqlFilter,
      cqlFilters: input.cqlFilters,
    });

    const featureCollection = await this.transport.post(request);

    if (!Array.isArray(featureCollection?.features)) {
      throw new Error(
        `Le service ${input.errorLabel} n'a pas retourné de collection d'objets exploitable`,
      );
    }

    return dropWGS84CRS(featureCollection, request.query.typeNames);
  }
}

// --- Default Singleton ---

/**
 * Default WFS client with GPF rate limiting.
 * https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/limites-d-usage/
 */
export const wfsClient = new WfsClient(
  new WfsTransport(
    new RateLimiter({ name: "GPF_WFS", maxCalls: getEnv().GPF_WFS_RATE_LIMIT, period: 1 }),
  ),
  wfsSchemaStore,
);
