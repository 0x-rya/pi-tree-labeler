import { describe, expect, it } from "vitest";
import type { SessionTreeNode } from "@earendil-works/pi-coding-agent";
import { semanticSnapshot } from "../extensions/pi-tree-labeler.ts";
import { buildSemanticTree, serializeTree } from "../extensions/tree-labeler/semantic-tree.ts";
import { reconstructOwnership } from "../extensions/tree-labeler/ownership.ts";
import { loadSettings } from "../extensions/tree-labeler/settings.ts";

const at = new Date(0).toISOString();
const user = (id: string, parentId: string | null, text: string, children: SessionTreeNode[] = []): SessionTreeNode => ({
  entry: { type: "message", id, parentId, timestamp: at, message: { role: "user", content: text, timestamp: 0 } },
  children,
});

describe("semantic tree", () => {
  it("detects branch points, roots, and leaves", () => {
    const left = user("left", "root", "approach A");
    const right = user("right", "root", "approach B");
    const roots = [user("root", null, "start", [left, right])];
    const settings = { ...loadSettings(process.cwd(), false), includeToolNames: false };
    const nodes = buildSemanticTree(roots, new Set(["root", "right"]), reconstructOwnership([]), settings);
    expect(nodes.find((n) => n.id === "root")?.branchPoint).toBe(true);
    expect(nodes.find((n) => n.id === "left")?.branchRoot).toBe(true);
    expect(nodes.find((n) => n.id === "right")?.leaf).toBe(true);
  });

  it("handles very deep trees iteratively", () => {
    let root = user("n11999", "n11998", "last");
    for (let i = 11998; i >= 0; i--) root = user(`n${i}`, i ? `n${i - 1}` : null, `turn ${i}`, [root]);
    const settings = { ...loadSettings(process.cwd(), false), maxNodes: 50 };
    const nodes = buildSemanticTree([root], new Set(), reconstructOwnership([]), settings);
    expect(nodes).toHaveLength(12000);
  });

  it("rewrites omitted parents to exposed ancestors", () => {
    let root = user("n9", "n8", "last");
    for (let i = 8; i >= 0; i--) root = user(`n${i}`, i ? `n${i - 1}` : null, `turn ${i}`, [root]);
    const settings = { ...loadSettings(process.cwd(), false), maxNodes: 5, maxInputChars: 8000 };
    const nodes = buildSemanticTree([root], new Set(["n9"]), reconstructOwnership([]), settings);
    const serialized = serializeTree(nodes, settings);
    for (const line of serialized.text.split("\n").filter((value) => /^n\d+ \|/.test(value))) {
      const parent = line.split(" | ")[1];
      expect(parent === "ROOT" || serialized.exposedIds.has(parent)).toBe(true);
    }
  });

  it("keeps neighborhood detail narrower than balanced detail", () => {
    const remoteLeaf = user("remote-leaf", "remote-mid", "x".repeat(300));
    const remoteMid = user("remote-mid", "remote", "remote work", [remoteLeaf]);
    const remote = user("remote", "root", "remote branch", [remoteMid]);
    const active = user("active", "root", "active branch");
    const roots = [user("root", null, "start", [active, remote])];
    const base = { ...loadSettings(process.cwd(), false), excerptChars: 400, maxInputChars: 20000 };
    const nodes = buildSemanticTree(roots, new Set(["root", "active"]), reconstructOwnership([]), base);
    const balanced = serializeTree(nodes, { ...base, exposure: "balanced" }).text.split("\n").find((line) => line.startsWith("remote-leaf |"))!;
    const neighborhood = serializeTree(nodes, { ...base, exposure: "neighborhood" }).text.split("\n").find((line) => line.startsWith("remote-leaf |"))!;
    expect(balanced.length).toBeGreaterThan(neighborhood.length + 150);
  });

  it("reports node, excerpt, and input limits when serialization clips data", () => {
    let root = user("n11", "n10", "x".repeat(500));
    for (let i = 10; i >= 0; i--) root = user(`n${i}`, i ? `n${i - 1}` : null, "x".repeat(500), [root]);
    const settings = { ...loadSettings(process.cwd(), false), autoLimits: false, maxNodes: 10, excerptChars: 80, maxInputChars: 8000 };
    const nodes = buildSemanticTree([root], new Set(), reconstructOwnership([]), settings);
    const serialized = serializeTree(nodes, settings);
    expect(serialized.limitsHit).toContain("maxNodes");
    expect(serialized.limitsHit).toContain("excerptChars");
  });

  it("keeps proposals valid across bookkeeping and unrelated tree growth", () => {
    const settings = loadSettings(process.cwd(), false);
    const before = buildSemanticTree([user("root", null, "start")], new Set(["root"]), reconstructOwnership([]), settings);
    const exposed = new Set(["root"]);
    const after = [
      { ...before[0], existingLabel: "new bookkeeping label", ownership: "manual" as const, childCount: 1, leaf: false },
      { ...before[0], id: "new", parentId: "root", excerpt: "later unrelated growth", active: false },
    ];
    expect(semanticSnapshot(after, exposed)).toBe(semanticSnapshot(before, exposed));
  });

  it("invalidates proposals when exposed semantic content changes", () => {
    const settings = loadSettings(process.cwd(), false);
    const before = buildSemanticTree([user("root", null, "start")], new Set(["root"]), reconstructOwnership([]), settings);
    const after = [{ ...before[0], excerpt: "changed content" }];
    expect(semanticSnapshot(after, new Set(["root"]))).not.toBe(semanticSnapshot(before, new Set(["root"])));
  });
});
