import { Extension } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, Plugin, PluginKey, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

interface TextRange {
  from: number;
  to: number;
}

/**
 * Locates the words g2p couldn't process. `partialRas` is the document we sent,
 * as returned by the backend with every word wrapped in a `<w>`, so a word's
 * offset within its `<s>` is also its offset within our sentence. Using the
 * backend's own words avoids having to split text the way its tokenizers do.
 *
 * Sentences that no longer match, e.g. edited since the request, are skipped.
 */
export function findG2pErrors(
  doc: PMNode,
  errorWords: string[],
  partialRas: string,
): TextRange[] {
  const ras = new DOMParser().parseFromString(partialRas, "application/xml");
  const rasSentences = Array.from(
    ras.querySelectorAll('s:not([do-not-align="true"])'),
  ).filter((s) => s.textContent?.trim());

  const ranges: TextRange[] = [];
  let index = 0;
  doc.descendants((node, pos) => {
    if (node.type.name !== "sentence" || !node.textContent.trim()) {
      return;
    }
    const rasSentence = rasSentences[index++];
    if (rasSentence?.textContent !== node.textContent) {
      return;
    }
    let from = pos + 1; // inside the sentence
    rasSentence.childNodes.forEach((child) => {
      const text = child.textContent ?? "";
      if (child.nodeName === "w" && isG2pError(child as Element, errorWords)) {
        ranges.push({ from, to: from + text.length });
      }
      from += text.length;
    });
  });
  return ranges;
}

// A failed word usually has no pronunciation, but the backend can also leave it
// the invalid one it ended up with, so check the list of words as well.
function isG2pError(word: Element, errorWords: string[]): boolean {
  return (
    !word.getAttribute("ARPABET") ||
    errorWords.includes(word.textContent?.trim() ?? "")
  );
}

// Identifies the word at a range, including whether it runs on into the text on
// either side, so that typing at either end of a word counts as changing it.
function wordAt(doc: PMNode, { from, to }: TextRange): string {
  const isJoined = (a: number, b: number) =>
    /[\p{L}\p{M}\p{N}]/u.test(
      doc.textBetween(
        Math.max(a, 0),
        Math.min(b, doc.content.size),
        "\n",
        "\n",
      ),
    );
  return JSON.stringify([
    isJoined(from - 1, from),
    doc.textBetween(from, to, "\n", "\n"),
    isJoined(to, to + 1),
  ]);
}

const g2pErrorsKey = new PluginKey<DecorationSet>("g2pErrors");

export function setG2pErrors(
  state: EditorState,
  ranges: TextRange[],
): Transaction {
  return state.tr.setMeta(g2pErrorsKey, ranges);
}

/**
 * Underlines words that failed g2p until they're edited. These are decorations
 * rather than marks so that they can't end up in the document, its XML or the
 * undo history.
 */
export const G2pErrors = Extension.create({
  name: "g2pErrors",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: g2pErrorsKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, decorations) => {
            const ranges: TextRange[] | undefined = tr.getMeta(g2pErrorsKey);
            if (ranges) {
              return DecorationSet.create(
                tr.doc,
                ranges.map((range) =>
                  Decoration.inline(
                    range.from,
                    range.to,
                    { class: "g2p-error" },
                    { word: wordAt(tr.doc, range) },
                  ),
                ),
              );
            }
            if (!tr.docChanged) {
              return decorations;
            }
            const mapped = decorations.map(tr.mapping, tr.doc);
            return mapped.remove(
              mapped.find().filter((d) => wordAt(tr.doc, d) !== d.spec["word"]),
            );
          },
        },
        props: {
          decorations: (state) => g2pErrorsKey.getState(state),
        },
      }),
    ];
  },
});
