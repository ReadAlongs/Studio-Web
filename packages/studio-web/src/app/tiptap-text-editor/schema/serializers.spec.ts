import { schema } from "./nodes";
import {
  docToPlainText,
  docToReadAlongXml,
  parseReadAlongXml,
  plainTextToDoc,
} from "./serializers";

describe("tipTapDoc <-> readAlongXml", () => {
  it("round-trips a multi-page, multi-sentence document", () => {
    const doc = schema.nodes["doc"].create(null, [
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Hello & world.")),
        schema.nodes["sentence"].create(null, schema.text("Second sentence.")),
      ]),
      schema.nodes["pagebreak"].create(),
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Page two.")),
      ]),
    ]);

    const { doc: roundTripped, lang } = parseReadAlongXml(
      docToReadAlongXml(doc, "dan"),
    );

    expect(roundTripped.toJSON()).toEqual(doc.toJSON());
    expect(lang).toBe("dan");
  });

  const page = (content: string) =>
    `<read-along version="1.2"><text><body><div type="page">${content}</div></body></text></read-along>`;

  it("keeps translations on their sentence instead of making them text to align", () => {
    const content =
      "<p><s>Hej</s>" +
      '<s do-not-align="true" class="sentence__translation" xml:lang="eng">Hello</s>' +
      "<s>verden</s></p>";

    const { doc, hasUnsupportedContent } = parseReadAlongXml(page(content));

    expect(doc.textContent).toBe("Hejverden");
    expect(hasUnsupportedContent).toBeFalse();
    expect(docToReadAlongXml(doc)).toContain(content);
  });

  it("keeps paragraph breaks and spacers when a file is loaded and saved", () => {
    const content =
      "<p><s>One</s></p><p><s>Two</s></p><p><s></s></p><p><s>Three</s></p>";
    const { doc } = parseReadAlongXml(page(content));
    expect(docToReadAlongXml(doc)).toContain(content);
    expect(docToPlainText(doc)).toContain("One\n\nTwo");
  });

  it("reports content it has to leave out", () => {
    const { hasUnsupportedContent } = parseReadAlongXml(
      page('<p><s>Hej</s></p><graphic url="image.png"/>'),
    );
    expect(hasUnsupportedContent).toBeTrue();
  });

  it("rejects files with no text to load", () => {
    expect(() => parseReadAlongXml("<read-along><text>")).toThrowError();
    expect(() => parseReadAlongXml(page(""))).toThrowError();
  });

  it("drops characters that XML can't contain", () => {
    const xml = docToReadAlongXml(plainTextToDoc("one\u0000 two\vthree"));
    expect(xml).toContain("<s>one two</s><s>three</s>");
  });
});

describe("docToReadAlongXml empty-paragraph collapsing", () => {
  it("collapses a run of R consecutive empty paragraphs to floor(R/2) spacers", () => {
    const emptyParagraph = () => schema.nodes["paragraph"].create(null, []);
    const textParagraph = (text: string) =>
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text(text)),
      ]);
    const spacer = () => "<p><s></s></p>";

    const doc = schema.nodes["doc"].create(null, [
      emptyParagraph(), // isolated run of 1 -> 0 spacers
      textParagraph("First."),
      emptyParagraph(),
      emptyParagraph(), // run of 2 -> 1 spacer
      textParagraph("Second."),
      emptyParagraph(),
      emptyParagraph(),
      emptyParagraph(),
      emptyParagraph(), // run of 4 -> 2 spacers
      textParagraph("Third."),
    ]);

    const xml = docToReadAlongXml(doc);

    expect(xml).toContain(
      `<body><div type="page"><p><s>First.</s></p>${spacer()}<p><s>Second.</s></p>${spacer()}${spacer()}<p><s>Third.</s></p></div></body>`,
    );
  });
});

describe("plainTextToDoc", () => {
  it("treats one blank line as a paragraph break and two or more as a page break", () => {
    const text = [
      "Hello world.",
      "Second sentence.",
      "",
      "Middle line.",
      "",
      "",
      "Page two.",
      "",
      "",
      "",
      "",
      "Last line.",
    ].join("\n");

    const doc = plainTextToDoc(text);
    // A blank line becomes a paragraph holding one empty sentence, not zero
    // — matching live typing, and what keeps it visible as a blank line
    // rather than a collapsed, invisible <div> (see plainTextToDoc's
    // emptyParagraph comment).
    const emptyParagraph = () =>
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(),
      ]);

    const expected = schema.nodes["doc"].create(null, [
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Hello world.")),
        schema.nodes["sentence"].create(null, schema.text("Second sentence.")),
      ]),
      emptyParagraph(), // one blank line -> paragraph break
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Middle line.")),
      ]),
      schema.nodes["pagebreak"].create(), // two blank lines -> page break
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Page two.")),
      ]),
      schema.nodes["pagebreak"].create(), // four blank lines -> page break ...
      emptyParagraph(), // ... plus 2 leftover blanks
      emptyParagraph(),
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text("Last line.")),
      ]),
    ]);

    expect(doc.toJSON()).toEqual(expected.toJSON());
  });
});

describe("docToPlainText", () => {
  it("separates adjacent paragraphs, so they survive a round trip", () => {
    const paragraph = (text: string) =>
      schema.nodes["paragraph"].create(null, [
        schema.nodes["sentence"].create(null, schema.text(text)),
      ]);
    const doc = schema.nodes["doc"].create(null, [
      paragraph("One."),
      paragraph("Two."),
    ]);
    expect(docToPlainText(doc)).toBe("One.\n\nTwo.");
  });
});
