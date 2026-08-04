import { describe, expect, it, vi } from "vitest";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { showStatusPanel } from "../extensions/tree-labeler/status-ui.ts";

describe("status UI", () => {
  it("uses a notification outside TUI mode", async () => {
    const notify = vi.fn();
    const ctx = { mode: "rpc", hasUI: true, ui: { notify } } as unknown as ExtensionCommandContext;
    await showStatusPanel(ctx, ["model: test", "pending: 2"]);
    expect(notify).toHaveBeenCalledWith("model: test · pending: 2", "info");
  });

  it("renders within narrow widths and closes on Enter", async () => {
    let rendered: string[] = [];
    let closed = false;
    const theme = {
      fg: (_color: string, value: string) => value,
      bold: (value: string) => value,
    };
    const ctx = {
      mode: "tui",
      hasUI: true,
      ui: {
        custom: async (factory: Function) => {
          const component = factory({}, theme, {}, () => { closed = true; });
          rendered = component.render(24);
          component.handleInput("\r");
        },
      },
    } as unknown as ExtensionCommandContext;
    await showStatusPanel(ctx, ["a deliberately long status line that must wrap"]);
    expect(rendered.length).toBeGreaterThan(1);
    expect(rendered.every((line) => visibleWidth(line) <= 24)).toBe(true);
    expect(closed).toBe(true);
  });
});
