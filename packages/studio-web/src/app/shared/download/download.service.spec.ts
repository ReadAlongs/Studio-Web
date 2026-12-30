import { ToastrModule } from "@openng/ngx-toastr";
import { TestBed } from "@angular/core/testing";

import { DownloadService } from "./download.service";
import { provideHttpClient } from "@angular/common/http";
import { provideHttpClientTesting } from "@angular/common/http/testing";

describe("DownloadService", () => {
  let service: DownloadService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ToastrModule.forRoot()],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(DownloadService);
  });

  it("should be created", () => {
    expect(service).toBeTruthy();
  });
});

describe("ReadAlong translation export", () => {
  const update = (doc: Document, translations: Record<string, string>) =>
    DownloadService.prototype.updateTranslations(doc, {
      getTranslations: async () => translations,
    } as Parameters<DownloadService["updateTranslations"]>[1]);

  it("keeps unique IDs and updates the same translation after reloading", async () => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      '<p><s id="s0">Hello</s><s id="s0tr0">World</s></p>',
      "application/xml",
    );
    await update(doc, { s0: "Bonjour" });
    expect(doc.querySelector("[sentence-id]")?.id).toBe("s0tr1");
    const saved = parser.parseFromString(
      new XMLSerializer().serializeToString(doc),
      "application/xml",
    );
    await update(saved, { s0: "Salut" });
    expect(saved.querySelectorAll("[sentence-id]").length).toBe(1);
    expect(saved.getElementById("s0tr1")?.textContent).toBe("Salut");
    expect(saved.getElementById("s0")?.textContent).toBe("Hello");
    await update(saved, {});
    expect(saved.querySelectorAll("s").length).toBe(2);
  });

  it("prefers a legacy source ID over an unrelated adjacent sentence", async () => {
    const doc = new DOMParser().parseFromString(
      '<p><s id="a">A</s><s id="b">B</s><s id="a" class="translation">Old</s></p>',
      "application/xml",
    );
    await update(doc, { a: "AAA", b: "BBB" });
    expect(doc.getElementById("atr0")?.textContent).toBe("AAA");
    expect(doc.getElementById("btr0")?.textContent).toBe("BBB");
  });

  it("repairs legacy translations and removes deleted ones", async () => {
    const doc = new DOMParser().parseFromString(
      '<p><s id="a">A</s><s class="translation" id="a">Old</s>' +
        '<s id="b">B</s><s class="sentence__translation editable__translation" id="b" sentence-id="b">Old</s></p>',
      "application/xml",
    );
    await update(doc, { a: "New", b: "Also new" });
    expect(doc.getElementById("atr0")?.getAttribute("sentence-id")).toBe("a");
    expect(doc.getElementById("btr0")?.textContent).toBe("Also new");
    await update(doc, { b: "Updated" });
    expect(doc.querySelectorAll("s").length).toBe(3);
    expect(doc.getElementById("btr0")?.textContent).toBe("Updated");
  });
});
