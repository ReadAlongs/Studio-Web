import { ComponentFixture, TestBed } from "@angular/core/testing";

import { TiptapTextEditorComponent } from "./tiptap-text-editor.component";
import {
  docToReadAlongXml,
  parseReadAlongXml,
  plainTextToDoc,
} from "./schema/serializers";
import { MaterialModule } from "../material.module";

describe("TiptapTextEditorComponent", () => {
  let component: TiptapTextEditorComponent;
  let fixture: ComponentFixture<TiptapTextEditorComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MaterialModule],
      declarations: [TiptapTextEditorComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(TiptapTextEditorComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
  });

  const paste = (data: Record<string, string>) => {
    const clipboardData = new DataTransfer();
    Object.entries(data).forEach(([type, value]) =>
      clipboardData.setData(type, value),
    );
    (component as any).editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const pressEnter = () =>
    (component as any).editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  it("pastes into the middle of a sentence without splitting it", () => {
    const editor = (component as any).editor;
    const selectWorld = () => {
      component.writeValue(plainTextToDoc("Hello world. Bye."));
      editor.commands.setTextSelection({ from: 8, to: 13 });
    };

    selectWorld();
    paste({ "text/plain": "there\n" });
    expect(docToReadAlongXml(editor.state.doc)).toContain(
      "<p><s>Hello there. Bye.</s></p>",
    );

    selectWorld();
    paste({ "text/plain": "you\nand me" });
    expect(docToReadAlongXml(editor.state.doc)).toContain(
      "<p><s>Hello you</s><s>and me. Bye.</s></p>",
    );
  });

  describe("with a translated sentence", () => {
    const translated =
      '<p><s>Hej verden</s><s do-not-align="true" class="sentence__translation" xml:lang="eng">Hello</s></p>';
    const xml = () => docToReadAlongXml((component as any).editor.state.doc);

    beforeEach(() => {
      component.writeValue(
        parseReadAlongXml(
          `<read-along><text><body>${translated}</body></text></read-along>`,
        ).doc,
      );
    });

    it("shows the translation and lets it be removed", () => {
      const widget = fixture.nativeElement.querySelector(
        ".sentence-translations",
      );
      expect(widget.textContent).toContain("Hello");
      widget.querySelector("button").click();
      expect(xml()).toContain("<p><s>Hej verden</s></p>");
    });

    it("keeps the translation when cut and pasted within the editor", () => {
      const editor = (component as any).editor;
      editor.commands.selectAll();
      const { dom } = editor.view.serializeForClipboard(
        editor.state.selection.content(),
      );
      component.writeValue(null);
      paste({ "text/html": dom.innerHTML, "text/plain": "Hej verden" });
      expect(xml()).toContain(translated);
    });

    it("keeps the translation with its text when a line is opened above", () => {
      (component as any).editor.commands.setTextSelection(2);
      pressEnter();
      expect(xml()).toContain(translated.replace("<p>", "<p><s></s>"));
    });
  });

  it("normalizes a paste with a two-blank-line gap into a page break", () => {
    // Pastes directly into the freshly-created, still-empty editor —
    // exercises the isEmpty branch in handlePaste, not just the
    // normalization logic (already covered by serializers.spec.ts).
    const editor = (component as any).editor;
    paste({ "text/plain": "Hello world.\n\n\nGoodbye world." });

    const blocks = editor.getJSON().content.map((node: any) => node.type);
    expect(blocks).toEqual(["paragraph", "pagebreak", "paragraph"]);
  });

  it("copies out the same plain-text convention plainTextToDoc reads back in", () => {
    const editor = (component as any).editor;
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Hello world." }],
            },
          ],
        },
        { type: "pagebreak" },
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Page two." }],
            },
          ],
        },
      ],
    });
    editor.commands.selectAll();

    const { $from, $to } = editor.state.selection;
    const slice = editor.state.doc.slice($from.pos, $to.pos);
    const text = editor.view.someProp("clipboardTextSerializer", (f: any) =>
      f(slice, editor.view),
    );

    expect(text).toBe("Hello world.\n\n\nPage two.");
  });

  it("highlights a page break that a broader selection sweeps over, e.g. select-all", () => {
    const editor = (component as any).editor;
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Page one." }],
            },
          ],
        },
        { type: "pagebreak" },
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Page two." }],
            },
          ],
        },
      ],
    });
    const pagebreakDom = editor.view.dom.querySelector(
      '[data-type="pagebreak"]',
    );

    editor.commands.selectAll();
    expect(
      pagebreakDom.classList.contains("pagebreak-node--selected"),
    ).toBeTrue();

    // Collapsing back to a plain cursor inside "Page one." must clear it —
    // this isn't just a one-way toggle.
    editor.commands.setTextSelection(1);
    expect(
      pagebreakDom.classList.contains("pagebreak-node--selected"),
    ).toBeFalse();
  });

  it("leaves a paragraph to type into after inserting a page break at the end of the doc", () => {
    const editor = (component as any).editor;
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Page one." }],
            },
          ],
        },
      ],
    });
    editor.commands.focus("end");

    component.insertPageBreak();

    const blocks = editor.getJSON().content.map((node: any) => node.type);
    expect(blocks).toEqual(["paragraph", "pagebreak", "paragraph"]);
    // The cursor must land inside that trailing paragraph's sentence, not
    // e.g. remain a NodeSelection on the pagebreak, so typing works.
    expect(editor.state.selection.$from.parent.type.name).toBe("sentence");
  });

  it("adds a paragraph to type into when Enter is pressed on a selected trailing page break", () => {
    const editor = (component as any).editor;
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "sentence",
              content: [{ type: "text", text: "Page one." }],
            },
          ],
        },
        { type: "pagebreak" },
      ],
    });
    const pagebreakPos = editor.state.doc.content.firstChild.nodeSize;
    editor.commands.setNodeSelection(pagebreakPos);
    expect(editor.state.selection.node.type.name).toBe("pagebreak");

    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );

    const blocks = editor.getJSON().content.map((node: any) => node.type);
    expect(blocks).toEqual(["paragraph", "pagebreak", "paragraph"]);
    expect(editor.state.selection.$from.parent.type.name).toBe("sentence");
  });

  it("turns Enter-on-an-empty-line into a paragraph break while typing live", () => {
    const editor = (component as any).editor;

    // "hello" [Enter] "hello" [Enter][Enter] "hello" [Enter][Enter][Enter] "hello"
    editor.commands.focus("end");
    editor.commands.insertContent("hello");
    pressEnter();
    editor.commands.insertContent("hello");
    pressEnter();
    pressEnter();
    editor.commands.insertContent("hello");
    pressEnter();
    pressEnter();
    pressEnter();
    editor.commands.insertContent("hello");

    const xml = docToReadAlongXml(editor.state.doc);
    expect(xml).toContain(
      '<body><div type="page">' +
        "<p><s>hello</s><s>hello</s></p>" +
        "<p><s>hello</s></p>" +
        "<p><s></s></p>" +
        "<p><s>hello</s></p>" +
        "</div></body>",
    );
  });
});
