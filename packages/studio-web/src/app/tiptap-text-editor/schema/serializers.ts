import { Fragment, Node as PMNode } from "@tiptap/pm/model";

import { Translation, emptyDoc, schema } from "./nodes";

const XML_DECLARATION = "<?xml version='1.0' encoding='utf-8'?>";

// Line separators a plain-text source may use. Includes the vertical tab that
// Word copies for a soft line break.
export const LINE_BREAK = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/;

// XML 1.0 has no way to represent these, even escaped, and the backend rejects
// the whole document if it finds one.
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escapeXmlText(text: string): string {
  return text
    .replace(XML_ILLEGAL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlAttribute(value: string): string {
  return escapeXmlText(value).replace(/"/g, "&quot;");
}

function serializeTranslation({ text, lang }: Translation): string {
  const langAttribute = lang ? ` xml:lang="${escapeXmlAttribute(lang)}"` : "";
  return `<s do-not-align="true" class="sentence__translation"${langAttribute}>${escapeXmlText(text)}</s>`;
}

function serializeSentence(sentence: PMNode): string {
  const translations: Translation[] = sentence.attrs["translations"];
  return [
    `<s>${escapeXmlText(sentence.textContent)}</s>`,
    ...translations.map(serializeTranslation),
  ].join("");
}

function serializeParagraph(paragraph: PMNode): string {
  const sentences: string[] = [];
  paragraph.forEach((sentence) => sentences.push(serializeSentence(sentence)));
  return `<p>${sentences.join("")}</p>`;
}

// A paragraph with zero sentence children (as opposed to one empty sentence)
// renders as a childless <div>, which collapses to no visible height. Holding
// an empty sentence, as live typing's blank lines do (schema/nodes.ts's
// Sentence Enter handler), is what makes it show up as a blank line.
function emptyParagraph(): PMNode {
  return schema.nodes["paragraph"].create(null, [
    schema.nodes["sentence"].create(),
  ]);
}

function isEmptyParagraph(paragraph: PMNode): boolean {
  return paragraph.textContent.trim() === "";
}

// Collapses a run of R consecutive empty paragraphs to floor(R/2) `<p>`
// placeholders: a lone empty paragraph (isolated editing artifacts, e.g.
// the placeholder insertPageBreak leaves when its trailing paragraph never
// gets typed into) contributes nothing, a run of 2-3 (a single typed blank
// line, or that plus a stray artifact) contributes one spacer, and bigger
// runs (a deliberate larger gap) scale from there — matching how
// plainTextToDoc treats a run of blank lines, but applied here to whatever
// the live doc actually contains, not just parsed plain text.
//
// Blank lines at the end of a page are dropped: they show nothing, and the web
// component finds where a page ends from the last word of its last paragraph.
function serializePageParagraphs(paragraphs: PMNode[]): string[] {
  const result: string[] = [];
  let emptyRun = 0;
  const flushEmptyRun = () => {
    const spacerCount = Math.floor(emptyRun / 2);
    for (let i = 0; i < spacerCount; i++) {
      result.push("<p><s></s></p>");
    }
    emptyRun = 0;
  };
  for (const paragraph of paragraphs) {
    if (isEmptyParagraph(paragraph)) {
      emptyRun += 1;
    } else {
      flushEmptyRun();
      result.push(serializeParagraph(paragraph));
    }
  }
  return result;
}

/**
 * Serializes a TipTap doc to read-along-1.2 XML: pagebreak-delimited runs
 * of paragraphs become `<div type="page">`, paragraphs become `<p>`,
 * sentences become `<s>` holding plain text (the backend tokenizes and runs
 * g2p itself; `<w>` only appears in what it returns). A sentence's
 * translations follow it as `do-not-align` sentences, which the backend passes
 * through untouched. Language is embedded as `xml:lang`/`fallback-langs` on
 * `<text>`.
 */
export function docToReadAlongXml(doc: PMNode, lang: string = "und"): string {
  const pages: PMNode[][] = [[]];
  doc.forEach((node) => {
    if (node.type.name === "pagebreak") {
      pages.push([]);
    } else {
      pages[pages.length - 1].push(node);
    }
  });
  const divs = pages
    .map((paragraphs) => serializePageParagraphs(paragraphs))
    .filter((paragraphXml) => paragraphXml.length > 0)
    .map((paragraphXml) => `<div type="page">${paragraphXml.join("")}</div>`)
    .join("");
  return `${XML_DECLARATION}\n<read-along version="1.2"><text xml:lang="${escapeXmlAttribute(lang)}" fallback-langs="und"><body>${divs}</body></text></read-along>`;
}

export interface ParsedReadAlong {
  doc: PMNode;
  /** The document's language, or null if the file doesn't say. */
  lang: string | null;
  /** True if the file has content the editor can't represent. */
  hasUnsupportedContent: boolean;
}

const DO_NOT_ALIGN = '[do-not-align="true"]';

function isTranslation(sentence: Element): boolean {
  return /translation/.test(sentence.getAttribute("class") ?? "");
}

// Files may be indented, so line breaks in the XML aren't part of the text.
function normalizedText(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function parseParagraph(paragraph: Element): PMNode {
  const sentences: { text: string; translations: Translation[] }[] = [];
  paragraph.querySelectorAll("s").forEach((s) => {
    const text = normalizedText(s);
    if (isTranslation(s)) {
      sentences
        .at(-1)
        ?.translations.push({ text, lang: s.getAttribute("xml:lang") });
    } else if (!s.matches(DO_NOT_ALIGN)) {
      sentences.push({ text, translations: [] });
    }
  });
  if (sentences.length === 0) {
    return emptyParagraph();
  }
  return schema.nodes["paragraph"].create(
    null,
    sentences.map(({ text, translations }) =>
      schema.nodes["sentence"].create(
        { translations },
        text ? schema.text(text) : undefined,
      ),
    ),
  );
}

// Inverse of serializePageParagraphs' collapsing: gives a page the blank lines
// it would have if it had been typed, so that paragraph breaks are visible and
// spacer paragraphs survive being saved again.
function withBlankLines(paragraphs: PMNode[]): PMNode[] {
  return paragraphs.flatMap((paragraph, i) => {
    if (isEmptyParagraph(paragraph)) {
      return [paragraph, paragraph];
    }
    const followsText = i > 0 && !isEmptyParagraph(paragraphs[i - 1]);
    return followsText ? [emptyParagraph(), paragraph] : [paragraph];
  });
}

/**
 * Inverse of docToReadAlongXml. Taking the text of each `<s>` discards the
 * `<w>`/`ARPABET`/`id` markup of an aligned file, which the backend
 * regenerates. Throws if the file isn't a ReadAlong with text in it.
 */
export function parseReadAlongXml(xml: string): ParsedReadAlong {
  const xmlDoc = new DOMParser().parseFromString(xml, "application/xml");
  if (xmlDoc.querySelector("parsererror")) {
    throw new Error("Could not parse read-along XML.");
  }

  // Pages are optional in the format; without them, it's all one page.
  const pageDivs = Array.from(xmlDoc.querySelectorAll('div[type="page"]'));
  const pages = pageDivs.length > 0 ? pageDivs : [xmlDoc.documentElement];
  const blocks: PMNode[] = [];
  pages
    .map((page) =>
      Array.from(page.querySelectorAll("p")).filter(
        (p) => !p.closest(DO_NOT_ALIGN),
      ),
    )
    .filter((paragraphs) => paragraphs.length > 0)
    .forEach((paragraphs, i) => {
      if (i > 0) {
        blocks.push(schema.nodes["pagebreak"].create());
      }
      blocks.push(...withBlankLines(paragraphs.map(parseParagraph)));
    });

  const doc = schema.nodes["doc"].create(null, blocks);
  if (!doc.textContent.trim()) {
    throw new Error("No text found in read-along XML.");
  }
  return {
    doc,
    lang: xmlDoc.querySelector("text")?.getAttribute("xml:lang") || null,
    hasUnsupportedContent:
      xmlDoc.querySelector("graphic, anchor, silence") !== null ||
      Array.from(xmlDoc.querySelectorAll(DO_NOT_ALIGN)).some(
        (element) => !isTranslation(element),
      ),
  };
}

/**
 * plainText -> tipTapDoc: the pre-TipTap convention (one blank line = a
 * paragraph break, two or more = a page break) is restored here — it's what
 * users pasting or uploading a `.txt` file authored under that convention
 * still expect, even though live typing has its own Enter-driven mechanism
 * and never infers a page from blank-line count (there's no page-break key
 * combo to type).
 *
 * Non-blank lines accumulate into the current paragraph as sentences. A run
 * of exactly one blank line closes the current paragraph and becomes its
 * own empty paragraph (a paragraph break). A run of two or more blank lines
 * becomes one `pagebreak` node — the two blanks that signal the page are
 * consumed by it; any further blanks in that run become ordinary empty
 * paragraphs after the break, so a bigger gap still produces a bigger
 * visual gap once docToReadAlongXml's spacer collapsing runs.
 */
export function plainTextToDoc(text: string): PMNode {
  const lines = text.split(LINE_BREAK);
  const blocks: PMNode[] = [];
  let current: string[] = [];
  let blankRun = 0;

  const flushCurrent = () => {
    if (current.length === 0) {
      return;
    }
    blocks.push(
      schema.nodes["paragraph"].create(
        null,
        current.map((line) =>
          schema.nodes["sentence"].create(null, schema.text(line)),
        ),
      ),
    );
    current = [];
  };

  const flushBlankRun = () => {
    if (blankRun === 1) {
      blocks.push(emptyParagraph());
    } else if (blankRun >= 2) {
      blocks.push(schema.nodes["pagebreak"].create());
      for (let i = 0; i < blankRun - 2; i++) {
        blocks.push(emptyParagraph());
      }
    }
    blankRun = 0;
  };

  for (const line of lines) {
    if (line.trim() === "") {
      flushCurrent();
      blankRun += 1;
    } else {
      flushBlankRun();
      current.push(line);
    }
  }
  flushCurrent();
  flushBlankRun();

  return blocks.length > 0
    ? schema.nodes["doc"].create(null, blocks)
    : emptyDoc();
}

/**
 * Not one of the three main serializers — bridges `uploadService.$currentText`
 * (a plain-text `Blob`) now that the doc is the source of truth, and also
 * doubles as the editor's `clipboardTextSerializer` (given a copied
 * selection's `Slice.content` instead of a whole doc — same shape, both
 * expose `forEach` over their top-level page/paragraph/pagebreak children).
 * Each paragraph's sentences join with "\n"; an explicit `pagebreak` exports
 * as two blank lines and an empty paragraph as one, and adjacent paragraphs
 * (as in an uploaded `.readalong`) get one between them — the inverse of
 * plainTextToDoc's page/paragraph-break convention, so copying out and
 * pasting back in round-trips. One-way export, not a round-trip contract in
 * itself.
 */
export function docToPlainText(content: PMNode | Fragment): string {
  const paragraphTexts: string[] = [];
  let afterText = false;
  content.forEach((node) => {
    if (node.type.name === "pagebreak") {
      paragraphTexts.push("", "");
      afterText = false;
    } else {
      const hasText = !isEmptyParagraph(node);
      if (hasText && afterText) {
        paragraphTexts.push("");
      }
      afterText = hasText;
      const sentenceLines: string[] = [];
      node.forEach((sentence) => sentenceLines.push(sentence.textContent));
      paragraphTexts.push(sentenceLines.join("\n"));
    }
  });
  return paragraphTexts.join("\n");
}
