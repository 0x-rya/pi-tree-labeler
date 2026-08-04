import { createHash, randomUUID } from "node:crypto";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";

type LabelEntry = Extract<SessionEntry, { type: "label" }>;
import { showConfig } from "./tree-labeler/config.ts";
import { generateProposals } from "./tree-labeler/model.ts";
import { APPLY_ENTRY_TYPE, reconstructOwnership } from "./tree-labeler/ownership.ts";
import { reviewProposals } from "./tree-labeler/review.ts";
import { buildSemanticTree, serializeTree } from "./tree-labeler/semantic-tree.ts";
import { syncSessionName } from "./tree-labeler/session-name.ts";
import { loadSettings } from "./tree-labeler/settings.ts";
import { latestPendingRun, loadRuns, saveRun } from "./tree-labeler/store.ts";
import type { ApplyLedger, LabelProposal, LabelRun, ProposalConflict, TreeLabelerSettings } from "./tree-labeler/types.ts";

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function publicSettings(settings: TreeLabelerSettings): LabelRun["settings"] {
  const { prompt, ...rest } = settings;
  return { ...rest, promptHash: hash(prompt) };
}

function notify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error" = "info") {
  if (ctx.hasUI) ctx.ui.notify(message, level);
}

function splitConflicts(
  proposals: LabelProposal[],
  entries: SessionEntry[],
): { safe: LabelProposal[]; conflicts: ProposalConflict[] } {
  const ownership = reconstructOwnership(entries);
  const ids = new Set(entries.map((entry) => entry.id));
  const safe: LabelProposal[] = [];
  const conflicts: ProposalConflict[] = [];
  for (const proposal of proposals) {
    if (!ids.has(proposal.entryId)) {
      conflicts.push({ ...proposal, conflict: "Target entry no longer exists" });
      continue;
    }
    const latest = ownership.latestLabelEntryByTarget.get(proposal.entryId);
    if (latest && !ownership.ownedLabelEntryIds.has(latest.id)) {
      conflicts.push({ ...proposal, conflict: latest.label === undefined ? "Target was manually cleared" : `Manual label is protected: ${latest.label}` });
      continue;
    }
    if (latest?.label === proposal.label) continue;
    safe.push(proposal);
  }
  return { safe, conflicts };
}

async function applyLabels(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  run: LabelRun,
  selected: LabelProposal[],
): Promise<void> {
  const currentEntries = ctx.sessionManager.getEntries();
  const { safe, conflicts } = splitConflicts(selected, currentEntries);
  run.conflicts.push(...conflicts);
  const changes: ApplyLedger["changes"] = [];

  for (const proposal of safe) {
    const before = ctx.sessionManager.getEntries();
    const previousLabel = ctx.sessionManager.getLabel(proposal.entryId);
    pi.setLabel(proposal.entryId, proposal.label);
    const appended = ctx.sessionManager.getEntries().slice(before.length);
    const labelEntry = [...appended].reverse().find((entry): entry is LabelEntry => entry.type === "label" && entry.targetId === proposal.entryId && entry.label === proposal.label);
    if (!labelEntry) throw new Error(`Pi did not expose the label entry created for ${proposal.entryId}.`);
    const change = { targetId: proposal.entryId, previousLabel, label: proposal.label, labelEntryId: labelEntry.id };
    changes.push(change);
    const ledger: ApplyLedger = { version: 1, runId: run.id, changes: [change] };
    pi.appendEntry(APPLY_ENTRY_TYPE, ledger);
  }

  run.status = "applied";
  run.applied = changes.map((change) => ({ entryId: change.targetId, label: change.label, labelEntryId: change.labelEntryId }));
  syncSessionName(pi, ctx, loadSettings(ctx.cwd, ctx.isProjectTrusted()));
  await saveRun(run);
  notify(ctx, `Applied ${changes.length} tree label${changes.length === 1 ? "" : "s"}${conflicts.length ? `; skipped ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}` : ""}.`);
}

function formatHistory(runs: LabelRun[]): string {
  if (!runs.length) return "No tree-label runs for this session.";
  return runs.map((run) => `${run.id.slice(0, 8)}  ${run.createdAt}  ${run.status}  ${run.proposals.length} proposal(s)  ${run.model}`).join("\n");
}

export default function treeLabeler(pi: ExtensionAPI) {
  let epoch = 0;
  let inFlight: Promise<void> | undefined;
  let lastUserTurns = 0;
  let lastBranchPoints = 0;
  let compactDirty = false;

  const topologyState = (ctx: ExtensionContext) => {
    const entries = ctx.sessionManager.getEntries();
    const userTurns = entries.filter((entry) => entry.type === "message" && entry.message.role === "user").length;
    const settings = loadSettings(ctx.cwd, ctx.isProjectTrusted());
    const ownership = reconstructOwnership(entries);
    const activeIds = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
    const branchPoints = buildSemanticTree(ctx.sessionManager.getTree(), activeIds, ownership, settings).filter((node) => node.branchPoint).length;
    return { userTurns, branchPoints, settings };
  };

  pi.on("session_start", (_event, ctx) => {
    epoch += 1;
    const state = topologyState(ctx);
    lastUserTurns = state.userTurns;
    lastBranchPoints = state.branchPoints;
    compactDirty = false;
    syncSessionName(pi, ctx, state.settings);
  });
  pi.on("session_shutdown", () => { epoch += 1; inFlight = undefined; compactDirty = false; });

  const run = async (ctx: ExtensionContext, forceApply: boolean, trigger: "manual" | "automatic" = "manual") => {
    if (inFlight) {
      notify(ctx, "A tree-label run is already in progress.", "warning");
      return inFlight;
    }
    const startedEpoch = epoch;
    const work = (async () => {
      if ("waitForIdle" in ctx) await (ctx as ExtensionCommandContext).waitForIdle();
      const settings = loadSettings(ctx.cwd, ctx.isProjectTrusted());
      if (!settings.enabled) throw new Error("treeLabeler.enabled is false.");
      const inputSessionId = ctx.sessionManager.getSessionId();
      const inputLeafId = ctx.sessionManager.getLeafId();
      const entries = ctx.sessionManager.getEntries();
      const ownership = reconstructOwnership(entries);
      const activeIds = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
      const semantic = buildSemanticTree(ctx.sessionManager.getTree(), activeIds, ownership, settings);
      if (!semantic.length) throw new Error("This session has no labelable conversation entries.");
      const serialized = serializeTree(semantic, settings);
      const inputTreeDigest = hash(serialized.text);
      notify(ctx, `Curating ${serialized.nodeCount} tree entries…`);
      const generated = await generateProposals(ctx, serialized, settings);
      const currentOwnership = reconstructOwnership(ctx.sessionManager.getEntries());
      const currentActiveIds = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
      const currentSemantic = buildSemanticTree(ctx.sessionManager.getTree(), currentActiveIds, currentOwnership, settings);
      const currentTreeDigest = hash(serializeTree(currentSemantic, settings).text);
      if (epoch !== startedEpoch || ctx.sessionManager.getSessionId() !== inputSessionId || ctx.sessionManager.getLeafId() !== inputLeafId || currentTreeDigest !== inputTreeDigest) {
        throw new Error("Session tree changed while labels were being generated; discarded stale result.");
      }
      const current = splitConflicts(generated.proposals, ctx.sessionManager.getEntries());
      const runRecord: LabelRun = {
        version: 1,
        id: randomUUID(),
        sessionId: inputSessionId,
        createdAt: new Date().toISOString(),
        status: "proposed",
        trigger,
        model: generated.model,
        settings: publicSettings(settings),
        treeDigest: inputTreeDigest,
        leafId: inputLeafId,
        exposedNodes: serialized.nodeCount,
        omittedNodes: serialized.omittedCount,
        proposals: current.safe,
        conflicts: current.conflicts,
        ...(settings.persistPayloads ? { prompt: generated.prompt, response: generated.raw } : {}),
      };
      if (!current.safe.length) runRecord.status = "discarded";
      await saveRun(runRecord);
      if (!current.safe.length) {
        notify(ctx, current.conflicts.length ? `No safe labels proposed; ${current.conflicts.length} conflicted with manual state.` : "The curator found no worthwhile new labels.");
        return;
      }

      if (forceApply || settings.applyMode === "auto") {
        await applyLabels(pi, ctx, runRecord, current.safe);
        return;
      }
      if (settings.applyMode === "manual" || trigger === "automatic") {
        notify(ctx, `Saved ${current.safe.length} proposals. Run /tree-labels review to inspect them.`);
        return;
      }
      const selected = await reviewProposals(current.safe, ctx as ExtensionCommandContext);
      if (selected === undefined) {
        notify(ctx, `Saved ${current.safe.length} pending proposals.`);
        return;
      }
      await applyLabels(pi, ctx, runRecord, selected);
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      notify(ctx, `Tree labeling failed: ${message}`, "error");
    }).finally(() => { inFlight = undefined; });
    inFlight = work;
    return work;
  };

  pi.on("session_compact", (event, ctx) => {
    const settings = loadSettings(ctx.cwd, ctx.isProjectTrusted());
    if (settings.automation.enabled && settings.automation.onCompaction) compactDirty = true;
    if (!event.willRetry && compactDirty) {
      compactDirty = false;
      void run(ctx, false, "automatic");
    }
  });

  pi.on("session_tree", (_event, ctx) => {
    const state = topologyState(ctx);
    lastUserTurns = state.userTurns;
    lastBranchPoints = state.branchPoints;
    syncSessionName(pi, ctx, state.settings);
    if (state.settings.automation.enabled && state.settings.automation.onTreeNavigation) void run(ctx, false, "automatic");
  });

  pi.on("agent_settled", (_event, ctx) => {
    const state = topologyState(ctx);
    if (!state.settings.automation.enabled) {
      lastUserTurns = state.userTurns;
      lastBranchPoints = state.branchPoints;
      compactDirty = false;
      return;
    }
    const enoughTurns = state.userTurns - lastUserTurns >= state.settings.automation.afterTurns;
    const newBranch = state.settings.automation.onBranchCreated && state.branchPoints > lastBranchPoints;
    const shouldRun = enoughTurns || newBranch || (compactDirty && state.settings.automation.onCompaction);
    if (shouldRun) {
      lastUserTurns = state.userTurns;
      lastBranchPoints = state.branchPoints;
      compactDirty = false;
      void run(ctx, false, "automatic");
    }
  });

  pi.registerCommand("tree-labels", {
    description: "Curate, review, and apply semantic labels for the Pi session tree",
    getArgumentCompletions(prefix) {
      return ["run", "run --apply", "review", "apply-pending", "discard", "status", "history", "config", "config global", "config project"].filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value }));
    },
    handler: async (args, ctx) => {
      const command = args.trim();
      if (!command || command === "run") return run(ctx, false);
      if (command === "run --apply" || command === "apply") return run(ctx, true);
      if (command === "review") {
        await ctx.waitForIdle();
        const pending = await latestPendingRun(ctx.sessionManager.getSessionId());
        if (!pending) return notify(ctx, "No pending tree-label proposal.", "warning");
        const { safe, conflicts } = splitConflicts(pending.proposals, ctx.sessionManager.getEntries());
        pending.conflicts.push(...conflicts);
        if (!safe.length) {
          pending.status = "discarded";
          await saveRun(pending);
          return notify(ctx, "No pending proposals remain safe to apply.", "warning");
        }
        const selected = await reviewProposals(safe, ctx);
        if (selected !== undefined) await applyLabels(pi, ctx, pending, selected);
        else if (ctx.mode !== "tui") notify(ctx, "Review UI requires TUI mode. Use /tree-labels apply-pending to apply all safe pending labels.", "warning");
        return;
      }
      if (command === "apply-pending") {
        await ctx.waitForIdle();
        const pending = await latestPendingRun(ctx.sessionManager.getSessionId());
        if (!pending) return notify(ctx, "No pending tree-label proposal.", "warning");
        await applyLabels(pi, ctx, pending, pending.proposals);
        return;
      }
      if (command === "discard") {
        const pending = await latestPendingRun(ctx.sessionManager.getSessionId());
        if (!pending) return notify(ctx, "No pending tree-label proposal.", "warning");
        pending.status = "discarded";
        await saveRun(pending);
        notify(ctx, `Discarded pending run ${pending.id.slice(0, 8)}.`);
        return;
      }
      if (command === "config" || command === "config global" || command === "config project") {
        await showConfig(ctx, command === "config global" ? "global" : command === "config project" ? "project" : undefined);
        return;
      }
      if (command === "history") {
        const history = formatHistory(await loadRuns(ctx.sessionManager.getSessionId()));
        if (ctx.mode === "tui") await ctx.ui.input("Tree-label history", history);
        else notify(ctx, history);
        return;
      }
      if (command === "status") {
        const settings = loadSettings(ctx.cwd, ctx.isProjectTrusted());
        const ownership = reconstructOwnership(ctx.sessionManager.getEntries());
        const owned = [...ownership.latestLabelEntryByTarget.values()].filter((entry) => ownership.ownedLabelEntryIds.has(entry.id)).length;
        notify(ctx, `Tree labeler: model=${settings.model}, exposure=${settings.exposure}, apply=${settings.applyMode}, session-naming=${settings.sessionNaming.enabled ? "on" : "off"}, owned=${owned}, manual-clears=${ownership.manuallyClearedTargets.size}.`);
        return;
      }
      notify(ctx, "Usage: /tree-labels [run [--apply] | review | apply-pending | discard | config [global|project] | status | history]", "warning");
    },
  });
}
