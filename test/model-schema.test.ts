import { describe, expect, it } from "vitest";
import { SubmitSchema } from "../extensions/tree-labeler/model.ts";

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
});
