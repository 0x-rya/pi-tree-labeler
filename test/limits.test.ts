import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { applyModelAwareLimits, inspectModelLimitAvailability, suggestedLimitValue } from "../extensions/tree-labeler/limits.ts";
import { resolveSettings } from "../extensions/tree-labeler/settings.ts";

describe("model-aware limits", () => {
  it("derives capacity from Pi model metadata instead of a provider allowlist", () => {
    const settings = resolveSettings({ treeLabeler: { model: "current", autoLimits: true } });
    const ctx = {
      model: { provider: "open-source-lab", id: "frontier-oss", contextWindow: 131_072, maxTokens: 32_768 },
    } as unknown as ExtensionContext;
    const availability = inspectModelLimitAvailability(ctx, "current");
    expect(availability).toMatchObject({ available: true, contextWindow: 131_072, maxTokens: 32_768 });
    const profile = applyModelAwareLimits(ctx, settings);
    expect(profile.model).toBe("open-source-lab/frontier-oss");
    expect(profile.settings.outputTokens).toBe(32_768);
    expect(profile.settings.maxInputChars).toBe(308_019);
    expect(profile.settings.maxLabels).toBe(50);
    expect(profile.settings.timeoutMs).toBe(300_000);
  });

  it("reports unavailable auto limits when model metadata cannot be resolved", () => {
    const ctx = { model: undefined, modelRegistry: { getAvailable: () => [] } } as unknown as ExtensionContext;
    expect(inspectModelLimitAvailability(ctx, "missing/model")).toMatchObject({ available: false, model: "missing/model" });
  });

  it("leaves custom limits unchanged when automatic limits are disabled", () => {
    const settings = resolveSettings({ treeLabeler: { autoLimits: false, maxNodes: 123, outputTokens: 999 } });
    const ctx = {
      model: { provider: "test", id: "model", contextWindow: 1_000_000, maxTokens: 64_000 },
    } as unknown as ExtensionContext;
    expect(applyModelAwareLimits(ctx, settings).settings).toBe(settings);
  });

  it("suggests a bounded increase for each manually configurable limit", () => {
    const settings = { ...resolveSettings({ treeLabeler: { autoLimits: false, maxNodes: 500 } }), timeoutMs: 300_000 };
    expect(suggestedLimitValue("maxNodes", settings)).toBe(1000);
    expect(suggestedLimitValue("timeoutMs", settings)).toBe(600_000);
  });
});
