import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describeOutputShape, outputTokenOption, parseJsonFallback, SubmitSchema } from "../extensions/tree-labeler/model.ts";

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
});
