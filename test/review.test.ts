import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { classifyReviewProposals, reviewProposals } from "../extensions/tree-labeler/review.ts";
import type { LabelProposal } from "../extensions/tree-labeler/types.ts";

const proposals: LabelProposal[] = [
  { entryId: "replace", label: "New checkpoint", kind: "checkpoint", rationale: "Updated state" },
  { entryId: "fresh", label: "Fresh outcome", kind: "outcome", rationale: "New landmark" },
];

describe("proposal review", () => {
  it("groups fresh labels before replacements and retains the current label", () => {
    const items = classifyReviewProposals(proposals, (id) => id === "replace" ? "Old checkpoint" : undefined);
    expect(items.map((item) => item.entryId)).toEqual(["fresh", "replace"]);
    expect(items[0]).toMatchObject({ replacement: false, currentLabel: undefined });
    expect(items[1]).toMatchObject({ replacement: true, currentLabel: "Old checkpoint" });
  });

  it("renders separate sections and a current-to-proposed replacement", async () => {
    let rendered = "";
    const ctx = {
      mode: "tui",
      sessionManager: { getLabel: (id: string) => id === "replace" ? "Old checkpoint" : undefined },
      ui: {
        custom: async (factory: (...args: any[]) => any) => new Promise<LabelProposal[] | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 24 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          rendered = component.render(100).join("\n");
          component.handleInput("\r");
        }),
      },
    } as unknown as ExtensionCommandContext;

    await reviewProposals(proposals, ctx);
    expect(rendered).toContain("Fresh labels");
    expect(rendered).toContain("Replacements");
    expect(rendered).toContain('"Old checkpoint" → "New checkpoint"');
    expect(rendered).toContain('new: "Fresh outcome"');
  });
});
