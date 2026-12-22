// Fixture access for unit tests: the mock data built from the prototype and the TS golden.
import type { FlowUnit } from "../ipc/bindings/FlowUnit";
import type { ModuleMap } from "../ipc/bindings/ModuleMap";
import data from "../ipc/mock/data/mock.json";
import { withNeighbourhood, type RawFileView } from "../ipc/mock/fileView";

const D = data as unknown as { files: Record<string, { view: RawFileView; flows: Record<string, FlowUnit>; source: string }>; moduleMap: ModuleMap };

export const LIFE = "src/agents/harness/lifecycle.ts";
/** The file view as the mock backend serves it. */
export const lifecycle = withNeighbourhood(D.files[LIFE].view, D.files[LIFE].source);
export const lifecycleFlows = D.files[LIFE].flows;
export const mockModuleMap = D.moduleMap;
