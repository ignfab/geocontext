/**
 * MCP tool exposing free-text geocoding and autocomplete.
 */

import type { McpTool } from "../helpers/tools.js";
import { z } from "zod";

import { geocodeClient, GEOCODE_SOURCE } from "../gpf/geocode.js";
import { READ_ONLY_OPEN_WORLD_TOOL_ANNOTATIONS } from "../helpers/toolAnnotations.js";
import logger from "../logger.js";

// --- Schemas ---

const geocodeInputSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .regex(/^[\p{L}\p{N}]/u, "doit commencer par une lettre ou un chiffre.")
    .describe("Le texte devant être complété et géocodé"),
  maximumResponses: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Le nombre maximum de résultats à retourner (entre 1 et 10). Défaut : 3."),
});

const geocodeResultSchema = z.object({
  lon: z.number().describe("La longitude du résultat."),
  lat: z.number().describe("La latitude du résultat."),
  fulltext: z.string().describe("Le libellé complet du résultat."),
  kind: z.string().describe("La nature du résultat géocodé.").optional(),
  city: z.string().describe("La commune du résultat.").optional(),
  zipcode: z.string().describe("Le code postal du résultat.").optional(),
});

const geocodeOutputSchema = z.object({
  results: z.array(geocodeResultSchema).describe("La liste ordonnée des résultats géocodés."),
});

// --- Types ---

type GeocodeInput = z.infer<typeof geocodeInputSchema>;

// --- Tool ---

const GEOCODE_TOOL_DESCRIPTION = [
  "Renvoie des résultats d'autocomplétion géocodés à partir d'un texte libre (lieu, adresse, POI), avec coordonnées, libellé complet et informations de localisation (`kind`, `city`, `zipcode`).",
  "Les coordonnées `lon/lat` retournées sont directement réutilisables dans tous les autres tools. Le champ `kind` indique le type de résultat (ex : `monument`, `street`, `city`, `locality`).",
  `(source : ${GEOCODE_SOURCE}).`
].join("\n");

class GeocodeTool implements McpTool<typeof geocodeInputSchema> {
  name = "geocode";
  title = "Géocodage de lieux et d’adresses";
  annotations = READ_ONLY_OPEN_WORLD_TOOL_ANNOTATIONS;
  description = GEOCODE_TOOL_DESCRIPTION;
  outputSchema = geocodeOutputSchema;

  inputSchema = geocodeInputSchema;

  /**
   * Geocodes a free-text query and returns the ordered candidate list.
   *
   * @param input Normalized tool input.
   * @returns The ordered list of geocoded candidates.
   */
  async execute(input: GeocodeInput) {
    logger.info(`[tool] execute ${this.name} ...`, {
      input
    });

    return {
      results: await geocodeClient.geocode(input.text, input.maximumResponses),
    };
  }
}

export default GeocodeTool;
