import { describe, expect, it } from "vitest";
import { classifyOwnership, reconstructOwnership, APPLY_ENTRY_TYPE } from "../extensions/tree-labeler/ownership.ts";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

const base = { parentId: null, timestamp: new Date(0).toISOString() };

describe("ownership", () => {
  it("protects manual labels and clears", () => {
    const entries = [
      { ...base, type: "label", id: "l1", targetId: "a", label: "manual" },
      { ...base, type: "label", id: "l2", targetId: "b", label: undefined },
    ] as SessionEntry[];
    const state = reconstructOwnership(entries);
    expect(classifyOwnership("a", state)).toBe("manual");
    expect(state.manuallyClearedTargets.has("b")).toBe(true);
  });

  it("recognizes only the latest committed extension label", () => {
    const entries = [
      { ...base, type: "label", id: "l1", targetId: "a", label: "auto" },
      { ...base, type: "custom", id: "c1", customType: APPLY_ENTRY_TYPE, data: { version: 1, runId: "r", changes: [{ targetId: "a", label: "auto", labelEntryId: "l1" }] } },
      { ...base, type: "label", id: "l2", targetId: "a", label: "edited" },
    ] as SessionEntry[];
    expect(classifyOwnership("a", reconstructOwnership(entries))).toBe("manual");
  });

  it("rejects forged or mismatched ledger references", () => {
    const entries = [
      { ...base, type: "label", id: "l1", targetId: "a", label: "manual" },
      { ...base, type: "custom", id: "c1", customType: APPLY_ENTRY_TYPE, data: { version: 1, runId: "r", changes: [{ targetId: "other", label: "manual", labelEntryId: "l1" }] } },
    ] as SessionEntry[];
    expect(classifyOwnership("a", reconstructOwnership(entries))).toBe("manual");
  });
});
