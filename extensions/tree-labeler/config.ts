import { promises as fs } from "node:fs";
import path from "node:path";
import { getAgentDir, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_PROMPT, loadSettings } from "./settings.ts";
import type { TreeLabelerSettings } from "./types.ts";

type Scope = "global" | "project";
type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function settingsPath(ctx: ExtensionCommandContext, scope: Scope): string {
  return scope === "global" ? path.join(getAgentDir(), "settings.json") : path.join(ctx.cwd, ".pi", "settings.json");
}

export function serializeSettings(settings: TreeLabelerSettings): JsonObject {
  return {
    enabled: settings.enabled,
    model: settings.model,
    thinkingLevel: settings.thinkingLevel,
    prompt: settings.prompt,
    exposure: settings.exposure,
    applyMode: settings.applyMode,
    automation: { ...settings.automation },
    sessionNaming: { ...settings.sessionNaming },
    maxNodes: settings.maxNodes,
    excerptChars: settings.excerptChars,
    maxInputChars: settings.maxInputChars,
    maxLabels: settings.maxLabels,
    maxLabelChars: settings.maxLabelChars,
    outputTokens: settings.outputTokens ?? null,
    timeoutSecs: settings.timeoutMs / 1000,
    includeToolNames: settings.includeToolNames,
    persistPayloads: settings.persistPayloads,
  };
}

async function readRoot(file: string): Promise<JsonObject> {
  try {
    return object(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeScope(ctx: ExtensionCommandContext, scope: Scope, settings: TreeLabelerSettings | undefined): Promise<void> {
  const file = settingsPath(ctx, scope);
  const root = await readRoot(file);
  if (settings) root.treeLabeler = serializeSettings(settings);
  else delete root.treeLabeler;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(root, null, 2)}\n`, "utf8");
  await fs.rename(temporary, file);
}

function bool(value: boolean): string { return value ? "on" : "off"; }
function short(value: string, max = 42): string { return value.length <= max ? value : `${value.slice(0, max - 1)}…`; }

async function choose<T extends string>(ctx: ExtensionCommandContext, title: string, values: readonly T[], current: T): Promise<T | undefined> {
  const labels = values.map((value) => value === current ? `${value}  ✓` : value);
  const selected = await ctx.ui.select(title, labels);
  if (!selected) return undefined;
  return values[labels.indexOf(selected)];
}

async function numberInput(ctx: ExtensionCommandContext, title: string, current: number, min: number, max: number): Promise<number | undefined> {
  const raw = await ctx.ui.input(`${title} (${min}–${max})`, String(current));
  if (raw === undefined) return undefined;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    ctx.ui.notify(`Enter an integer from ${min} to ${max}.`, "warning");
    return undefined;
  }
  return value;
}

async function chooseExposure(ctx: ExtensionCommandContext, current: TreeLabelerSettings["exposure"]): Promise<TreeLabelerSettings["exposure"] | undefined> {
  const options: Array<{ value: TreeLabelerSettings["exposure"]; label: string }> = [
    { value: "balanced", label: "balanced — whole-tree map; detail around all landmarks (recommended)" },
    { value: "tree", label: "tree — maximum detail for every exposed entry; highest cost" },
    { value: "branch", label: "branch — checked-out path only; cheapest and most private" },
    { value: "neighborhood", label: "neighborhood — whole-tree map; detail near the checked-out path" },
  ];
  const labels = options.map((option) => `${option.label}${option.value === current ? "  ✓" : ""}`);
  const selected = await ctx.ui.select("How much of the session tree should the labeler see?", labels);
  if (!selected) return undefined;
  return options[labels.indexOf(selected)]?.value;
}

async function chooseModel(ctx: ExtensionCommandContext, current: string): Promise<string | undefined> {
  const models = ctx.modelRegistry.getAvailable()
    .map((model) => `${model.provider}/${model.id}`)
    .sort((a, b) => a.localeCompare(b));
  const values = ["current", ...models];
  const labels = values.map((value) => {
    const suffix = value === current ? "  ✓" : "";
    return value === "current" ? `current — follow Pi's selected model${suffix}` : `${value}${suffix}`;
  });
  const selected = await ctx.ui.select("Authenticated model for tree labeling", labels);
  if (!selected) return undefined;
  return values[labels.indexOf(selected)];
}

async function editAutomation(ctx: ExtensionCommandContext, draft: TreeLabelerSettings): Promise<void> {
  while (true) {
    const choices = [
      `Enabled: ${bool(draft.automation.enabled)}`,
      `Run after turns: ${draft.automation.afterTurns}`,
      `On new branch: ${bool(draft.automation.onBranchCreated)}`,
      `On /tree navigation: ${bool(draft.automation.onTreeNavigation)}`,
      `On compaction: ${bool(draft.automation.onCompaction)}`,
      "Back",
    ];
    const selected = await ctx.ui.select("Tree-label automation", choices);
    if (!selected || selected === "Back") return;
    const index = choices.indexOf(selected);
    if (index === 0) draft.automation.enabled = !draft.automation.enabled;
    if (index === 1) {
      const value = await numberInput(ctx, "Run after user turns", draft.automation.afterTurns, 1, 100);
      if (value !== undefined) draft.automation.afterTurns = value;
    }
    if (index === 2) draft.automation.onBranchCreated = !draft.automation.onBranchCreated;
    if (index === 3) draft.automation.onTreeNavigation = !draft.automation.onTreeNavigation;
    if (index === 4) draft.automation.onCompaction = !draft.automation.onCompaction;
  }
}

async function editSessionNaming(ctx: ExtensionCommandContext, draft: TreeLabelerSettings): Promise<void> {
  while (true) {
    const choices = [
      `Enabled: ${bool(draft.sessionNaming.enabled)}`,
      `Fallback to latest user message: ${bool(draft.sessionNaming.fallbackToMessage)}`,
      `Maximum name characters: ${draft.sessionNaming.maxChars}`,
      "Back",
    ];
    const selected = await ctx.ui.select("Checked-out section session naming", choices);
    if (!selected || selected === "Back") return;
    const index = choices.indexOf(selected);
    if (index === 0) draft.sessionNaming.enabled = !draft.sessionNaming.enabled;
    if (index === 1) draft.sessionNaming.fallbackToMessage = !draft.sessionNaming.fallbackToMessage;
    if (index === 2) {
      const value = await numberInput(ctx, "Maximum session-name characters", draft.sessionNaming.maxChars, 20, 120);
      if (value !== undefined) draft.sessionNaming.maxChars = value;
    }
  }
}

export async function showConfig(ctx: ExtensionCommandContext, requestedScope?: Scope): Promise<void> {
  if (!ctx.hasUI) {
    ctx.ui.notify("/tree-labels config requires TUI or RPC dialog support.", "warning");
    return;
  }
  let scope = requestedScope;
  if (!scope) {
    const scopes = ctx.isProjectTrusted() ? ["Global", "Project"] : ["Global"];
    const selected = await ctx.ui.select("Configure tree labeler", scopes);
    if (!selected) return;
    scope = selected === "Project" ? "project" : "global";
  }
  if (scope === "project" && !ctx.isProjectTrusted()) {
    ctx.ui.notify("Project settings cannot be changed until this project is trusted.", "error");
    return;
  }

  const draft = structuredClone(loadSettings(ctx.cwd, scope === "project" && ctx.isProjectTrusted()));
  while (true) {
    const choices = [
      `Extension enabled: ${bool(draft.enabled)}`,
      `Model: ${draft.model}`,
      `Thinking: ${draft.thinkingLevel}`,
      `Prompt: ${short(draft.prompt.replace(/\s+/g, " "))}`,
      `Exposure: ${draft.exposure} — ${draft.exposure === "balanced" ? "whole tree + landmark detail" : draft.exposure === "tree" ? "maximum detail" : draft.exposure === "branch" ? "checked-out path only" : "detail near checked-out path"}`,
      `Apply mode: ${draft.applyMode}`,
      `Automation… ${draft.automation.enabled ? "on" : "off"}`,
      `Session naming… ${draft.sessionNaming.enabled ? "on" : "off"}`,
      `Max nodes: ${draft.maxNodes}`,
      `Excerpt characters: ${draft.excerptChars}`,
      `Max input characters: ${draft.maxInputChars}`,
      `Max labels: ${draft.maxLabels}`,
      `Max label characters: ${draft.maxLabelChars}`,
      `Output tokens: ${draft.outputTokens ?? "provider default"}`,
      `Timeout seconds: ${draft.timeoutMs / 1000}`,
      `Include tool names: ${bool(draft.includeToolNames)}`,
      `Persist prompts/responses: ${bool(draft.persistPayloads)}`,
      `Save to ${scope}`,
      `Reset ${scope} overrides`,
      "Cancel",
    ];
    const selected = await ctx.ui.select(`Tree labeler settings (${scope})`, choices);
    if (!selected || selected === "Cancel") return;
    const index = choices.indexOf(selected);
    if (index === 0) draft.enabled = !draft.enabled;
    else if (index === 1) { const value = await chooseModel(ctx, draft.model); if (value) draft.model = value; }
    else if (index === 2) { const value = await choose(ctx, "Thinking level", ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const, draft.thinkingLevel); if (value) draft.thinkingLevel = value; }
    else if (index === 3) {
      const action = await ctx.ui.select("Custom labeling prompt", ["Replace prompt", "Restore default prompt", "Cancel"]);
      if (action === "Replace prompt") {
        const value = await ctx.ui.input("New labeling prompt", "Describe what should deserve a label…");
        if (value?.trim()) draft.prompt = value.trim();
      } else if (action === "Restore default prompt") draft.prompt = DEFAULT_PROMPT;
    }
    else if (index === 4) { const value = await chooseExposure(ctx, draft.exposure); if (value) draft.exposure = value; }
    else if (index === 5) { const value = await choose(ctx, "Apply mode", ["review", "auto", "manual"] as const, draft.applyMode); if (value) draft.applyMode = value; }
    else if (index === 6) await editAutomation(ctx, draft);
    else if (index === 7) await editSessionNaming(ctx, draft);
    else if (index === 8) { const value = await numberInput(ctx, "Maximum exposed nodes", draft.maxNodes, 20, 2000); if (value !== undefined) draft.maxNodes = value; }
    else if (index === 9) { const value = await numberInput(ctx, "Excerpt characters", draft.excerptChars, 80, 2000); if (value !== undefined) draft.excerptChars = value; }
    else if (index === 10) { const value = await numberInput(ctx, "Maximum input characters", draft.maxInputChars, 8000, 300000); if (value !== undefined) draft.maxInputChars = value; }
    else if (index === 11) { const value = await numberInput(ctx, "Maximum labels per run", draft.maxLabels, 1, 50); if (value !== undefined) draft.maxLabels = value; }
    else if (index === 12) { const value = await numberInput(ctx, "Maximum label characters", draft.maxLabelChars, 12, 120); if (value !== undefined) draft.maxLabelChars = value; }
    else if (index === 13) {
      const action = await ctx.ui.select("Output token budget", [
        `Provider default — no extension cap${draft.outputTokens === undefined ? "  ✓" : ""}`,
        `Set custom budget${draft.outputTokens !== undefined ? ` — ${draft.outputTokens}  ✓` : ""}`,
        "Cancel",
      ]);
      if (action?.startsWith("Provider default")) draft.outputTokens = undefined;
      else if (action?.startsWith("Set custom")) {
        const value = await numberInput(ctx, "Output token budget", draft.outputTokens ?? 1400, 256, 8000);
        if (value !== undefined) draft.outputTokens = value;
      }
    }
    else if (index === 14) { const value = await numberInput(ctx, "Timeout seconds", draft.timeoutMs / 1000, 5, 300); if (value !== undefined) draft.timeoutMs = value * 1000; }
    else if (index === 15) draft.includeToolNames = !draft.includeToolNames;
    else if (index === 16) draft.persistPayloads = !draft.persistPayloads;
    else if (index === 17) {
      await writeScope(ctx, scope, draft);
      ctx.ui.notify(`Saved tree-labeler settings to ${settingsPath(ctx, scope)}.`, "info");
      return;
    } else if (index === 18) {
      const confirmed = await ctx.ui.confirm(`Reset ${scope} tree-labeler settings?`, "This removes the treeLabeler section from that settings file.");
      if (confirmed) {
        await writeScope(ctx, scope, undefined);
        ctx.ui.notify(`Removed ${scope} tree-labeler overrides.`, "info");
        return;
      }
    }
  }
}
