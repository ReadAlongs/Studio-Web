// -*- typescript-indent-level: 2 -*-
import { Toast, ToastrService } from "@openng/ngx-toastr";
import {
  Observable,
  catchError,
  finalize,
  forkJoin,
  retry,
  of,
  startWith,
  switchMap,
  map,
  throwError,
  take,
  filter,
} from "rxjs";

import {
  Component,
  DestroyRef,
  ElementRef,
  EventEmitter,
  inject,
  OnInit,
  Output,
  signal,
  ViewChild,
} from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { MatDialog } from "@angular/material/dialog";
import { ProgressBarMode } from "@angular/material/progress-bar";
import { HttpErrorResponse } from "@angular/common/http";

import { environment } from "../../environments/environment";
import { ConfirmDialogComponent } from "../shared/confirm-dialog/confirm-dialog.component";
import { FileService } from "../file.service";
import { MicrophoneService } from "../microphone.service";
import {
  AssembleError,
  RasService,
  ReadAlong,
  ReadAlongRequest,
  SupportedLanguage,
} from "../ras.service";
import { UploadService } from "../upload.service";
import { BeamDefaults, SoundswallowerService } from "../soundswallower.service";
import { StudioService, langMode } from "../studio/studio.service";
import { validateFileType } from "../utils/utils";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { IAudioBuffer } from "standardized-audio-context";
import { TiptapTextEditorComponent } from "../tiptap-text-editor/tiptap-text-editor.component";
import {
  docToPlainText,
  docToReadAlongXml,
  plainTextToDoc,
  parseReadAlongXml,
} from "../tiptap-text-editor/schema/serializers";

@Component({
  selector: "app-upload",
  templateUrl: "./upload.component.html",
  styleUrls: ["./upload.component.sass"],
  standalone: false,
})
export class UploadComponent implements OnInit {
  protected isLoaded = signal(false);
  protected langs: Array<SupportedLanguage> = [];
  protected loading = signal(false);
  protected starting_to_record = signal(false);
  protected recording = signal(false);
  protected has_audio = signal(false);
  protected has_text = signal(false);
  protected playing = signal(false);
  private player: any = null;
  protected contactLink = environment.packageJson.contact;
  protected progressMode: ProgressBarMode = "indeterminate";
  protected progressValue = 0;
  // Max plain text file size: 40KB is OK but takes around 15-20s on Heroku
  private maxTxtSizeKB = 40;
  // Max .readalong XML text size: text * 5 is a rough heuristic; the XML is much bloated from the text.
  // Later bumped to 400 to accommodate a real life use case.
  private maxRasSizeKB = 400;
  private currentToast: number;
  @ViewChild("textFileUpload")
  private textFileUpload: ElementRef<HTMLFormElement>;
  @ViewChild("audioFileUpload")
  private audioFileUpload: ElementRef<HTMLFormElement>;
  @ViewChild(TiptapTextEditorComponent)
  private textEditor?: TiptapTextEditorComponent;
  @Output() public stepChange = new EventEmitter<any[]>();

  // value passed to input[type=file] accept's attribute which expects
  // a comma separated list of file extensions or mime types.
  protected textUploadAccepts = ".txt,.xml,.readalong";
  protected audioUploadAccepts = ".mp3,.wav,.webm,.m4a";

  private destroyRef$ = inject(DestroyRef);
  private route: ActivatedRoute;
  private router = inject(Router);
  private toastr = inject(ToastrService);
  private rasService = inject(RasService);
  private fileService = inject(FileService);
  private ssjsService = inject(SoundswallowerService);
  private microphoneService = inject(MicrophoneService);
  private uploadService = inject(UploadService);
  private dialog = inject(MatDialog);
  public studioService = inject(StudioService);

  constructor() {
    this.studioService.audioControl$.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef$))
      .subscribe((audio) => this.uploadService.$currentAudio.next(audio));
    this.studioService.textControl$.valueChanges
      .pipe(
        startWith(this.studioService.textControl$.value),
        takeUntilDestroyed(this.destroyRef$),
      )
      .subscribe((doc) => this.has_text.set(Boolean(doc?.textContent.trim())));
    // uploadService.$currentText stays a plain-text Blob (consumed by
    // DownloadService's zip export), so convert the doc at this boundary.
    this.studioService.textControl$.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef$))
      .subscribe((doc) =>
        this.uploadService.$currentText.next(
          doc ? new Blob([docToPlainText(doc)], { type: "text/plain" }) : null,
        ),
      );
    this.ssjsService.modelLoaded
      .pipe(takeUntilDestroyed(this.destroyRef$))
      .subscribe((loaded) => {
        this.isLoaded.set(loaded);
      });

    // Keep the (hidden) file input's own value from going stale as the doc
    // changes, so re-selecting the same file again still fires a change
    // event (browsers don't re-fire it if the input's value already
    // reflects that file path).
    this.studioService.textControl$.valueChanges
      .pipe(
        takeUntilDestroyed(),
        filter(() => Boolean(this.textFileUpload)),
      )
      .subscribe(() => {
        this.textFileUpload.nativeElement.value = "";
      });

    // If the audioControl$ changes to a Blob or null, reset the
    // input[type=file] value.
    this.studioService.audioControl$.valueChanges
      .pipe(
        takeUntilDestroyed(),
        filter(() => Boolean(this.audioFileUpload)),
        filter((val) => !(val instanceof File)),
      )
      .subscribe(() => {
        this.audioFileUpload.nativeElement.value = "";
      });

    // As the doc changes (typing, pasting, or a completed upload), warn
    // (without blocking) once its text grows past the size limit; the real
    // gate is validateTextControl() on submit.
    this.studioService.textControl$.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef$))
      .subscribe(() => this.checkIsTextSizeBelowLimit());
  }

  async ngOnInit() {
    this.rasService
      .getLangs$()
      .pipe(takeUntilDestroyed(this.destroyRef$))
      .subscribe({
        next: (langs: Array<SupportedLanguage>) => {
          this.langs = langs
            .filter((lang) => lang.code != "und")
            .sort((a, b) => a.names["_"].localeCompare(b.names["_"]));
        },
        error: (err) => {
          this.router.navigate(["error"], {
            relativeTo: this.route,
            queryParams: { msg: err.message },
            skipLocationChange: true,
          });
          console.log(err);
        },
      });
  }

  reportRasError(err: HttpErrorResponse) {
    if (err.status == 422) {
      const {
        detail,
        g2p_error_words: errorWords,
        partial_ras: partialRas,
      }: AssembleError = err.error;
      if (errorWords?.length && partialRas) {
        if (this.textEditor?.showG2pErrors(errorWords, partialRas)) {
          this.toastr.error(
            $localize`We don't know how to pronounce the highlighted words: ${errorWords.join(", ")}:words:.
Please make sure all words are spelled out completely, e.g. write "42" as "forty two", and check the language settings.`,
            $localize`Pronunciation mapping issues.`,
            { timeOut: 180000, closeButton: true, tapToDismiss: false },
          );
          return;
        }
        this.toastr.error(
          $localize`Your text may contain unpronounceable characters or numbers.
Please check it to make sure all words are spelled out completely, e.g. write "42" as "forty two".`,
          $localize`Pronunciation mapping issues.`,
          { timeOut: 30000 },
        );
      }
      this.toastr.error(detail, $localize`Text processing failed.`, {
        timeOut: 180000,
        closeButton: true,
        tapToDismiss: false,
      });
    } else {
      this.toastr.error(
        err.message,
        $localize`Hmm, we can't connect to the ReadAlongs API. Please try again later.`,
        { timeOut: 60000 },
      );
    }
  }

  reportUnpronounceableError(err: Error) {
    this.toastr.error(
      $localize`Unable to align even with loose alignment parameters. Please check your text and audio for quality and make sure they are a good match.`,
      $localize`Alignment failed.`,
      { timeOut: 30000 },
    );
  }

  reportDifficultAlignment(err: Error, mode: BeamDefaults) {
    if (mode === BeamDefaults.strict) {
      this.toastr.warning(
        $localize`Hmm, this is harder than usual, please wait while we try again.`,
        $localize`Alignment failed.`,
        { timeOut: 10000 },
      );
    } else {
      this.toastr.warning(
        $localize`This is really difficult. We'll try one last time, but it might take a long time and produce poor results. Please make sure your text matches your audio and that there is as little background noise as possible.`,
        $localize`Alignment failed.`,
        { timeOut: 20000 },
      );
    }
  }

  reportAudioError(err: Error) {
    this.toastr.error(err.message, $localize`Audio processing failed.`, {
      timeOut: 15000,
    });
  }

  downloadRecording() {
    if (this.studioService.audioControl$.value !== null) {
      let blob = new Blob([this.studioService.audioControl$.value], {
        type: this.studioService.audioControl$.value.type,
      });
      let ext;
      switch (blob.type) {
        case "audio/mpeg":
          ext = ".mp3";
          break;
        case "audio/wav":
          ext = ".wav";
          break;
        case "audio/webm":
          ext = ".webm";
          break;
        case "audio/m4a":
          ext = ".m4a";
          break;
        default:
          ext = ".wav";
      }
      var url = window.URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "ras-audio-" + Date.now() + ext;
      a.click();
      a.remove();
    } else {
      this.toastr.error($localize`No audio to download.`, $localize`Sorry!`);
    }
  }

  downloadText() {
    const doc = this.studioService.textControl$.value;
    if (doc && doc.textContent.trim()) {
      let textBlob = new Blob(
        [
          docToReadAlongXml(
            doc,
            this.studioService.langControl$.value ?? undefined,
          ),
        ],
        {
          type: "application/readalong+xml",
        },
      );
      var url = window.URL.createObjectURL(textBlob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "ras-text-" + Date.now() + ".readalong";
      a.click();
      a.remove();
    } else {
      this.toastr.error($localize`No text to download.`, $localize`Sorry!`);
    }
  }

  async startRecording() {
    if (this.recording())
      // Not sure why the button stays clickable, but oh well
      return;
    try {
      this.starting_to_record.set(true);
      console.log("About to startRecording()");
      await this.microphoneService.startRecording();
      console.log("After startRecording()");
      this.recording.set(true);
      console.log(this.recording());
    } catch (err: any) {
      let message;
      if (err.name === "NotAllowedError") {
        message = $localize`Microphone access was denied. Please grant microphone access to use this feature.`;
      } else {
        message = err.toString();
      }
      this.toastr.error(message, $localize`Could not start recording!`, {
        timeOut: 15000,
      });
    } finally {
      this.starting_to_record.set(false);
    }
  }

  pauseRecording() {
    this.microphoneService.pause();
    this.recording.set(false);
  }

  resumeRecording() {
    this.microphoneService.resume();
    this.recording.set(true);
  }

  playRecording() {
    if (!this.playing() && this.studioService.audioControl$.value !== null) {
      let player = new window.Audio();
      this.player = player;
      player.src = URL.createObjectURL(this.studioService.audioControl$.value);
      player.onended = () => this.stopPlayback();
      player.onerror = () => this.stopPlayback();
      player.load();
      this.playing.set(true);
      player.play();
    }
  }

  stopPlayback() {
    this.playing.set(false);
    this.player?.pause();
    this.player = null;
  }

  deleteRecording() {
    this.audioFileUpload.nativeElement.value = "";
    this.studioService.audioControl$.setValue(null);
    this.has_audio.set(false);
  }

  async stopRecording() {
    this.recording.set(false);
    try {
      let output = await this.microphoneService.stopRecording();
      // possibly check for zero-length output and throw here
      this.toastr.success(
        $localize`Audio was successfully recorded. Please listen to your recording to make sure it's OK, and save it for reuse if so.`,
        $localize`Yay!`,
        { timeOut: 10000 },
      );
      console.log(output);
      this.studioService.audioControl$.setValue(output);
      this.has_audio.set(true);
      console.log(this.studioService.audioControl$.value);
      // do any post output steps
    } catch (err: any) {
      if (err === "Recorder didn't hear anything") {
        this.toastr.error(
          $localize`We couldn't record anything, is your microphone blocked or disconnected? If the problem persists please try with a headset or other microphone.`,
          $localize`Audio not recorded!`,
        );
      } else {
        this.toastr.error(
          $localize`Please try again, or select a pre-recorded file.`,
          $localize`Audio not recorded!`,
        );
      }

      console.log(err);
    }
  }

  toggleAudioInput(event: any) {
    this.studioService.inputMethod.audio = event.value;
  }

  toggleLangMode(event: any) {
    if (event.value === "generic") {
      this.studioService.langControl$.setValue("und");
    } else {
      this.studioService.langControl$.setValue("");
    }
    this.studioService.langMode$.next(event.value);
  }

  checkIsTextSizeBelowLimit(): boolean {
    const doc = this.studioService.textControl$.value;
    if (doc) {
      const inputLength = doc.textContent.length;
      if (this.currentToast) {
        this.toastr.clear(this.currentToast);
      }
      if (inputLength > this.maxTxtSizeKB * 1024) {
        this.currentToast = this.toastr.error(
          $localize`Text too large. ` +
            $localize`Max size: ` +
            this.maxTxtSizeKB +
            $localize` KB.` +
            $localize` Current size: ` +
            Math.ceil(inputLength / 1024) +
            $localize` KB.`,
          $localize`Sorry!`,
          { timeOut: 15000 },
        ).toastId;
        return false;
      }
    }
    return true;
  }

  private validateLangControl(): boolean {
    if (this.studioService.langControl$.value) {
      return true;
    }

    this.toastr.error(
      $localize`Please select a language or choose the default option`,
      $localize`No language selected`,
      { timeOut: 15000 },
    );
    return false;
  }

  private validateTextControl(): boolean {
    const doc = this.studioService.textControl$.value;
    if (doc && doc.textContent.trim()) {
      return this.checkIsTextSizeBelowLimit();
    }

    this.toastr.error(
      $localize`Please write or upload some text to align.`,
      $localize`No text`,
      { timeOut: 15000 },
    );
    return false;
  }

  private validateAudioControl(): boolean {
    if (this.studioService.audioControl$.value) {
      return true;
    }

    this.toastr.error(
      $localize`Please (re-)record some audio or select an audio file.`,
      $localize`No audio`,
      { timeOut: 15000 },
    );
    return false;
  }

  private validateAlignmentModel(): boolean {
    if (this.ssjsService.modelLoaded) {
      return true;
    }

    this.toastr.error(
      $localize`Sorry, the alignment model isn't loaded yet. Please wait a while and try again if you're on a slow connection. If the problem persists, please contact us.`,
      $localize`No model loaded`,
      { timeOut: 15000 },
    );
    return false;
  }

  private validateUploadFormGroup(): boolean {
    if (this.studioService.uploadFormGroup.valid) {
      return true;
    }
    this.toastr.error(
      $localize`Please select or write text, select or record audio data, and select the language.`,
      $localize`Form not complete`,
      { timeOut: 15000 },
    );
    return false;
  }

  nextStep() {
    const isValid =
      this.validateLangControl() &&
      this.validateTextControl() &&
      this.validateAlignmentModel() &&
      this.validateAudioControl() &&
      this.validateUploadFormGroup();
    if (!isValid) {
      return;
    }

    this.textEditor?.clearG2pErrors();

    // Show progress bar
    this.loading.set(true);
    this.progressMode = "determinate";
    this.progressValue = 0;

    // The tiptap doc is the source of truth; it's always sent as
    // read-along-1.2 XML, regardless of whether it came from typing or a
    // file upload. For XML input the backend takes the language from the
    // XML itself; text_languages is required but only used for plain text.
    const body: ReadAlongRequest = {
      text_languages: [this.studioService.langControl$.value as string, "und"],
      type: "application/readalong+xml",
      input: docToReadAlongXml(
        this.studioService.textControl$.value!,
        this.studioService.langControl$.value ?? undefined,
      ),
    };
    forkJoin({
      audio: this.fileService.loadAudioBufferFromFile$(
        this.studioService.audioControl$.value as File,
        8000,
      ),
      ras: this.rasService.assembleReadalong$(body),
    })
      .pipe(
        switchMap(({ audio, ras }: { audio: IAudioBuffer; ras: ReadAlong }) => {
          if (ras.log) {
            console.log("RAS Web API assemble/ log:\n" + ras.log);
          }
          return this.ssjsService.align$(audio, ras as ReadAlong);
        }),
        catchError((err: Error) => {
          // Catch all errors. If error message is "No alignment found" then gradually loosen the beam defaults.
          // and then throw an error so that retry will get triggered. If it's any other type of error, just return
          // an observable of it so that it bypasses retry.
          if (err.message === "No alignment found") {
            if (this.ssjsService.mode === BeamDefaults.strict) {
              this.reportDifficultAlignment(err, this.ssjsService.mode);
              this.ssjsService.mode = BeamDefaults.moderate;
            } else if (this.ssjsService.mode === BeamDefaults.moderate) {
              this.reportDifficultAlignment(err, this.ssjsService.mode);
              this.ssjsService.mode = BeamDefaults.loose;
            }
            return throwError(() => err);
          } else {
            return of(err);
          }
        }),
        retry(2),
        // Here, we want to intercept the observable from the catchError operator above and throw a new error of it
        map((possibleError) => {
          if (
            possibleError instanceof Error ||
            possibleError instanceof HttpErrorResponse
          ) {
            throw possibleError;
          } else {
            return possibleError;
          }
        }),
        takeUntilDestroyed(this.destroyRef$),
        finalize(() => (this.ssjsService.mode = BeamDefaults.strict)),
      )
      .subscribe({
        next: (progress) => {
          if (progress.hypseg !== undefined) {
            this.loading.set(false);
            this.toastr.toasts.forEach((toast) => {
              // clean all outstanding success and error toasts on alignment success,
              // they are no longer relevant, but keep the warnings, they are typically
              // about having to relax alignment parameters.
              let type = (toast.toastRef.componentInstance as Toast)
                .toastPackage.toastType;
              if (type === "toast-error" || type === "toast-success") {
                this.toastr.clear(toast.toastId);
              }
            });
            this.stepChange.emit([
              "aligned",
              this.studioService.audioControl$.value,
              progress.xml,
              progress.hypseg,
            ]);
            if (this.ssjsService.mode !== BeamDefaults.strict) {
              this.toastr.success(
                $localize`Alignment succeeded, but with relaxed parameters. Please check the results for alignment errors, and please check your text and audio for quality and to make sure they are a good match.`,
                $localize`Relaxed alignment succeeded.`,
                { timeOut: 20000 },
              );
            }
          } else {
            this.progressValue = Math.round(
              (progress.pos / progress.length) * 100,
            );
          }
        },
        error: (err: Error) => {
          this.loading.set(false);
          if (err instanceof HttpErrorResponse) {
            this.reportRasError(err);
          } else if (err.message.includes("align")) {
            this.reportUnpronounceableError(err);
          } else {
            this.reportAudioError(err);
          }
        },
      });
  }

  onAudioFileSelected(event: Event) {
    const el = event.target as HTMLInputElement;
    if (!el.files || el.files.length !== 1) {
      this.studioService.audioControl$.setValue(null);
      this.has_audio.set(false);
      return;
    }

    const file: File = el.files[0];
    if (!validateFileType(file, this.audioUploadAccepts)) {
      this.toastr.error(
        $localize`The file "${file.name}:fileName:" is not a compatible audio file.`,
        $localize`Sorry!`,
        { timeOut: 15000 },
      );
      el.value = "";
      return;
    }

    if (file.type == "video/webm") {
      // No, it is audio, because we say so.
      const audioFile = new File([file], file.name, { type: "audio/webm" });
      this.studioService.audioControl$.setValue(audioFile);
    } else {
      this.studioService.audioControl$.setValue(file);
    }
    this.has_audio.set(true);

    this.toastr.success(
      $localize`File ` +
        file.name +
        $localize` processed, but not uploaded. Your audio will stay on your computer.`,
      $localize`Great!`,
      { timeOut: 10000 },
    );
  }

  onTextFileSelected(event: Event) {
    const el = event.target as HTMLInputElement;
    if (!el.files || el.files.length !== 1) {
      // The file picker was cancelled: leave the text alone.
      return;
    }

    const file: File = el.files[0];
    if (!validateFileType(file, this.textUploadAccepts)) {
      this.toastr.error(
        $localize`The file "${file.name}:fileName:" is not a compatible text file.`,
        $localize`Sorry!`,
        { timeOut: 15000 },
      );
      el.value = "";
      return;
    }

    const isReadAlongXml = validateFileType(file, ".readalong,.xml");
    const maxSizeKB = isReadAlongXml ? this.maxRasSizeKB : this.maxTxtSizeKB;
    const fileTooBigMessage = isReadAlongXml
      ? $localize`.readalong file too large. `
      : $localize`Text file too large. `;
    if (file.size > maxSizeKB * 1024) {
      this.toastr.error(
        fileTooBigMessage + $localize`Max size: ` + maxSizeKB + $localize` KB.`,
        $localize`Sorry!`,
        { timeOut: 15000 },
      );
      this.textFileUpload.nativeElement.value = "";
      return;
    }

    const hasExistingText = Boolean(
      this.studioService.textControl$.value?.textContent?.trim(),
    );
    if (!hasExistingText) {
      this.loadTextFile(file, isReadAlongXml);
      return;
    }

    // Uploading always replaces the whole doc (it's the source of truth,
    // same as typed text), so check that's what the user wants.
    this.dialog
      .open(ConfirmDialogComponent, {
        data: {
          title: $localize`Replace your text?`,
          message: $localize`Uploading "${file.name}:fileName:" will replace the text currently in the editor.`,
          confirmLabel: $localize`Upload and replace`,
          cancelLabel: $localize`Cancel`,
        },
      })
      .afterClosed()
      .pipe(take(1), takeUntilDestroyed(this.destroyRef$))
      .subscribe((confirmed) => {
        if (confirmed) {
          this.loadTextFile(file, isReadAlongXml);
        } else {
          this.textFileUpload.nativeElement.value = "";
        }
      });
  }

  // Parses the file into a doc (readAlongXml -> tipTapDoc or plainText ->
  // tipTapDoc), since the doc is the source of truth from here on, not the
  // raw file.
  private loadTextFile(file: File, isReadAlongXml: boolean) {
    this.fileService
      .readFile$(file)
      .pipe(
        take(1),
        map((text) =>
          isReadAlongXml
            ? parseReadAlongXml(text)
            : {
                doc: plainTextToDoc(text),
                lang: null,
                hasUnsupportedContent: false,
              },
        ),
        takeUntilDestroyed(this.destroyRef$),
      )
      .subscribe({
        next: ({ doc, lang, hasUnsupportedContent }) => {
          this.studioService.textControl$.setValue(doc);
          if (lang) {
            this.selectLanguage(lang);
          }
          if (hasUnsupportedContent) {
            this.toastr.warning(
              $localize`Images, silences and text marked as not to be aligned can't be edited here, so they were left out.`,
              $localize`Some content was not loaded.`,
              { timeOut: 30000 },
            );
          }
          this.toastr.success(
            $localize`File ` +
              file.name +
              $localize` processed. It will be uploaded through an encrypted connection when you go to the next step.`,
            $localize`Great!`,
            { timeOut: 10000 },
          );
        },
        error: (err: Error) => {
          console.error(err);
          this.textFileUpload.nativeElement.value = "";
          this.toastr.error(
            $localize`No text could be read from the file "${file.name}:fileName:".`,
            $localize`Sorry!`,
            { timeOut: 15000 },
          );
        },
      });
  }

  // Used when a file says which language it's in.
  private selectLanguage(code: string) {
    if (code === "und") {
      this.studioService.langMode$.next(langMode.generic);
    } else if (this.langs.some((lang) => lang.code === code)) {
      this.studioService.langMode$.next(langMode.specific);
    } else {
      this.toastr.warning(
        $localize`This file's language (${code}:languageCode:) is not available. Please check the language settings.`,
        $localize`Unknown language.`,
        { timeOut: 30000 },
      );
      return;
    }
    this.studioService.langControl$.setValue(code);
  }
}
