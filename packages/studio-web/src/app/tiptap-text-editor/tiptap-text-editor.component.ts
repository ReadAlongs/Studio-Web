import { Editor } from "@tiptap/core";
import { Fragment, Node as PMNode, Slice } from "@tiptap/pm/model";
import { Placeholder } from "@tiptap/extensions/placeholder";

import {
  AfterViewInit,
  Component,
  ElementRef,
  Input,
  OnDestroy,
  ViewChild,
  forwardRef,
  inject,
} from "@angular/core";
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from "@angular/forms";

import { G2pErrors, findG2pErrors, setG2pErrors } from "./g2p-errors";
import {
  continueAfterPageBreakSelection,
  emptyDoc,
  schemaExtensions,
} from "./schema/nodes";
import {
  LINE_BREAK,
  docToPlainText,
  plainTextToDoc,
} from "./schema/serializers";

@Component({
  selector: "app-tiptap-text-editor",
  templateUrl: "./tiptap-text-editor.component.html",
  styleUrls: ["./tiptap-text-editor.component.sass"],
  standalone: false,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => TiptapTextEditorComponent),
      multi: true,
    },
  ],
})
export class TiptapTextEditorComponent
  implements AfterViewInit, OnDestroy, ControlValueAccessor
{
  @ViewChild("editorContainer")
  private editorContainer!: ElementRef<HTMLElement>;
  @Input() placeholder = "";
  // Aliased so callers keep writing the usual `data-test-id="..."` attribute;
  // forwarded onto the actual editable element below, since Playwright's
  // getByTestId(...).fill() needs a real input/textarea/contenteditable, not
  // this component's host tag.
  @Input("data-test-id") testId = "";

  private hostElement = inject(ElementRef);
  protected editor?: Editor;

  private pendingContent: PMNode | null = null;
  private onChange: (doc: PMNode) => void = () => {};
  private onTouched: () => void = () => {};

  ngAfterViewInit(): void {
    // Angular keeps the plain `data-test-id="..."` attribute on the host
    // tag in addition to reading it into the `testId` Input above; remove
    // it so only the real editable node below carries the test id (Angular
    // getByTestId(...) would otherwise match both and throw a strict-mode
    // "resolved to 2 elements" error).
    this.hostElement.nativeElement.removeAttribute("data-test-id");

    this.editor = new Editor({
      element: this.editorContainer.nativeElement,
      extensions: [
        ...schemaExtensions,
        G2pErrors,
        // `sentence`, not `paragraph`, is the textblock in this schema, so
        // the default placeholder traversal (which doesn't descend into
        // non-textblock parents) would never reach it without this.
        Placeholder.configure({
          placeholder: this.placeholder,
          includeChildren: true,
        }),
      ],
      content: (this.pendingContent ?? emptyDoc()).toJSON(),
      // TipTap mounts its own contenteditable node as a child of `element`
      // above, so the test id has to be attached here to land on the actual
      // editable DOM node (what Playwright's getByTestId(...).fill() needs),
      // not on our static container div.
      editorProps: {
        attributes: {
          "data-test-id": this.testId,
          "aria-label": this.placeholder,
          "aria-multiline": "true",
          // Browsers don't have dictionaries for most of our languages.
          spellcheck: "false",
        },
        // Copying out needs to produce the same plain-text convention that
        // plainTextToDoc reads back in (pagebreak -> two blank lines, an
        // empty paragraph -> one) — otherwise the default DOM-based copy
        // (an atomic pagebreak's <hr> has no text content) silently drops
        // page breaks on copy/paste round trips.
        clipboardTextSerializer: (slice) => docToPlainText(slice.content),
        // Content copied from this editor keeps its structure, so that moving
        // text around doesn't lose its translations. Everything else is
        // reduced to plain text and rebuilt by plainTextToDoc, rather than
        // letting parseHTML interpret whatever markup the clipboard offers.
        handlePaste: (view, event) => {
          const html = event.clipboardData?.getData("text/html") ?? "";
          if (html.includes("data-pm-slice") && html.includes("data-type=")) {
            return false;
          }
          const text = event.clipboardData?.getData("text/plain");
          if (!text) {
            return false;
          }
          // A final line break ends the last line; it isn't a blank line.
          const lines = text.replace(/(\r\n|\r|\n)$/, "");
          const { tr } = view.state;
          if (/[\r\n\v\f\u0085\u2028\u2029]/.test(lines)) {
            // The editor has its own instance of the schema, so nodes have to
            // be rebuilt for it. maxOpen lets the first and last lines join
            // the text around the cursor, instead of breaking out into
            // paragraphs of their own.
            const content = Fragment.fromJSON(
              view.state.schema,
              plainTextToDoc(lines).toJSON().content,
            );
            tr.replaceSelection(Slice.maxOpen(content));
          } else {
            tr.insertText(lines);
          }
          view.dispatch(tr.scrollIntoView());
          return true;
        },
      },
      onUpdate: ({ editor }) => this.onChange(editor.state.doc),
      onBlur: () => this.onTouched(),
    });
  }

  ngOnDestroy(): void {
    this.editor?.destroy();
  }

  insertPageBreak(): void {
    const editor = this.editor;
    if (!editor) {
      return;
    }
    editor.chain().focus().insertPageBreak().run();
    // If nothing followed the just-inserted pagebreak (e.g. it landed at
    // the end of the doc), the selection is now a NodeSelection on it —
    // same situation as Enter on an already-selected pagebreak, so this
    // reuses that fix (schema/nodes.ts) to add somewhere to keep typing.
    continueAfterPageBreakSelection(editor);
  }

  /**
   * Highlights the words that g2p couldn't process. Returns false if none of
   * them could be found, e.g. because the text has changed since.
   */
  showG2pErrors(errorWords: string[], partialRas: string): boolean {
    const editor = this.editor;
    if (!editor) {
      return false;
    }
    const ranges = findG2pErrors(editor.state.doc, errorWords, partialRas);
    editor.view.dispatch(setG2pErrors(editor.state, ranges));
    return ranges.length > 0;
  }

  clearG2pErrors(): void {
    if (this.editor) {
      this.editor.view.dispatch(setG2pErrors(this.editor.state, []));
    }
  }

  writeValue(doc: PMNode | null): void {
    this.pendingContent = doc;
    this.editor?.commands.setContent((doc ?? emptyDoc()).toJSON(), {
      emitUpdate: false,
    });
  }

  registerOnChange(fn: (doc: PMNode) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.editor?.setEditable(!isDisabled);
  }
}
