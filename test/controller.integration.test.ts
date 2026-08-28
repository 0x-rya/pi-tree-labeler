import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  SessionEntry,
  SessionTreeNode,
} from "@earendil-works/pi-coding-agent";
import type { GenerateResult } from "../extensions/tree-labeler/model.ts";
import type { LabelRun, TreeLabelerSettings } from "../extensions/tree-labeler/types.ts";

const mocked = vi.hoisted(() => ({
  generate: vi.fn(),
  saved: [] as LabelRun[],
  settings: undefined as TreeLabelerSettings | undefined,
  review: vi.fn(),
  offerLimitIncrease: vi.fn(),
}));

vi.mock("../extensions/tree-labeler/model.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extensions/tree-labeler/model.ts")>();
  return { ...actual, generateProposals: mocked.generate };
});
vi.mock("../extensions/tree-labeler/settings.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../extensions/tree-labeler/settings.ts")>();
  return { ...actual, loadSettings: () => mocked.settings! };
});
vi.mock("../extensions/tree-labeler/store.ts", () => ({
  saveRun: vi.fn(async (run: LabelRun) => {
    const index = mocked.saved.findIndex((item) => item.id === run.id);
    const copy = structuredClone(run);
    if (index >= 0) mocked.saved[index] = copy;
    else mocked.saved.push(copy);
  }),
  loadRuns: vi.fn(async () => [...mocked.saved].reverse()),
  latestPendingRun: vi.fn(async () => [...mocked.saved].reverse().find((run) => run.status === "proposed")),
}));
vi.mock("../extensions/tree-labeler/session-name.ts", () => ({ syncSessionName: vi.fn() }));
vi.mock("../extensions/tree-labeler/review.ts", () => ({ reviewProposals: mocked.review }));
vi.mock("../extensions/tree-labeler/config.ts", () => ({ showConfig: vi.fn(), offerLimitIncrease: mocked.offerLimitIncrease }));
vi.mock("../extensions/tree-labeler/status-ui.ts", () => ({ showStatusPanel: vi.fn() }));

import installTreeLabeler from "../extensions/pi-tree-labeler.ts";
import { LabelGenerationError, LabelingAbortedError } from "../extensions/tree-labeler/model.ts";

const at = new Date(0).toISOString();

function defaultSettings(): TreeLabelerSettings {
  return {
    enabled: true,
    model: "current",
    thinkingLevel: "off",
    prompt: "label sparsely",
    exposure: "balanced",
    applyMode: "manual",
    automation: {
      enabled: true,
      afterTurns: 2,
      onBranchCreated: true,
      onTreeNavigation: true,
      onCompaction: true,
    },
    sessionNaming: { enabled: false, fallbackToMessage: false, maxChars: 80 },
    autoLimits: false,
    offerLimitIncreases: true,
    maxNodes: 400,
    excerptChars: 420,
    maxInputChars: 48_000,
    maxLabels: 12,
    maxLabelChars: 48,
    outputTokens: 1400,
    timeoutMs: 30_000,
    includeToolNames: false,
    persistPayloads: false,
  };
}

function generated(proposals: GenerateResult["proposals"] = []): GenerateResult {
  return { proposals, warnings: [], limitsHit: [], model: "test/model", prompt: "prompt", raw: { labels: proposals } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakePi {
  readonly handlers = new Map<string, Function[]>();
  readonly commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
  readonly setLabelCalls: Array<{ id: string; label: string | undefined }> = [];
  readonly statuses: Array<string | undefined> = [];
  readonly notifications: string[] = [];
  readonly entries: SessionEntry[] = [];
  leafId: string | null = null;
  sessionId = "session-a";
  private nextId = 1;

  constructor() {
    this.addUser("root task");
  }

  api(): ExtensionAPI {
    return {
      on: (event: string, handler: Function) => {
        const list = this.handlers.get(event) ?? [];
        list.push(handler);
        this.handlers.set(event, list);
      },
      registerCommand: (name: string, command: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) => this.commands.set(name, command),
      setLabel: (id: string, label: string | undefined) => {
        this.setLabelCalls.push({ id, label });
        this.append({ type: "label", targetId: id, label });
      },
      appendEntry: (customType: string, data: unknown) => this.append({ type: "custom", customType, data }),
      setSessionName: vi.fn(),
      getSessionName: vi.fn(),
    } as unknown as ExtensionAPI;
  }

  context(): ExtensionCommandContext {
    const sessionManager = {
      getEntries: () => this.entries,
      getBranch: () => this.branch(),
      getTree: () => this.tree(),
      getSessionId: () => this.sessionId,
      getLeafId: () => this.leafId,
      getLabel: (id: string) => this.labelFor(id),
      getSessionName: () => undefined,
    };
    return {
      mode: "tui",
      hasUI: true,
      cwd: process.cwd(),
      model: { provider: "test", id: "model" },
      modelRegistry: {},
      sessionManager,
      isProjectTrusted: () => false,
      isIdle: () => true,
      waitForIdle: async () => {},
      ui: {
        theme: { fg: (_color: string, text: string) => text },
        setStatus: (_key: string, value: string | undefined) => this.statuses.push(value),
        notify: (message: string) => this.notifications.push(message),
      },
    } as unknown as ExtensionCommandContext;
  }

  addUser(content: string, parentId: string | null = this.leafId, checkout = true): string {
    const id = `u${this.nextId++}`;
    this.entries.push({ type: "message", id, parentId, timestamp: at, message: { role: "user", content, timestamp: 0 } });
    if (checkout) this.leafId = id;
    return id;
  }

  mutateUser(id: string, content: string): void {
    const entry = this.entries.find((item) => item.id === id);
    if (entry?.type === "message" && entry.message.role === "user") entry.message.content = content;
  }

  addManualLabel(targetId: string, label: string): void {
    this.append({ type: "label", targetId, label });
  }

  async emit(event: string, payload: Record<string, unknown> = {}): Promise<void> {
    const ctx = this.context();
    await Promise.all((this.handlers.get(event) ?? []).map((handler) => handler({ type: event, ...payload }, ctx)));
  }

  private append(value: Record<string, unknown>): string {
    const id = `e${this.nextId++}`;
    this.entries.push({ ...value, id, parentId: this.leafId, timestamp: at } as SessionEntry);
    this.leafId = id;
    return id;
  }

  private branch(): SessionEntry[] {
    const byId = new Map(this.entries.map((entry) => [entry.id, entry]));
    const result: SessionEntry[] = [];
    let id = this.leafId;
    while (id) {
      const entry = byId.get(id);
      if (!entry) break;
      result.push(entry);
      id = entry.parentId;
    }
    return result.reverse();
  }

  private labelFor(targetId: string): string | undefined {
    let result: string | undefined;
    for (const entry of this.entries) if (entry.type === "label" && entry.targetId === targetId) result = entry.label;
    return result;
  }

  private tree(): SessionTreeNode[] {
    const labels = new Map<string, string | undefined>();
    for (const entry of this.entries) if (entry.type === "label") labels.set(entry.targetId, entry.label);
    const nodes = new Map(this.entries.map((entry) => [entry.id, { entry, children: [], label: labels.get(entry.id) } as SessionTreeNode]));
    const roots: SessionTreeNode[] = [];
    for (const node of nodes.values()) {
      const parent = node.entry.parentId ? nodes.get(node.entry.parentId) : undefined;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return roots;
  }
}

beforeEach(() => {
  mocked.saved.length = 0;
  mocked.settings = defaultSettings();
  mocked.generate.mockReset();
  mocked.generate.mockResolvedValue(generated());
  mocked.review.mockReset();
  mocked.review.mockResolvedValue(undefined);
  mocked.offerLimitIncrease.mockReset();
  mocked.offerLimitIncrease.mockResolvedValue(undefined);
});

describe("Pi lifecycle controller integration", () => {
  it("runs exactly at the turn threshold, not below it", async () => {
    const pi = new FakePi();
    installTreeLabeler(pi.api());
    await pi.emit("session_start");

    pi.addUser("turn two");
    await pi.emit("agent_settled");
    await flush();
    expect(mocked.generate).not.toHaveBeenCalled();

    pi.addUser("turn three");
    await pi.emit("agent_settled");
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledTimes(1));
  });

  it("coalesces simultaneous tree and compaction triggers into one follow-up", async () => {
    const first = deferred<GenerateResult>();
    mocked.generate.mockImplementationOnce(() => first.promise).mockResolvedValue(generated());
    const pi = new FakePi();
    installTreeLabeler(pi.api());
    await pi.emit("session_start");

    const command = pi.commands.get("tree-labels")!;
    const initial = command.handler("run", pi.context());
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledTimes(1));
    await pi.emit("session_tree", { newLeafId: pi.leafId, oldLeafId: pi.leafId });
    await pi.emit("session_compact", { willRetry: false, fromExtension: false, reason: "manual" });
    first.resolve(generated());
    await initial;
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledTimes(2));
    await flush();
    expect(mocked.generate).toHaveBeenCalledTimes(2);
  });

  it("aborts on shutdown without persisting a failed run and clears status", async () => {
    let observedSignal: AbortSignal | undefined;
    mocked.generate.mockImplementation((_ctx, _tree, _settings, signal: AbortSignal) => {
      observedSignal = signal;
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new LabelingAbortedError()), { once: true }));
    });
    const pi = new FakePi();
    installTreeLabeler(pi.api());
    await pi.emit("session_start");
    const running = pi.commands.get("tree-labels")!.handler("run", pi.context());
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    await pi.emit("session_shutdown", { reason: "quit" });
    await running;
    expect(observedSignal!.aborted).toBe(true);
    expect(mocked.saved).toEqual([]);
    expect(pi.statuses.at(-1)).toBeUndefined();
  });

  it("accepts append-only growth while a snapshot run is in flight", async () => {
    const pending = deferred<GenerateResult>();
    mocked.generate.mockReturnValue(pending.promise);
    const pi = new FakePi();
    const rootId = pi.entries[0].id;
    installTreeLabeler(pi.api());
    await pi.emit("session_start");
    const running = pi.commands.get("tree-labels")!.handler("run", pi.context());
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledOnce());

    pi.addUser("new append-only work");
    pending.resolve(generated([{ entryId: rootId, label: "Root section", kind: "checkpoint" }]));
    await running;
    expect(mocked.saved).toHaveLength(1);
    expect(mocked.saved[0]).toMatchObject({ status: "proposed", proposals: [{ entryId: rootId }] });
  });

  it("rejects a run when exposed source content changes", async () => {
    const pending = deferred<GenerateResult>();
    mocked.generate.mockReturnValue(pending.promise);
    const pi = new FakePi();
    const rootId = pi.entries[0].id;
    installTreeLabeler(pi.api());
    await pi.emit("session_start");
    const running = pi.commands.get("tree-labels")!.handler("run", pi.context());
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledOnce());

    pi.mutateUser(rootId, "mutated source text");
    pending.resolve(generated([{ entryId: rootId, label: "Stale", kind: "checkpoint" }]));
    await running;
    expect(mocked.saved).toHaveLength(1);
    expect(mocked.saved[0].status).toBe("failed");
    expect(mocked.saved[0].proposals).toEqual([]);
  });

  it("offers a timeout increase after an automatic run times out", async () => {
    mocked.generate.mockRejectedValue(new LabelGenerationError("timed out", {
      stage: "provider-request",
      code: "generation-timeout",
      rootCause: "The request timed out.",
      guidance: ["Increase timeout."],
      model: "test/model",
      prompt: "prompt",
    }));
    const pi = new FakePi();
    installTreeLabeler(pi.api());
    await pi.emit("session_start");
    pi.addUser("turn two");
    pi.addUser("turn three");

    await pi.emit("agent_settled");
    await vi.waitFor(() => expect(mocked.offerLimitIncrease).toHaveBeenCalled());

    expect(mocked.offerLimitIncrease.mock.calls[0][2]).toEqual(["timeoutMs"]);
  });

  it("never applies review-mode proposals without explicit review approval", async () => {
    mocked.settings = { ...defaultSettings(), applyMode: "review" };
    const pi = new FakePi();
    const rootId = pi.entries[0].id;
    mocked.generate.mockResolvedValue(generated([{ entryId: rootId, label: "Needs approval", kind: "checkpoint" }]));
    installTreeLabeler(pi.api());
    await pi.emit("session_start");

    await pi.commands.get("tree-labels")!.handler("run", pi.context());

    expect(mocked.review).toHaveBeenCalledOnce();
    expect(pi.setLabelCalls).toEqual([]);
    expect(mocked.saved[0]).toMatchObject({ status: "proposed", settings: { applyMode: "review" } });
  });

  it("applies only the proposals explicitly approved in review mode", async () => {
    mocked.settings = { ...defaultSettings(), applyMode: "review" };
    const pi = new FakePi();
    const rootId = pi.entries[0].id;
    const proposals = [
      { entryId: rootId, label: "Approved", kind: "checkpoint" as const },
      { entryId: pi.addUser("second"), label: "Rejected", kind: "endpoint" as const },
    ];
    mocked.generate.mockResolvedValue(generated(proposals));
    mocked.review.mockResolvedValue([proposals[0]]);
    installTreeLabeler(pi.api());
    await pi.emit("session_start");

    await pi.commands.get("tree-labels")!.handler("run", pi.context());

    expect(pi.setLabelCalls).toEqual([{ id: rootId, label: "Approved" }]);
  });

  it("turns a manual label added during generation into a conflict", async () => {
    const pending = deferred<GenerateResult>();
    mocked.generate.mockReturnValue(pending.promise);
    const pi = new FakePi();
    const rootId = pi.entries[0].id;
    installTreeLabeler(pi.api());
    await pi.emit("session_start");
    const running = pi.commands.get("tree-labels")!.handler("run --apply", pi.context());
    await vi.waitFor(() => expect(mocked.generate).toHaveBeenCalledOnce());

    pi.addManualLabel(rootId, "My manual label");
    pending.resolve(generated([{ entryId: rootId, label: "Generated label", kind: "checkpoint" }]));
    await running;
    expect(pi.setLabelCalls).toEqual([]);
    expect(mocked.saved).toHaveLength(1);
    expect(mocked.saved[0]).toMatchObject({ status: "discarded", conflicts: [{ entryId: rootId }] });
  });
});

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}
