import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

import GeocodeTool from "../../src/tools/GeocodeTool";
import { geocodeClient } from "../../src/gpf/geocode";
import { expectErrorText, expectFrenchIssue } from "./helpers/errorAssertions";
import { toolCall, toolDefinition } from "./helpers/mcp";

describe("Test GeocodeTool",() => {
    beforeEach(() => {
        vi.spyOn(geocodeClient, "geocode").mockResolvedValue([]);
    });
    afterEach(() => vi.restoreAllMocks());

    class TestableGeocodeTool extends GeocodeTool {
        async execute() {
            return {
                results: [
                    {
                        lon: 2.41935,
                        lat: 48.841291,
                        fulltext: "Saint-Mandé, 94160",
                        kind: "commune",
                        city: "Saint-Mandé",
                        zipcode: "94160",
                    },
                ],
            };
        }
    }

    it("should expose an enriched MCP definition", () => {
        const tool = new GeocodeTool();
        expect(toolDefinition(tool).title).toEqual("Géocodage de lieux et d’adresses");
        expect(toolDefinition(tool).inputSchema.properties?.text).toMatchObject({
            type: "string",
            minLength: 3,
            maxLength: 200,
            pattern: "^[\\p{L}\\p{N}]",
        });
        expect(toolDefinition(tool).inputSchema.properties?.maximumResponses).toMatchObject({
            type: "integer",
            minimum: 1,
            maximum: 10,
        });
        expect(toolDefinition(tool).outputSchema).toBeDefined();
    });

    it("should return both text content and structuredContent", async () => {
        const tool = new TestableGeocodeTool();
        const response = await toolCall(tool, {
            params: {
                name: "geocode",
                arguments: {
                    text: "Saint-Mande",
                    maximumResponses: 1,
                },
            },
        });

        expect(response.isError).toBeUndefined();
        expect(response.content[0]).toMatchObject({
            type: "text",
        });
        const textContent = response.content[0];
        if (textContent.type !== "text") {
            throw new Error("expected text content");
        }
        expect(JSON.parse(textContent.text)).toMatchObject({
            results: [
                expect.objectContaining({
                    fulltext: "Saint-Mandé, 94160",
                }),
            ],
        });
        expect(response.structuredContent).toBeDefined();
        expect(response.structuredContent).toMatchObject({
            results: [
                {
                    fulltext: "Saint-Mandé, 94160",
                },
            ],
        });
    });

    it.each([
        ["empty", "", /3/],
        ["2 chars once trimmed", "  ab  ", /3/],
        ["201 chars", "a".repeat(201), /200/],
    ] as const)("should reject a text out of the upstream length bounds: %s", async (_label, text, bound) => {
        const response = await toolCall(new GeocodeTool(), { params: { name: "geocode", arguments: { text } } });

        expectFrenchIssue(expectErrorText(response), "text", bound);
        expect(geocodeClient.geocode).not.toHaveBeenCalled();
    });

    it.each(["-abc", "« Paris »", "\"Tour Eiffel\""])("should reject a text not starting with a letter or a digit: %s", async (text) => {
        const response = await toolCall(new GeocodeTool(), { params: { name: "geocode", arguments: { text } } });

        expect(expectErrorText(response)).toEqual("Paramètres invalides : text: doit commencer par une lettre ou un chiffre.");
        expect(geocodeClient.geocode).not.toHaveBeenCalled();
    });

    it.each([
        ["3 chars", "abc"],
        ["200 chars", "a".repeat(200)],
        ["an accented letter, trimmed", " École  "],
        ["a digit", "2 rue de la Paix"],
    ] as const)("should forward a text within the upstream bounds: %s", async (_label, text) => {
        const response = await toolCall(new GeocodeTool(), { params: { name: "geocode", arguments: { text } } });

        expect(response.isError).toBeUndefined();
        expect(geocodeClient.geocode).toHaveBeenCalledWith(text.trim(), undefined);
    });
});
