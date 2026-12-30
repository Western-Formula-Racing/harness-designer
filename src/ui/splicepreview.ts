/** Telling where a new splice will go, and what it does to the branch it goes in, before it is put there. */
import type { DialogSection } from "@/app/context";
import { parseLengthMm } from "@/core/length";
import type { SplicePlacement } from "@/core/spliceplace";
import type { Translate } from "@/i18n";

/** A length as it was written, a bare number with the millimetres it stands for. */
function lengthText(t: Translate, len: string): string {
  if (!len.trim()) return t("splicePreview.unknown");
  return /[0-9]$/.test(len) && parseLengthMm(len) !== null ? `${len} mm` : len;
}

/** One sentence for each splice, and a table of the branches whose length it changes or adds. */
export function spliceSection(t: Translate, splices: readonly SplicePlacement[]): DialogSection {
  const text: string[] = [];
  const rows = [[t("splicePreview.branchHead"), t("splicePreview.length")]];
  for (const { name, at, ends, split, stub } of splices) {
    const named = ends.map((end) => end || t("props.linkedNode.unnamed"));
    text.push(
      t(`splicePreview.${at}${ends.length ? "" : "Alone"}`, {
        name,
        list: named.join(at === "branch" ? " – " : ", "),
      }),
    );
    if (split) {
      const [a = "", b = ""] = named;
      const estimate = (len: string): string =>
        len ? t("splicePreview.estimate", { len: lengthText(t, len) }) : lengthText(t, len);
      rows.push(
        [t("splicePreview.now", { a, b }), lengthText(t, split.len)],
        [t("splicePreview.piece", { a, b: name }), estimate(split.pieces[0])],
        [t("splicePreview.piece", { a: name, b }), estimate(split.pieces[1])],
      );
      text.push(t(split.pieces.some(Boolean) ? "splicePreview.halved" : "splicePreview.unmeasured"));
    }
    if (stub !== undefined) {
      rows.push([
        t("splicePreview.stub", { name }),
        t("splicePreview.stubLength", { len: lengthText(t, stub) }),
      ]);
    }
  }
  return { body: text.join("\n"), rows };
}

/** What to say of the branches that were split, once they have been: which lengths to correct, and which to write. */
export function splitNotes(t: Translate, splices: readonly SplicePlacement[]): string[] {
  const split = splices.flatMap((s) => s.split ?? []);
  const halved = split.filter((s) => s.pieces.some(Boolean)).map((s) => s.len);
  const lost = split.filter((s) => s.len && !s.pieces.some(Boolean));
  return [
    ...(halved.length ? [t("toast.netSplit", { list: halved.join(", ") })] : []),
    ...lost.map(({ len }) => t("toast.branchSplit", { len })),
  ];
}
