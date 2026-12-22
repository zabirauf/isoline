// File header: the name, then one caption line with the path, language, size and counts.
// The tier badge shows only for outline and text files.
import type { FileView } from "../ipc/bindings/FileView";
import { isRuntimeModule } from "../lib/cards";
import { fmtInt, plural } from "../lib/format";
import { ModuleDot, TierBadge } from "../components/ui";

export function FileHeader({ view }: { view: FileView }) {
  const imports = view.modules.filter((m) => !isRuntimeModule(m)).length;
  const counts = view.tier === "full" ? [plural(view.functions.length, "function"), plural(imports, "import")] : view.tier === "outline" ? [plural(view.outline.length, "symbol")] : [];
  return (
    <header className="top file-top">
      <div className="file-id">
        <h1>{view.name}</h1>
        <div className="file">
          <span>{[view.path, view.langLabel, `${fmtInt(view.lines)} lines`, ...counts].join(" · ")}</span>
          <span className="file-tags">
            {view.tier !== "full" && <TierBadge tier={view.tier} />}
            {view.module && (
              <span className="module-tag">
                <ModuleDot color={view.module.color} />
                {view.module.name}
              </span>
            )}
            {view.hasErrors && <span className="parse-warn">parsed with errors</span>}
          </span>
        </div>
      </div>
    </header>
  );
}
