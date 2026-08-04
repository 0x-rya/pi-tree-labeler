import { describe, expect, it } from "vitest";
import { serializeSettings } from "../extensions/tree-labeler/config.ts";
import { resolveSettings } from "../extensions/tree-labeler/settings.ts";

describe("tree-labeler settings", () => {
  it("defaults to a capped output budget when the setting is absent", () => {
    expect(resolveSettings({}).outputTokens).toBe(1400);
  });

  it("uses null as the round-trip representation for an uncapped provider default", () => {
    const settings = resolveSettings({ treeLabeler: { outputTokens: null } });
    expect(settings.outputTokens).toBeUndefined();
    expect(serializeSettings(settings).outputTokens).toBeNull();
  });

  it("accepts and clamps custom output budgets", () => {
    expect(resolveSettings({ treeLabeler: { outputTokens: 2400 } }).outputTokens).toBe(2400);
    expect(resolveSettings({ treeLabeler: { outputTokens: 1 } }).outputTokens).toBe(256);
    expect(resolveSettings({ treeLabeler: { outputTokens: 99999 } }).outputTokens).toBe(8000);
  });

  it("deep-merges project automation and naming overrides over global settings", () => {
    const settings = resolveSettings(
      { treeLabeler: {
        automation: { enabled: true, afterTurns: 9, onCompaction: false },
        sessionNaming: { enabled: false, maxChars: 60 },
      } },
      { treeLabeler: {
        automation: { afterTurns: 2 },
        sessionNaming: { maxChars: 100 },
      } },
    );
    expect(settings.automation).toMatchObject({ enabled: true, afterTurns: 2, onCompaction: false });
    expect(settings.sessionNaming).toMatchObject({ enabled: false, maxChars: 100 });
  });
});
