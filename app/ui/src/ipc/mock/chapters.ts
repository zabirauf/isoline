// Mock data for change chapters (change_story): one chapter per changed module, tests and other
// files after the code, with the calls the comparison lists as new.
import type { ChangeStory } from "../bindings/ChangeStory";
import type { Chapter } from "../bindings/Chapter";
import type { ChapterKind } from "../bindings/ChapterKind";
import type { ChapterLink } from "../bindings/ChapterLink";
import type { ChapterSymbol } from "../bindings/ChapterSymbol";
import type { Comparison } from "../bindings/Comparison";
import type { FileChange } from "../bindings/FileChange";

const isTest = (p: string) => /(^|\/)(tests?|__tests__)\/|[._](test|spec)\.|_test\./.test(p);
const kindOf = (f: FileChange): ChapterKind => (/\.(md|txt)$/.test(f.path) ? "docs" : /\.(json|ya?ml|toml|lock)$/.test(f.path) ? "config" : "core");

function symbolsOf(f: FileChange, c: Comparison): ChapterSymbol[] {
  return f.symbols.map((s) => ({
    id: `${f.path}#${s.name}`,
    name: s.name,
    path: f.path,
    kind: s.kind,
    change: s.change,
    signatureChanged: !!s.signatureBefore && !!s.signatureAfter && s.signatureBefore !== s.signatureAfter,
    line: (s.after ?? s.before)?.start ?? 1,
    outsideCallers: c.impact.find((i) => i.symbol === s.name && i.path === (f.oldPath ?? f.path))?.callerFiles ?? 0,
    test: isTest(f.path),
  }));
}

export function mockStory(c: Comparison): ChangeStory {
  const groups = new Map<string, FileChange[]>();
  for (const f of c.files) {
    const kind = kindOf(f);
    const key = kind === "core" ? `core ${f.module?.id ?? ""}` : kind;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const rank = (k: string) => (k.startsWith("core") ? 0 : k === "config" ? 1 : 2);
  const chapters = [...groups].sort((a, b) => rank(a[0]) - rank(b[0])).map(([key, all]): Chapter => {
    const files = [...all].sort((a, b) => Number(isTest(a.path)) - Number(isTest(b.path)));
    const symbols = files.flatMap((f) => symbolsOf(f, c));
    const links: ChapterLink[] = [];
    for (const f of files)
      for (const s of f.symbols)
        for (const call of s.callsAdded) {
          const to = symbols.find((x) => x.name === call.split(".").pop());
          if (to && to.id !== `${f.path}#${s.name}`) links.push({ from: `${f.path}#${s.name}`, to: to.id, added: true });
        }
    const main = symbols.find((s) => !s.test) ?? symbols[0];
    const kind: ChapterKind = key.startsWith("core") ? (files.every((f) => isTest(f.path)) ? "tests" : "core") : (key as ChapterKind);
    const verb = main?.change === "added" ? "Add" : main?.change === "deleted" ? "Remove" : "Change";
    return {
      id: files.map((f) => f.path).sort()[0],
      title: main ? `${verb} ${main.name}${symbols.length > 1 ? ` and ${symbols.length - 1} more` : ""}` : `Change ${files[0].path.split("/").pop()}`,
      kind,
      why: kind === "docs" ? "Documentation." : kind === "config" ? "Settings and data." : `Files in ${files[0].module?.name ?? "the repository"}.`,
      files: files.map((f) => f.path),
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
      symbols,
      links,
      uses: [],
    };
  });
  return { chapters };
}

export const chaptersMock = {
  changeStory: async (c: Comparison): Promise<ChangeStory> => mockStory(c),
};
