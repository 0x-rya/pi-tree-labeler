import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describeOutputShape, generateProposals, LabelGenerationError, LabelingAbortedError, outputTokenOption, parseJsonFallback, SubmitSchema } from "../extensions/tree-labeler/model.ts";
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
      type: "object",
      propertyCount: 1,
      properties: [{
        name: "labels",
        shape: {
          type: "array",
          length: 1,
          items: [{
            type: "object",
            propertyCount: 2,
            properties: [
              { name: "entryId", shape: "string" },
              { name: "label", shape: "object" },
            ],
          }],
        },
      }],
    });
    expect(JSON.stringify(describeOutputShape({ "SENSITIVE-KEY": "value" }))).not.toContain("SENSITIVE-KEY");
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
    const result = await generateProposals(ctx, { text: "tree", exposedIds: new Set(["good", "tail"]), nodeCount: 2, omittedCount: 0, limitsHit: [] }, settings);
    expect(result.proposals).toHaveLength(1);
    expect(result.warnings.join(" ")).toContain("Provider default — no extension cap");
  });

  it("classifies an entirely malformed capped response as truncation", async () => {
    const response = toolResponse({ labels: [{ entryId: "tail", label: "Partial" }] });
    await expect(generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings()))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "output-truncated" } });
  });

  it("retries prose once and accepts the corrected structured response", async () => {
    const responses = [
      { stopReason: "stop", content: [{ type: "text", text: "I should label this." }] },
      toolResponse({ labels: [] }),
    ] as unknown as AssistantMessage[];
    let calls = 0;
    const result = await generateProposals(fakeContext(async () => responses[calls++]), fakeTree(), fakeSettings());
    expect(calls).toBe(2);
    expect(result.proposals).toEqual([]);
  });

  it("does not retry a valid empty proposal list", async () => {
    let calls = 0;
    const response = toolResponse({ labels: [] });
    await expect(generateProposals(fakeContext(async () => { calls++; return response; }), fakeTree(), fakeSettings()))
      .resolves.toMatchObject({ proposals: [] });
    expect(calls).toBe(1);
  });

  it("retains valid proposals after a malformed middle item", async () => {
    const response = toolResponse({ labels: [
      { entryId: "good", label: "First", kind: "checkpoint", rationale: "ok", confidence: 1 },
      { entryId: "bad", label: 42, kind: "checkpoint" },
      { entryId: "tail", label: "Last", kind: "endpoint", rationale: "ok", confidence: 0.8 },
    ] });
    const result = await generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings());
    expect(result.proposals.map((proposal) => proposal.entryId)).toEqual(["good", "tail"]);
    expect(result.warnings).toHaveLength(2);
  });

  it("accepts a useful recovered proposal without nonessential rationale fields", async () => {
    const response = toolResponse({ labels: [{ entryId: "tail", label: "Recovered", kind: "checkpoint" }] });
    const result = await generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings());
    expect(result.proposals).toEqual([{ entryId: "tail", label: "Recovered", kind: "checkpoint" }]);
    expect(result.warnings).toEqual([]);
  });

  it("reports output-side limits reached by model responses", async () => {
    const response = toolResponse({ labels: [
      { entryId: "good", label: "A label longer than ten", kind: "checkpoint" },
      { entryId: "tail", label: "Another", kind: "endpoint" },
    ] });
    const result = await generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings({ maxLabels: 2, maxLabelChars: 10 }));
    expect(result.limitsHit).toEqual(expect.arrayContaining(["maxLabels", "maxLabelChars"]));
  });

  it("classifies uncapped malformed output as invalid rather than truncated", async () => {
    const response = toolResponse({ labels: [{ entryId: "tail", label: "Partial" }] });
    await expect(generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings({ outputTokens: undefined })))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "invalid-model-output" } });
  });

  it("does not leak unknown IDs or model prose through diagnostics", async () => {
    const partial = toolResponse({ labels: [
      { entryId: "good", label: "Good", kind: "checkpoint", rationale: "ok", confidence: 1 },
      { entryId: "SENSITIVE-AS-ID", label: "Bad", kind: "endpoint", rationale: "x", confidence: 0 },
    ] });
    const result = await generateProposals(fakeContext(async () => partial), fakeTree(), fakeSettings());
    expect(JSON.stringify(result.warnings)).not.toContain("SENSITIVE-AS-ID");

    const prose = { stopReason: "stop", content: [{ type: "text", text: "SENSITIVE_RESPONSE_TEXT" }] } as unknown as AssistantMessage;
    try {
      await generateProposals(fakeContext(async () => prose), fakeTree(), fakeSettings());
      throw new Error("expected generation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(LabelGenerationError);
      expect((error as Error).message).not.toContain("SENSITIVE_RESPONSE_TEXT");
      expect(JSON.stringify((error as LabelGenerationError).details.outputShape)).not.toContain("SENSITIVE_RESPONSE_TEXT");
    }
  });

  it("distinguishes timeout, session cancellation, and provider abort", async () => {
    const waitsForAbort = fakeContext((_messages, signal) => new Promise<AssistantMessage>((resolve) => {
      signal.addEventListener("abort", () => resolve(abortedResponse()), { once: true });
    }));
    await expect(generateProposals(waitsForAbort, fakeTree(), fakeSettings({ timeoutMs: 5 })))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "generation-timeout" } });

    const external = new AbortController();
    const cancelled = generateProposals(fakeContext((_messages, signal) => new Promise<AssistantMessage>((resolve) => {
      signal.addEventListener("abort", () => resolve(abortedResponse()), { once: true });
    })), fakeTree(), fakeSettings({ timeoutMs: 1000 }), external.signal);
    setTimeout(() => external.abort(), 0);
    await expect(cancelled).rejects.toBeInstanceOf(LabelingAbortedError);

    await expect(generateProposals(fakeContext(async () => abortedResponse()), fakeTree(), fakeSettings()))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "provider-aborted" } });
  });

  it("classifies multiple submit calls as missing structured output", async () => {
    const response = {
      stopReason: "toolUse",
      content: [
        { type: "toolCall", id: "one", name: "submit_tree_labels", arguments: { labels: [] } },
        { type: "toolCall", id: "two", name: "submit_tree_labels", arguments: { labels: [] } },
      ],
    } as unknown as AssistantMessage;
    await expect(generateProposals(fakeContext(async () => response), fakeTree(), fakeSettings()))
      .rejects.toMatchObject({ name: "LabelGenerationError", details: { code: "missing-structured-output" } });
  });
});

function fakeTree() {
  return { text: "tree", exposedIds: new Set(["good", "tail"]), nodeCount: 2, omittedCount: 0, limitsHit: [] };
}

function fakeSettings(overrides: Record<string, unknown> = {}) {
  return { ...loadSettings(process.cwd(), false), model: "current", outputTokens: 1400, timeoutMs: 1000, ...overrides };
}

function toolResponse(raw: unknown): AssistantMessage {
  return { stopReason: "toolUse", content: [{ type: "toolCall", id: "call", name: "submit_tree_labels", arguments: raw }] } as unknown as AssistantMessage;
}

function abortedResponse(): AssistantMessage {
  return { stopReason: "aborted", content: [] } as unknown as AssistantMessage;
}

function fakeContext(result: (messages: unknown[], signal: AbortSignal) => Promise<AssistantMessage>): ExtensionContext {
  return {
    model: { provider: "test", id: "model" },
    modelRegistry: {
      getProvider: () => ({
        streamSimple: (_model: unknown, context: { messages: unknown[] }, options: { signal: AbortSignal }) => ({ result: () => result(context.messages, options.signal) }),
      }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test" }),
    },
  } as unknown as ExtensionContext;
}
