import { of } from "rxjs";
import { ToastrModule, ToastrService } from "@openng/ngx-toastr";

import { HttpErrorResponse, provideHttpClient } from "@angular/common/http";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { FormsModule, ReactiveFormsModule } from "@angular/forms";
import { MatDialog } from "@angular/material/dialog";
import { BrowserAnimationsModule } from "@angular/platform-browser/animations";

import { MaterialModule } from "../material.module";
import { UploadComponent } from "./upload.component";
import { provideHttpClientTesting } from "@angular/common/http/testing";
import { TiptapTextEditorComponent } from "../tiptap-text-editor/tiptap-text-editor.component";
import { plainTextToDoc } from "../tiptap-text-editor/schema/serializers";
import { langMode } from "../studio/studio.service";

describe("UploadComponent", () => {
  let component: UploadComponent;
  let fixture: ComponentFixture<UploadComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        ReactiveFormsModule,
        BrowserAnimationsModule,
        FormsModule,
        ToastrModule.forRoot(),
        MaterialModule,
      ],
      declarations: [UploadComponent, TiptapTextEditorComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        // Real toasts render an actual overlay component asynchronously,
        // which can outlive a test that's already moved on to the next
        // spec's TestBed reset — a spy keeps these tests hermetic.
        {
          provide: ToastrService,
          useValue: jasmine.createSpyObj("ToastrService", [
            "success",
            "error",
            "warning",
            "clear",
          ]),
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(UploadComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it("should create", () => {
    expect(component).toBeTruthy();
  });

  const upload = async (name: string, content: string) => {
    component.onTextFileSelected({
      target: { files: [new File([content], name)] },
    } as unknown as Event);
    await new Promise((resolve) => setTimeout(resolve, 100));
  };

  it("uses the language an uploaded .readalong says it's in", async () => {
    (component as any).langs = [{ code: "dan", names: { _: "Danish" } }];
    await upload(
      "hej.readalong",
      '<read-along><text xml:lang="dan"><body><p><s>Hej</s></p></body></text></read-along>',
    );
    const { textControl$, langControl$, langMode$ } = component.studioService;
    expect(textControl$.value?.textContent).toBe("Hej");
    expect(langControl$.value).toBe("dan");
    expect(langMode$.value).toBe(langMode.specific);
  });

  it("keeps the current text when an uploaded file can't be read", async () => {
    const { error } = (component as any).toastr;
    stubConfirmation(true);
    const doc = plainTextToDoc("Existing text.");
    component.studioService.textControl$.setValue(doc);
    await upload("broken.readalong", "<read-along><text>");
    expect(error).toHaveBeenCalledTimes(1);
    expect(component.studioService.textControl$.value).toBe(doc);
  });

  const stubConfirmation = (confirmed: boolean) =>
    spyOn((component as any).dialog as MatDialog, "open").and.returnValue({
      afterClosed: () => of(confirmed),
    } as any);

  it("loads an uploaded text file directly when the editor is empty", async () => {
    const dialogSpy = stubConfirmation(false);
    await upload("hello.txt", "Hello from a file.");
    expect(dialogSpy).not.toHaveBeenCalled();
    expect(component.studioService.textControl$.value?.textContent).toBe(
      "Hello from a file.",
    );
  });

  [true, false].forEach((confirmed) => {
    it(`${confirmed ? "replaces" : "keeps"} existing text when the upload is ${confirmed ? "confirmed" : "cancelled"}`, async () => {
      const dialogSpy = stubConfirmation(confirmed);
      component.studioService.textControl$.setValue(
        plainTextToDoc("Existing text."),
      );
      await upload("uploaded.txt", "Uploaded text.");
      expect(dialogSpy).toHaveBeenCalledTimes(1);
      expect(component.studioService.textControl$.value?.textContent).toBe(
        confirmed ? "Uploaded text." : "Existing text.",
      );
    });
  });

  it("highlights the words g2p failed on instead of showing the raw error", () => {
    component.studioService.textControl$.setValue(plainTextToDoc("I am 42"));
    component.reportRasError(
      new HttpErrorResponse({
        status: 422,
        error: {
          detail: "g2p could not be performed",
          g2p_error_words: ["42"],
          partial_ras:
            '<read-along><s><w ARPABET="AY">I</w> <w ARPABET="AE M">am</w> <w ARPABET="">42</w></s></read-along>',
        },
      }),
    );
    expect(fixture.nativeElement.querySelector(".g2p-error").textContent).toBe(
      "42",
    );
    const { error } = (component as any).toastr;
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.calls.mostRecent().args[0]).toContain("highlighted words: 42");
  });
});
