// Side-by-side diff of two versions of a file, read-only, for the compare view. Same fonts, theme
// and quiet chrome as EditorHost; Monaco's own diff computation runs in the editor worker.
import { monaco } from "./monaco";
import { effectiveTheme, onThemeChange } from "../lib/theme";

export interface DiffHostOptions {
  container: HTMLElement;
  before: string;
  after: string;
  language: string;
  ariaLabel: string;
  /** Collapse unchanged stretches to a few lines of context. */
  changesOnly: boolean;
  /** Grow with the content instead of scrolling: the page around the editor scrolls. The
   *  container's height is the caller's to set, from `onHeight`. */
  fit?: boolean;
  /** One column. For a file with one side only, where two would leave half the width empty. */
  inline?: boolean;
}

let seq = 0;
const strip = (t: string) => (t.endsWith("\n") ? t.slice(0, -1) : t);

export class DiffHost {
  private editor: monaco.editor.IStandaloneDiffEditor;
  private original: monaco.editor.ITextModel;
  private modified: monaco.editor.ITextModel;
  private deco: { o: monaco.editor.IEditorDecorationsCollection; m: monaco.editor.IEditorDecorationsCollection };
  private offTheme: () => void;

  constructor(opts: DiffHostOptions) {
    const n = ++seq;
    this.original = monaco.editor.createModel(strip(opts.before), opts.language, monaco.Uri.from({ scheme: "isoline-diff", path: `/base/${n}` }));
    this.modified = monaco.editor.createModel(strip(opts.after), opts.language, monaco.Uri.from({ scheme: "isoline-diff", path: `/head/${n}` }));
    for (const m of [this.original, this.modified]) m.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } });
    this.editor = monaco.editor.createDiffEditor(opts.container, {
      readOnly: true,
      domReadOnly: true,
      originalEditable: false,
      ariaLabel: opts.ariaLabel,
      theme: effectiveTheme() === "dark" ? "isoline-dark" : "isoline-light",
      fontFamily: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 19,
      fontLigatures: false,
      // Nothing scrolls sideways when the page is as tall as the diff: its scrollbar is far below.
      diffWordWrap: opts.fit ? "on" : "off",
      renderSideBySide: !opts.inline,
      useInlineViewWhenSpaceIsLimited: true,
      renderSideBySideInlineBreakpoint: opts.fit ? 880 : 760,
      renderIndicators: true,
      renderMarginRevertIcon: false,
      enableSplitViewResizing: true,
      ignoreTrimWhitespace: false,
      hideUnchangedRegions: { enabled: opts.changesOnly, contextLineCount: 3, minimumLineCount: 4, revealLineCount: 20 },
      lineNumbersMinChars: 4,
      glyphMargin: false,
      folding: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: "none",
      renderOverviewRuler: !opts.fit,
      overviewRulerBorder: false,
      occurrencesHighlight: "off",
      selectionHighlight: false,
      matchBrackets: "never",
      bracketPairColorization: { enabled: false },
      guides: { indentation: false, bracketPairs: false, bracketPairsHorizontal: false, highlightActiveBracketPair: false },
      stickyScroll: { enabled: false },
      contextmenu: false,
      links: false,
      hover: { enabled: "off" },
      automaticLayout: true,
      fixedOverflowWidgets: true,
      padding: { top: 6, bottom: 6 },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
      scrollbar: opts.fit ? { vertical: "hidden", verticalScrollbarSize: 0, horizontalScrollbarSize: 10, useShadows: false, alwaysConsumeMouseWheel: false } : { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
    });
    this.editor.setModel({ original: this.original, modified: this.modified });
    this.deco = { o: this.editor.getOriginalEditor().createDecorationsCollection(), m: this.editor.getModifiedEditor().createDecorationsCollection() };
    this.offTheme = onThemeChange((t) => monaco.editor.setTheme(t === "dark" ? "isoline-dark" : "isoline-light"));
  }

  setChangesOnly(on: boolean) {
    this.editor.updateOptions({ hideUnchangedRegions: { enabled: on, contextLineCount: 3, minimumLineCount: 4, revealLineCount: 20 } });
  }

  /** Scroll a symbol's lines into view on one side and mark them with the selection bar. */
  reveal(side: "base" | "head", start: number, end: number) {
    const ed = side === "base" ? this.editor.getOriginalEditor() : this.editor.getModifiedEditor();
    const other = side === "base" ? this.deco.m : this.deco.o;
    const mine = side === "base" ? this.deco.o : this.deco.m;
    other.clear();
    mine.set([{ range: new monaco.Range(start, 1, end, 1), options: { isWholeLine: true, className: "mx-sym-range", linesDecorationsClassName: "mx-sym-bar" } }]);
    ed.revealLinesNearTop(start, end > start + 40 ? start + 40 : end, monaco.editor.ScrollType.Smooth);
  }

  /** The height that shows everything, now and after each change of it. */
  onHeight(f: (px: number) => void): () => void {
    const o = this.editor.getOriginalEditor();
    const m = this.editor.getModifiedEditor();
    // In one column only the modified editor shows lines; the other has a height of its own.
    const two = () => !!this.editor.getContainerDomNode().querySelector(".monaco-diff-editor.side-by-side");
    let frame = 0;
    const tell = () => {
      f(two() ? Math.max(o.getContentHeight(), m.getContentHeight()) : m.getContentHeight());
      // Text that moved up while the box was too small goes back once it fits.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => [o, m].forEach((e) => e.setScrollTop(0)));
    };
    const subs = [o.onDidContentSizeChange(tell), m.onDidContentSizeChange(tell)];
    tell();
    return () => {
      cancelAnimationFrame(frame);
      subs.forEach((d) => d.dispose());
    };
  }

  /** Where a symbol's lines sit in the content, in pixels from the top; where its first change is
   *  when that is far below its first line. */
  topOf(side: "base" | "head", start: number, end: number): number {
    const at = (this.editor.getLineChanges() ?? []).map((c) => (side === "base" ? c.originalStartLineNumber : c.modifiedStartLineNumber)).find((l) => l >= start && l <= end);
    const line = at !== undefined && at > start + 20 ? at - 3 : start;
    return (side === "base" ? this.editor.getOriginalEditor() : this.editor.getModifiedEditor()).getTopForLineNumber(line);
  }

  /** Changed stretches, for "n changes" and next/previous. */
  changeCount(): number {
    return this.editor.getLineChanges()?.length ?? 0;
  }

  onReady(f: () => void): () => void {
    const d = this.editor.onDidUpdateDiff(f);
    return () => d.dispose();
  }

  dispose() {
    this.offTheme();
    this.editor.dispose();
    this.original.dispose();
    this.modified.dispose();
  }
}
