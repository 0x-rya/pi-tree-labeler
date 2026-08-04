import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describeOutputShape, generateProposals, outputTokenOption, parseJsonFallback, SubmitSchema } from "../extensions/tree-labeler/model.ts";
import { loadSettings } from "../extensions/tree-labeler/settings.ts";

describe("submit_tree_labels schema", () => {
  it("closes every object for OpenAI/Codex strict tool schemas", () => {
    const root = SubmitSchema as unknown as { additionalProperties?: boolean };
    expect(root.additionalProperties).toBe(false);
    const labels = SubmitSchema.properties.labels as unknown as {
      items: { additionalProperties?: boolean; properties: Record<string, unknown>; required?: string[] };
    };
    expect(labels.items.additionalProperties).toBe(false);
    expect(new Set(labels.items.required)).toEqual(new Set(Object.keys(labels.items.properties)));
  });

  it("accepts fenced JSON when a provider omits the tool call", () => {
    const response = {
      content: [{ type: "text", text: "```json\n{\"labels\":[]}\n```" }],
    } as unknown as AssistantMessage;
    expect(parseJsonFallback(response)).toEqual({ labels: [] });
  });

  it("records malformed output types without recording values", () => {
    expect(describeOutputShape({ labels: [{ entryId: "secret", label: { text: "bad" } }] })).toEqual({
      labels: {
        type: "array",
        length: 1,
        items: [{ entryId: "string", label: "object" }],
      },
    });
  });

  it("can omit the output token cap entirely", () => {
    expect(outputTokenOption(undefined)).toEqual({});
    expect(outputTokenOption(1400)).toEqual({ maxTokens: 1400 });
  });

  it("salvages valid proposals and guides users about a truncated tail", async () => {
    const raw = { labels: [
      { entryId: "good", label: "Useful checkpoint", kind: "checkpoint", rationale: "done", confidence: 0.9 },
      { entryId: "tail", label: "Partial" },
    ] };
    const response = { stopReason: "toolUse", content: [{ type: "toolCall", id: "call", name: "submit_tree_labels", arguments: raw }] } as unknown as AssistantMessage;
    const ctx = {
      model: { provider: "test", id: "model" },
      modelRegistry: {
        getProvider: () => ({ streamSimple: () => ({ result: async () => response }) }),
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }),
      },
    } as unknown as ExtensionContext;
    const settings = { ...loadSettings(process.cwd(), false), model: "current", outputTokens: 1400, maxLabels: 12 };
    const result = await generateProposals(ctx, { text: "tree", exposedIds: new Set(["good", "tail"]), nodeCount: 2, omittedCount: 0 }, settings);
    expect(result.proposals).toHaveLength(1);
    expect(result.warnings.join(" ")).toContain("Provider default — no extension cap");
  });

  it("classifies an entirely malformed capped response as truncation", async () => {
    const raw = { labels: [{ entryId: "tail", label: "Partial" }] };
    const response = { stopReason: "toolUse", content: [{ type: "toolCall", id: "call", name: "submit_tree_labels", arguments: raw }] } as unknown as AssistantMessage;
    const ctx = {
      model: { provider: "test", id: "model" },
      modelRegistry: {
        getProvider: () => ({ streamSimple: () => ({ result: async () => response }) }),
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }),
      },
    } as unknown as ExtensionContext;
    const settings = { ...loadSettings(process.cwd(), false), model: "current", outputTokens: 1400 };
    await expect(generateProposals(ctx, { text: "tree", exposedIds: new Set(["tail"]), nodeCount: 1, omittedCount: 0 }, settings))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "output-truncated" } });
  });
});
