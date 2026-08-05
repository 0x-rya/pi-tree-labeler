# pi-tree-labeler

LLM-curated navigation labels for the [Pi coding agent](https://pi.dev). It analyzes the real session tree and proposes sparse labels for branch roots, decisions, checkpoints, outcomes, and useful endpoints.

## Install

```bash
pi install npm:pi-tree-labeler
```

Or try it for one run:

```bash
pi -e npm:pi-tree-labeler
```

For local development:

```bash
pi -e /path/to/pi-tree-labeler
```

## Commands

```text
/tree-labels              Generate and review proposals
/tree-labels run          Generate and review proposals
/tree-labels run --apply  Generate and apply safe proposals
/tree-labels review       Reopen the newest pending proposal
/tree-labels apply-pending Apply all safe labels in the newest pending proposal
/tree-labels discard      Discard the newest pending proposal
/tree-labels config       Configure every option interactively
/tree-labels config global
/tree-labels config project
/tree-labels status       Show automation countdown, activity, triggers, and pending work
/tree-labels history      Show recent runs
```

The default review UI uses **Up/Down**, **Space** to toggle proposals, **Enter** to apply, and **Escape** to leave the proposal pending.

`/tree-labels config` provides an interactive editor for every setting below. Its model picker lists Pi's currently authenticated models plus `current`, which follows Pi's active model. Choose global or trusted project scope; `/tree-labels config global` and `/tree-labels config project` skip the scope prompt.

## Configuration

Add `treeLabeler` to `~/.pi/agent/settings.json`, or to trusted project `.pi/settings.json`:

```json
{
  "treeLabeler": {
    "enabled": true,
    "model": "current",
    "thinkingLevel": "off",
    "applyMode": "review",
    "automation": {
      "enabled": false,
      "afterTurns": 5,
      "onBranchCreated": true,
      "onTreeNavigation": true,
      "onCompaction": true
    },
    "sessionNaming": {
      "enabled": true,
      "fallbackToMessage": true,
      "maxChars": 80
    },
    "exposure": "balanced",
    "prompt": "Prefer labels that help me resume abandoned implementation paths.",
    "maxLabels": 12,
    "maxLabelChars": 48,
    "maxNodes": 400,
    "excerptChars": 420,
    "maxInputChars": 48000,
    "outputTokens": null,
    "timeoutSecs": 30,
    "includeToolNames": true,
    "persistPayloads": false
  }
}
```

### Exposure modes

All modes omit raw tool results, thinking blocks, images, and hidden custom messages.

- `balanced` — sends the whole tree as a compact structural map, with richer excerpts for branch points, branch roots, endpoints, existing labels, and the checked-out path. Recommended default.
- `tree` — sends the whole structural map and gives every exposed entry its full configured excerpt. Best context, highest token cost.
- `branch` — sends only the currently checked-out root-to-leaf path. Cheapest and most private, but unable to understand or label abandoned sibling branches.
- `neighborhood` — sends the whole tree as a compact map, but reserves rich excerpts for the checked-out path and its immediate sibling branch roots/endpoints. Useful for large trees.

### Apply modes

- `review` — show a checklist after generation (default).
- `auto` — apply safe proposals immediately when a run is requested.
- `manual` — save proposals for `/tree-labels review`.

### Output token budget

Set `"outputTokens": null` to omit `maxTokens` from the labeling request and use the provider/model default. The config wizard calls this **Provider default — no extension cap**. Set an integer from 256–8000 to enforce an extension-level cap.

### Actionable errors and partial output

Known failures are classified by root cause and include a concrete next step: change the relevant config, authenticate/select a model, reload after schema changes, or report a compatibility issue with the failed run ID. If a response contains valid proposals followed by a malformed/truncated item, valid proposals are retained and the malformed item is skipped with guidance instead of failing the entire run. Failed-run logs store the same classification and guidance.

## Safety and ownership

- Manual labels and manual clears are protected.
- Labels created by this extension are tracked through session-local audit entries and may be updated on later runs.
- Uncertain ownership is treated as manual.
- Thinking blocks, raw tool results, images, hidden custom messages, and cwd are not exposed. Common home-directory paths and credential patterns are redacted best-effort; conversation excerpts can still contain sensitive text.
- Successful and failed run metadata is stored under `~/.pi/agent/pi-tree-labeler/runs/<session-id>/`. Failures always record the stage, error type, and a value-free output-shape diagnostic. Exact prompts and malformed/raw responses are stored only with `persistPayloads: true`.

## Automation

Automation is opt-in. When enabled, it runs after a configured number of settled user turns, when a new branch point appears, after `/tree` navigation, or after compaction. With `applyMode: "review"` or `"manual"`, background runs save proposals without opening an unsolicited modal. With `applyMode: "auto"`, safe labels are applied immediately.

Each run operates on an immutable snapshot of the entries exposed when it started. New prompts, labels, bookkeeping entries, branch growth, and checkouts do not cancel it; newer entries are simply left for a later run. Only timeout, provider abort, or session shutdown/reload stops an in-flight request.

A persistent footer status makes the controller visible:

```text
tree-labels: manual
tree-labels: 2/5 turns +branch/tree/compact
tree-labels: running (tree-navigation)
tree-labels: 4 pending · 0/5 turns +branch/tree/compact
```

`/tree-labels status` opens a detailed panel showing whether automation is enabled, current activity and trigger, turn progress and turns remaining, event triggers, pending proposals, last outcome, model/apply/exposure settings, and ownership counts.

## Checked-out section naming

Session naming is enabled by default. On session resume, `/tree` checkout, and label application, the session name becomes the nearest label on the active path. If that path has no label, it can fall back to the latest user message. Redundant names are not re-appended. Configure or disable this under **Session naming…** in `/tree-labels config`.

## Current scope

Version 0.1 includes direct-model curation, topology-aware automation, review/apply flows, audit history, and manual-label protection. Planned follow-ons are profile management, richer review editing, cooldown controls, and an optional `@tintinweb/pi-subagents` executor.
