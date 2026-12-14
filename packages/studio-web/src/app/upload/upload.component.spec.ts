import { ToastrModule } from "@openng/ngx-toastr";

import { provideHttpClient } from "@angular/common/http";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { FormsModule, ReactiveFormsModule } from "@angular/forms";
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
      providers: [provideHttpClient(), provideHttpClientTesting()],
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
    const errorSpy = spyOn((component as any).toastr, "error");
    const doc = plainTextToDoc("Existing text.");
    component.studioService.textControl$.setValue(doc);
    await upload("broken.readalong", "<read-along><text>");
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(component.studioService.textControl$.value).toBe(doc);
  });
});
