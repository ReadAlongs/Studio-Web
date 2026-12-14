import { Editor } from "@tiptap/core";

import { G2pErrors, findG2pErrors, setG2pErrors } from "./g2p-errors";
import { schemaExtensions } from "./schema/nodes";
import { docToReadAlongXml, plainTextToDoc } from "./schema/serializers";

describe("g2p error highlighting", () => {
  let editor: Editor;

  // What the backend returns for the text below, shortened.
  const partialRas = `<read-along><text><body><div type="page">
    <p><s><w ARPABET="AY">I</w> <w ARPABET="AE M">am</w> <w ARPABET="">42</w>.</s>
    <s do-not-align="true" class="sentence__translation">J'ai 42 ans.</s></p>
    <p><s/></p>
    <p><s>“<w ARPABET="">42</w>” <w ARPABET="Y EH S">yes</w>, <w ARPABET="B AE D">bad</w></s></p>
  </div></body></text></read-along>`;

  const highlighted = () =>
    Array.from(editor.view.dom.querySelectorAll(".g2p-error")).map(
      (element) => element.textContent,
    );
  // Positions of the two "42"s in "I am 42." and "“42” yes, bad".
  let first: { from: number; to: number };
  let second: { from: number; to: number };

  beforeEach(() => {
    editor = new Editor({
      extensions: [...schemaExtensions, G2pErrors],
      content: plainTextToDoc("I am 42.\n\n“42” yes, bad").toJSON(),
    });
    const ranges = findG2pErrors(editor.state.doc, ["42", "bad"], partialRas);
    [first, second] = ranges;
    editor.view.dispatch(setG2pErrors(editor.state, ranges));
  });

  afterEach(() => editor.destroy());

  it("highlights the words that failed, without changing the document", () => {
    // "bad" has a pronunciation, but the backend reported it as invalid.
    expect(highlighted()).toEqual(["42", "42", "bad"]);
    expect(docToReadAlongXml(editor.state.doc)).toContain("<s>I am 42.</s>");
  });

  it("clears only the word that was edited", () => {
    editor.view.dispatch(editor.state.tr.insertText("Now ", 2));
    expect(highlighted()).toEqual(["42", "42", "bad"]);

    editor.view.dispatch(
      editor.state.tr.insertText("forty two", first.from + 4, first.to + 4),
    );
    expect(highlighted()).toEqual(["42", "bad"]);
  });

  it("treats typing at the end of a word as editing it, but not a space", () => {
    editor.view.dispatch(editor.state.tr.insertText(" ", second.to));
    expect(highlighted()).toEqual(["42", "42", "bad"]);
    editor.view.dispatch(editor.state.tr.insertText("0", second.to));
    expect(highlighted()).toEqual(["42", "bad"]);
  });

  it("skips sentences that have changed since the request", () => {
    editor.view.dispatch(editor.state.tr.insertText("Now ", 2));
    expect(findG2pErrors(editor.state.doc, ["42"], partialRas).length).toBe(1);
  });
});
