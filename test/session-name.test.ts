import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { deriveCheckedOutSectionName } from "../extensions/tree-labeler/session-name.ts";

const at = new Date(0).toISOString();
const user = (id: string, parentId: string | null, content: string): SessionEntry => ({
  type: "message",
  id,
  parentId,
  timestamp: at,
  message: { role: "user", content, timestamp: 0 },
});
const settings = { enabled: true, fallbackToMessage: true, maxChars: 80 };

describe("checked-out section naming", () => {
  it("uses the nearest label on the active branch", () => {
    const branch = [user("root", null, "original task"), user("branch", "root", "try another design")];
    const labels = new Map([["root", "Auth refactor"], ["branch", "SQLite branch"]]);
    expect(deriveCheckedOutSectionName(branch, (id) => labels.get(id), settings)).toBe("SQLite branch");
  });

  it("falls back to the latest user message and truncates it", () => {
    const branch = [user("root", null, "A very long checked out section description")];
    expect(deriveCheckedOutSectionName(branch, () => undefined, { ...settings, maxChars: 20 })).toBe("A very long checked…");
  });

  it("does nothing when disabled", () => {
    expect(deriveCheckedOutSectionName([user("root", null, "task")], () => undefined, { ...settings, enabled: false })).toBeUndefined();
  });
});
