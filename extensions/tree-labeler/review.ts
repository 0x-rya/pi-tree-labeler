import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, Text } from "@earendil-works/pi-tui";
import type { LabelProposal } from "./types.ts";

export async function reviewProposals(
  proposals: LabelProposal[],
  ctx: ExtensionCommandContext,
): Promise<LabelProposal[] | undefined> {
  if (ctx.mode !== "tui") return undefined;
  if (!proposals.length) return [];

  return ctx.ui.custom<LabelProposal[] | undefined>((_tui, theme, _kb, done) => {
    let cursor = 0;
    const checked = proposals.map(() => true);
    return {
      invalidate() {},
      render(width: number) {
        const lines = [
          theme.fg("accent", theme.bold("Tree label proposals")),
          theme.fg("dim", "↑/↓ move · Space toggle · Enter apply · Esc cancel"),
          "",
        ];
        proposals.forEach((proposal, index) => {
          const marker = checked[index] ? "[x]" : "[ ]";
          const pointer = index === cursor ? "›" : " ";
          const main = `${pointer} ${marker} ${proposal.entryId}  ${proposal.label}  (${proposal.kind})`;
          lines.push(index === cursor ? theme.fg("accent", theme.bold(main)) : main);
          if (index === cursor && proposal.rationale) lines.push(theme.fg("muted", `      ${proposal.rationale}`));
        });
        return new Text(lines.join("\n"), 1, 0).render(width);
      },
      handleInput(data: string) {
        if (matchesKey(data, "up")) cursor = (cursor - 1 + proposals.length) % proposals.length;
        else if (matchesKey(data, "down")) cursor = (cursor + 1) % proposals.length;
        else if (matchesKey(data, "space")) checked[cursor] = !checked[cursor];
        else if (matchesKey(data, "enter")) done(proposals.filter((_, index) => checked[index]));
        else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) done(undefined);
      },
    };
  });
}
