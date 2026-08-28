import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { offerLimitIncrease, selectOption, serializeSettings, showConfig } from "../extensions/tree-labeler/config.ts";
import { resolveSettings, settingSource } from "../extensions/tree-labeler/settings.ts";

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
    expect(resolveSettings({ treeLabeler: { outputTokens: 99999 } }).outputTokens).toBe(64000);
  });

  it("defaults model-aware limits and limit-increase prompts on", () => {
    const settings = resolveSettings({});
    expect(settings.autoLimits).toBe(true);
    expect(settings.offerLimitIncreases).toBe(true);
    expect(serializeSettings(settings)).toMatchObject({ autoLimits: true, offerLimitIncreases: true });
  });

  it("reports whether an effective setting comes from project or global scope", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "pi-tree-labeler-source-"));
    try {
      await fs.mkdir(path.join(cwd, ".pi"), { recursive: true });
      await fs.writeFile(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ treeLabeler: { applyMode: "auto" } }));
      expect(settingSource(cwd, true, "applyMode")).toBe("project");
      expect(settingSource(cwd, false, "applyMode")).not.toBe("project");
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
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

  it("offers and persists a per-limit project increase", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "pi-tree-labeler-settings-"));
    const notifications: string[] = [];
    const ctx = {
      cwd,
      mode: "tui",
      isProjectTrusted: () => true,
      ui: {
        notify: (message: string) => notifications.push(message),
        custom: async (factory: (...args: any[]) => any) => new Promise<string | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 16 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          component.handleInput("\r");
        }),
      },
    } as unknown as ExtensionCommandContext;
    const settings = { ...resolveSettings({ treeLabeler: { autoLimits: false, maxNodes: 500 } }), offerLimitIncreases: true };

    try {
      await offerLimitIncrease(ctx, settings, ["maxNodes"]);
      const saved = JSON.parse(await fs.readFile(path.join(cwd, ".pi", "settings.json"), "utf8"));
      expect(saved.treeLabeler.maxNodes).toBe(1000);
      expect(notifications.join(" ")).toContain("Raised Max nodes");
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it("warns in global config when this directory has project overrides", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "pi-tree-labeler-global-warning-"));
    let rendered = "";
    await fs.mkdir(path.join(cwd, ".pi"), { recursive: true });
    await fs.writeFile(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ treeLabeler: { applyMode: "auto", maxNodes: 900 } }));
    const ctx = {
      cwd,
      mode: "tui",
      hasUI: true,
      isProjectTrusted: () => true,
      ui: {
        theme: { fg: (_color: string, text: string) => text },
        notify() {},
        custom: async (factory: (...args: any[]) => any) => new Promise<string | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 20 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          rendered = component.render(120).join("\n");
          component.handleInput("\x1b");
        }),
      },
    } as unknown as ExtensionCommandContext;

    try {
      await showConfig(ctx, "global");
      const lines = rendered.split("\n");
      const heading = lines.find((line) => line.includes("Tree labeler settings"));
      const warning = lines.find((line) => line.includes("⚠"));
      expect(heading).not.toContain("⚠");
      expect(warning).toContain("⚠  Project Setting Found, They Will Override This!");
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it("organizes settings into category submenus", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "pi-tree-labeler-sections-"));
    const screens: string[] = [];
    let dialog = 0;
    const inputs = [
      ["\r"],
      ["\r"],
      ["\x1b[B", "\x1b[B", "\r"],
      [...Array.from({ length: 7 }, () => "\x1b[B"), "\r"],
    ];
    const ctx = {
      cwd,
      mode: "tui",
      hasUI: true,
      isProjectTrusted: () => true,
      ui: {
        theme: { fg: (color: string, text: string) => color === "warning" ? `<warning>${text}</warning>` : text },
        notify() {},
        custom: async (factory: (...args: any[]) => any) => new Promise<string | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 20 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          screens.push(component.render(100).join("\n"));
          for (const input of inputs[dialog++] ?? []) component.handleInput(input);
        }),
      },
    } as unknown as ExtensionCommandContext;

    try {
      await showConfig(ctx, "project");
      expect(screens[0]).toContain("General…");
      expect(screens[0]).toContain("Model and capacity…");
      expect(screens[1]).toContain("Extension enabled:");
      expect(screens[3]).toMatch(/<warning>(?:enabled|disabled)<\/warning>/);
      expect(screens[3]).toContain("<warning>Save to project · unsaved changes</warning>");
      expect(JSON.parse(await fs.readFile(path.join(cwd, ".pi", "settings.json"), "utf8")).treeLabeler).toBeDefined();
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it("persists timeout increases in seconds even though runtime settings use milliseconds", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "pi-tree-labeler-timeout-"));
    const ctx = {
      cwd,
      mode: "tui",
      isProjectTrusted: () => true,
      ui: {
        notify() {},
        custom: async (factory: (...args: any[]) => any) => new Promise<string | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 16 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          component.handleInput("\r");
        }),
      },
    } as unknown as ExtensionCommandContext;
    const settings = { ...resolveSettings({ treeLabeler: { autoLimits: true } }), timeoutMs: 300_000 };

    try {
      await offerLimitIncrease(ctx, settings, ["timeoutMs"]);
      const saved = JSON.parse(await fs.readFile(path.join(cwd, ".pi", "settings.json"), "utf8"));
      expect(saved.treeLabeler.timeoutSecs).toBe(600);
      expect(saved.treeLabeler.timeoutMs).toBeUndefined();
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });

  it("scrolls long TUI option lists and selects an initially hidden item", async () => {
    const options = Array.from({ length: 20 }, (_, index) => `item-${String(index).padStart(2, "0")}`);
    let scrolledLines: string[] = [];
    const ctx = {
      mode: "tui",
      ui: {
        custom: async (factory: (...args: any[]) => any) => new Promise<string | undefined>((resolve) => {
          const component = factory(
            { terminal: { rows: 16 }, requestRender() {} },
            { fg: (_color: string, text: string) => text, bold: (text: string) => text },
            {},
            resolve,
          );
          for (let index = 0; index < 12; index += 1) component.handleInput("\x1b[B");
          scrolledLines = component.render(80);
          component.handleInput("\r");
        }),
      },
    } as unknown as ExtensionCommandContext;

    await expect(selectOption(ctx, "Long list", options)).resolves.toBe("item-12");
    expect(scrolledLines.join("\n")).toContain("item-12");
    expect(scrolledLines.join("\n")).toContain("(13/20)");
    expect(scrolledLines.join("\n")).not.toContain("item-00");
  });
});
