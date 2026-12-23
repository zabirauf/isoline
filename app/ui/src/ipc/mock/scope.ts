// Mock data for the scope map (get_scope, get_scope_link, get_entry_points): a gateway for chat
// channels, in the shape of a large TypeScript repo. The harness files are the ones the rest of
// the mock serves, so their lines and stories open.
// URL parameters: scope=slow (900 ms), scope=error, scope=empty, scope=nolinks.
import type { EntryKind } from "../bindings/EntryKind";
import type { EntryPoint } from "../bindings/EntryPoint";
import type { LinkEvidence } from "../bindings/LinkEvidence";
import type { ScopeBox } from "../bindings/ScopeBox";
import type { ScopeKind } from "../bindings/ScopeKind";
import type { ScopeLink } from "../bindings/ScopeLink";
import type { ScopeOutside } from "../bindings/ScopeOutside";
import type { ScopeSymbol } from "../bindings/ScopeSymbol";
import type { ScopeView } from "../bindings/ScopeView";
import type { SymbolKind } from "../bindings/SymbolKind";

const mode = new URLSearchParams(typeof location !== "undefined" ? location.search : "").get("scope");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "runTurn fn src/agents/loop.ts:42 18" */
function sym(s: string): ScopeSymbol {
  const [name, k, at, used] = s.split(" ");
  const [path, line] = at.split(":");
  const kinds: Record<string, SymbolKind> = { fn: "function", cls: "class", if: "interface", ty: "type", c: "constant" };
  return { name, path, line: Number(line), kind: kinds[k], usedBy: Number(used) };
}

type BoxDef = [row: number, id: string, files: number, lines: number, tests: number, children: number, doc: string | null, symbols: string[], members?: string[]];

function box([row, id, files, lines, testFiles, children, doc, symbols, members]: BoxDef): ScopeBox {
  const kind: ScopeKind = members ? "group" : children ? "folder" : "file";
  const name = members ? `${members.length} ${id.split("/").at(-2)}` : id.split("/").at(-1)!;
  return { id, name, kind, row, files, lines, testFiles, doc, docFrom: null, parts: [], flows: 0, starts: false, keySymbols: symbols.map(sym), members: members ?? [], children, fanIn: 0, fanOut: 0 };
}

/** "gateway>agents 34 120" and, against the order, "config>^gateway 2 1"; ids relative to `dir`. */
function links(dir: string, lines: string[]): ScopeLink[] {
  const full = (n: string) => (dir ? `${dir}/${n}` : n);
  return lines.map((l) => {
    const [ends, imports, calls] = l.split(" ");
    const upward = ends.includes("^");
    const [from, to] = ends.replace("^", "").split(">");
    return { from: full(from), to: full(to), imports: Number(imports), calls: Number(calls), other: [], upward };
  });
}

function view(path: string, doc: string | null, boxes: BoxDef[], ls: string[], o: { usedBy?: string[]; uses?: string[]; tests?: number; other?: number } = {}): ScopeView {
  const parts = path ? path.split("/") : [];
  const lk = mode === "nolinks" ? [] : links(path.replace(/\/\*$/, ""), ls);
  const outside = (s: string): ScopeOutside => {
    const [p, n] = s.split(" ");
    return { path: p, name: p.split("/").at(-1)!, imports: Number(n) };
  };
  const bs = boxes.map(box);
  for (const l of lk) {
    const a = bs.find((b) => b.id === l.from);
    const b = bs.find((x) => x.id === l.to);
    if (!a || !b) throw new Error(`mock scope ${path}: bad link ${l.from} > ${l.to}`);
    a.fanOut += l.imports;
    b.fanIn += l.imports;
  }
  const total = lk.reduce((s, l) => s + l.imports, 0);
  return {
    path,
    crumbs: [{ path: "", name: "openclaw" }, ...parts.map((p, i) => ({ path: parts.slice(0, i + 1).join("/"), name: p })).filter((_, i) => parts[i + 1] !== "*").map((c) => ({ ...c, name: c.name === "*" ? parts.at(-2)! : c.name }))],
    doc,
    boxes: bs,
    links: lk,
    usedBy: (o.usedBy ?? []).map(outside),
    uses: (o.uses ?? []).map(outside),
    testFiles: o.tests ?? 0,
    otherFiles: o.other ?? 0,
    upward: total ? lk.filter((l) => l.upward).reduce((s, l) => s + l.imports, 0) / total : 0,
    docFrom: null,
    rest: [],
    restParts: 0,
    restFiles: 0,
    restLines: 0,
    restId: null,
    restLinks: [],
    flows: 0,
  };
}

const EXT = ["discord", "slack", "telegram", "whatsapp", "signal", "matrix", "irc", "imessage", "msteams", "feishu", "line", "mattermost", "nostr", "twitch", "zalo", "voice-call", "memory-core", "memory-lancedb", "openai", "anthropic", "google", "ollama", "openrouter", "bedrock", "mistral", "groq", "deepgram", "elevenlabs", "brave", "firecrawl", "tavily", "browser"].map((n) => `extensions/${n}`);
const H = "src/agents/harness";

const VIEWS: ScopeView[] = [
  view(
    "",
    "A personal assistant that answers on the chat channels you already use.",
    [
      [0, "apps", 412, 96400, 88, 5, "Native companion apps for macOS, iOS and Android.", ["GatewayClient cls apps/shared/GatewayClient.swift:18 41"]],
      [0, "ui", 286, 71200, 97, 9, "The browser control panel, served by the gateway.", ["mountControlUi fn ui/src/main.ts:12 3"]],
      [1, "extensions/*", 2140, 318000, 1320, 32, "Plugins: one folder for each channel, model provider or tool.", ["definePluginEntry fn src/plugin-sdk/core.ts:88 190"], EXT],
      [2, "src", 3980, 742000, 2410, 12, "The gateway, the agent runtime and the command line.", ["startGatewayServer fn src/gateway/server.ts:204 36", "runEmbeddedAgent fn src/agents/embedded-agent-runner/run.ts:131 52", "loadConfig fn src/config/config.ts:61 214", "OpenClawConfig ty src/config/types.ts:9 388"]],
      [3, "packages", 164, 28800, 71, 6, "Code shared by the apps, the plugins and the gateway.", ["GatewayFrame ty packages/protocol/src/frames.ts:14 160"]],
      [3, "tools", 2, 96, 0, 1, "Small programs used while developing.", ["main fn tools/relay/main.go:22 0"]],
    ],
    ["apps>packages 58 91", "ui>packages 34 66", "ui>src 12 9", "extensions/*>src 1890 2404", "extensions/*>packages 120 88", "src>packages 204 317", "src>^extensions/* 26 11"],
    { tests: 3915, other: 1284 },
  ),
  view(
    "src",
    "The gateway, the agent runtime and the command line.",
    [
      [0, "src/cli", 318, 52100, 164, 14, "The openclaw command: parses arguments and starts the rest.", ["runCli fn src/cli/run-main.ts:70 4", "buildProgram fn src/cli/program.ts:31 9"]],
      [1, "src/gateway", 462, 118000, 241, 18, "Long-running server that holds sessions and talks to clients.", ["startGatewayServer fn src/gateway/server.ts:204 36", "GatewayRequestHandlers ty src/gateway/server-methods/types.ts:20 74", "callGateway fn src/gateway/call.ts:55 61"]],
      [2, "src/channels", 188, 31400, 96, 8, "Turns messages from chat apps into one common shape.", ["dispatchInbound fn src/channels/dispatch.ts:44 22", "ChannelPlugin if src/channels/plugins/types.ts:16 130"]],
      [2, "src/auto-reply", 241, 58700, 139, 7, "Decides whether and how to answer a message.", ["getReplyFromConfig fn src/auto-reply/reply/get-reply.ts:92 18"]],
      [3, "src/agents", 1104, 246000, 702, 11, "Runs the model in a loop, with tools, until a turn ends.", ["runEmbeddedAgent fn src/agents/embedded-agent-runner/run.ts:131 52", "createOpenClawTools fn src/agents/openclaw-tools.ts:27 19", "AgentHarness if src/agents/harness/types.ts:40 47"]],
      [4, "src/plugins", 292, 61300, 151, 6, "Finds, loads and registers plugins.", ["loadOpenClawPlugins fn src/plugins/loader.ts:118 33", "PluginRegistry ty src/plugins/registry.ts:24 58"]],
      [4, "src/context-engine", 14, 2900, 6, 4, "Chooses what goes into the model's context.", ["resolveContextEngine fn src/context-engine/registry.ts:36 12"]],
      [5, "src/config", 211, 44800, 118, 9, "Reads, checks and writes the user's settings.", ["loadConfig fn src/config/config.ts:61 214", "OpenClawConfig ty src/config/types.ts:9 388"]],
      [5, "src/routing", 22, 4100, 11, 3, null, ["resolveAgentRoute fn src/routing/resolve-route.ts:71 40", "SessionKey ty src/routing/session-key.ts:8 96"]],
      [6, "src/infra", 356, 69500, 190, 12, "Files, network, processes, diagnostics and logging.", ["emitDiagnosticEvent fn src/infra/diagnostic-events.ts:140 77", "fetchWithRetry fn src/infra/retry.ts:19 65"]],
    ],
    [
      "cli>gateway 61 74", "cli>config 88 120", "cli>infra 72 101", "cli>plugins 31 28", "cli>agents 24 19", "cli>channels 18 16",
      "gateway>agents 142 210", "gateway>channels 48 52", "gateway>auto-reply 36 41", "gateway>config 171 204", "gateway>infra 166 238", "gateway>plugins 63 70", "gateway>routing 52 66",
      "channels>auto-reply 14 12", "channels>plugins 44 39", "channels>config 58 47", "channels>routing 12 14", "channels>infra 26 31",
      "auto-reply>agents 131 166", "auto-reply>config 92 84", "auto-reply>routing 24 32", "auto-reply>^channels 21 18", "auto-reply>infra 61 70",
      "agents>plugins 74 82", "agents>context-engine 19 26", "agents>config 214 190", "agents>routing 31 38", "agents>infra 188 266", "agents>^gateway 17 22", "agents>^channels 9 6",
      "plugins>config 57 49", "plugins>infra 49 58", "plugins>^agents 11 5", "context-engine>config 4 3", "routing>config 16 14", "config>infra 44 63", "infra>^config 13 9",
    ],
    { usedBy: ["extensions 1890", "ui 12"], uses: ["packages 204", "extensions 26"], tests: 1818, other: 60 },
  ),
  view(
    "src/agents",
    "Runs the model in a loop, with tools, until a turn ends.",
    [
      [0, "src/agents/embedded-agent-runner", 214, 61200, 120, 10, "Runs one agent turn inside the gateway process.", ["runEmbeddedAgent fn src/agents/embedded-agent-runner/run.ts:131 52", "RunEmbeddedAgentParams ty src/agents/embedded-agent-runner/run/types.ts:12 38"]],
      [0, "src/agents/cli-runner", 41, 9800, 22, 6, "Runs a turn through another agent's command line.", ["runCliAgent fn src/agents/cli-runner/index.ts:40 9"]],
      [1, "src/agents/subagents", 58, 14900, 37, 7, "Starts and follows agents that work for another agent.", ["spawnSubagent fn src/agents/subagents/spawn.ts:88 14"]],
      [1, H, 9, 1530, 6, 9, "The contract between the runner and an agent implementation.", [`runAgentHarnessLifecycleAttempt fn ${H}/lifecycle.ts:357 6`, `AgentHarness if ${H}/types.ts:40 47`]],
      [2, "src/agents/tools", 196, 47300, 131, 12, "What the agent can do: read, write, search, send.", ["createMessageTool fn src/agents/tools/message-tool.ts:210 11", "AnyAgentTool ty src/agents/tools/common.ts:18 102"]],
      [3, "src/agents/sandbox", 47, 11700, 29, 5, "Runs commands in a container.", ["resolveSandboxContext fn src/agents/sandbox/context.ts:33 21"]],
      [3, "src/agents/skills", 26, 5400, 15, 4, "Loads skill folders and adds them to the prompt.", ["loadWorkspaceSkills fn src/agents/skills/workspace.ts:61 13"]],
      [4, "src/agents/auth-profiles", 38, 8600, 24, 6, "Picks a key or sign-in for a model provider, and rests failing ones.", ["resolveApiKeyForProfile fn src/agents/auth-profiles/oauth.ts:77 28"]],
      [4, "src/agents/agent-run-terminal-outcome.ts", 1, 214, 1, 0, "How a run ended: done, failed, stopped or timed out.", ["buildAgentRunTerminalOutcome fn src/agents/agent-run-terminal-outcome.ts:58 17"]],
    ],
    [
      "embedded-agent-runner>harness 21 34", "embedded-agent-runner>tools 48 61", "embedded-agent-runner>sandbox 17 22", "embedded-agent-runner>skills 9 12", "embedded-agent-runner>auth-profiles 31 44", "embedded-agent-runner>subagents 6 5", "embedded-agent-runner>agent-run-terminal-outcome.ts 5 7",
      "cli-runner>harness 4 3", "cli-runner>auth-profiles 6 8", "cli-runner>skills 3 3", "cli-runner>tools 2 1",
      "subagents>tools 8 6", "subagents>agent-run-terminal-outcome.ts 4 9", "subagents>^embedded-agent-runner 7 4",
      "harness>agent-run-terminal-outcome.ts 2 3", "harness>tools 1 1",
      "tools>sandbox 24 29", "tools>auth-profiles 12 10", "tools>^subagents 9 11",
    ],
    { usedBy: ["src/gateway 142", "src/auto-reply 131", "src/cli 24", "src/plugins 11", "extensions 9"], uses: ["src/config 214", "src/infra 188", "src/plugins 74", "src/routing 31", "src/context-engine 19", "src/gateway 17"], tests: 384, other: 60 },
  ),
  view(
    H,
    "The contract between the runner and an agent implementation.",
    [
      [0, `${H}/lifecycle.ts`, 1, 508, 0, 0, "Runs one harness attempt and reports each phase of it.", [`runAgentHarnessLifecycleAttempt fn ${H}/lifecycle.ts:357 6`]],
      [1, `${H}/settled-turn-finalization-result.ts`, 1, 142, 0, 0, "Builds the result of a turn that has settled.", []],
      [1, `${H}/commentary-diagnostics.ts`, 1, 96, 0, 0, null, []],
      [2, `${H}/settled-turn-finalization-outcome.ts`, 1, 121, 0, 0, null, []],
      [2, `${H}/errors.ts`, 1, 64, 0, 0, "Errors a harness can end with.", []],
      [3, `${H}/types.ts`, 1, 233, 0, 0, "The interface an agent implements.", [`AgentHarness if ${H}/types.ts:40 47`]],
    ],
    ["lifecycle.ts>settled-turn-finalization-result.ts 2 3", "lifecycle.ts>commentary-diagnostics.ts 1 1", "lifecycle.ts>errors.ts 1 2", "lifecycle.ts>types.ts 1 0", "settled-turn-finalization-result.ts>settled-turn-finalization-outcome.ts 1 2", "settled-turn-finalization-result.ts>types.ts 1 0"],
    { usedBy: ["src/agents/embedded-agent-runner 21", "src/agents/cli-runner 4"], uses: ["src/infra 9", "src/context-engine 2", "src/config 1"], tests: 6 },
  ),
  view(
    "extensions/*",
    "Plugins: one folder for each channel, model provider or tool.",
    EXT.map((p, i): BoxDef => [0, p, 12 + ((i * 37) % 90), 1400 + ((i * 7919) % 15000), 5 + (i % 20), 4, i % 3 ? null : `Connects ${p.split("/")[1]} to the gateway.`, [`plugin c ${p}/index.ts:${8 + i} 1`]]),
    [],
    { uses: ["src 1890", "packages 120"], tests: 1320, other: 212 },
  ),
  view("tools/relay", "Forwards webhooks to a gateway on your own machine.", [[0, "tools/relay/main.go", 1, 75, 0, 0, "Forwards webhooks to a gateway on your own machine.", ["main fn tools/relay/main.go:22 0"]]], [], { other: 1 }),
  view("docs", null, [], [], { other: 2 }),
];

/** Places that are real lines of the mock's files, so the panel can show them. */
const EVIDENCE: Record<string, LinkEvidence[]> = {
  [`${H}/lifecycle.ts>${H}/errors.ts`]: [
    { fromPath: `${H}/lifecycle.ts`, line: 30, toPath: `${H}/errors.ts`, names: ["recordAgentHarnessPreflightOwner"], call: false, kind: null },
    { fromPath: `${H}/lifecycle.ts`, line: 336, toPath: `${H}/errors.ts`, names: ["recordAgentHarnessPreflightOwner"], call: true, kind: null },
  ],
  [`${H}/lifecycle.ts>${H}/commentary-diagnostics.ts`]: [
    { fromPath: `${H}/lifecycle.ts`, line: 29, toPath: `${H}/commentary-diagnostics.ts`, names: ["subscribeAgentCommentaryDiagnostics"], call: false, kind: null },
    { fromPath: `${H}/lifecycle.ts`, line: 297, toPath: `${H}/commentary-diagnostics.ts`, names: ["subscribeAgentCommentaryDiagnostics"], call: true, kind: null },
  ],
  [`${H}/lifecycle.ts>${H}/settled-turn-finalization-result.ts`]: [
    { fromPath: `${H}/lifecycle.ts`, line: 35, toPath: `${H}/settled-turn-finalization-result.ts`, names: ["assertSettledTurnFinalizationResult"], call: false, kind: null },
    { fromPath: `${H}/lifecycle.ts`, line: 440, toPath: `${H}/settled-turn-finalization-result.ts`, names: ["assertSettledTurnFinalizationResult"], call: true, kind: null },
  ],
};
const FROM_FILES = ["index.ts", "server.ts", "run.ts", "session-lifecycle.ts", "handlers/chat.ts", "handlers/sessions.ts", "startup-checks.ts", "resolve.ts"];

function evidence(v: ScopeView, from: string, to: string): LinkEvidence[] {
  const known = EVIDENCE[`${from}>${to}`];
  if (known) return known;
  const l = v.links.find((x) => x.from === from && x.to === to);
  const target = v.boxes.find((b) => b.id === to);
  const source = v.boxes.find((b) => b.id === from);
  if (!l || !target || !source) return [];
  const dir = from.replace(/\/\*$/, "/discord");
  const names = target.keySymbols.length ? target.keySymbols.map((s) => ({ name: s.name, path: s.path })) : [{ name: "default", path: target.id }];
  return Array.from({ length: Math.min(40, l.imports + l.calls) }, (_, i) => {
    const call = i % 5 > 1 && l.calls > 0;
    const fns = names.filter((x) => /^[a-z]/.test(x.name));
    const n = call && fns.length ? fns[i % fns.length] : names[i % names.length];
    const file = source.kind === "file" ? from : `${dir}/${FROM_FILES[Math.floor(i / 5) % FROM_FILES.length]}`;
    return { fromPath: file, line: call ? 60 + i * 23 : 3 + i, toPath: n.path, names: call ? [n.name] : names.slice(0, 1 + (i % 3)).map((x) => x.name), call, kind: null };
  });
}

const entry = (path: string, unit: string, line: number, kind: EntryKind, reach: number, doc: string | null): EntryPoint => ({ symbol: `${path}#${unit}`, path, unit, line, kind, doc, reach, usedBy: 0 });
const ENTRIES: EntryPoint[] = [
  entry("src/cli/run-main.ts", "runCli", 70, "main", 7, "Runs the openclaw command."),
  entry("src/gateway/server.ts", "startGatewayServer", 204, "main", 9, "Starts the gateway: sessions, channels, plugins and the web socket."),
  entry("src/cli/gateway-cli/run.ts", "runGatewayCommand", 58, "command", 5, "openclaw gateway: checks the settings, then starts the server."),
  entry("src/gateway/server-methods/chat.ts", "chatSend", 312, "handler", 8, "A client sends a chat message."),
  entry("src/channels/dispatch.ts", "dispatchInbound", 44, "handler", 6, "A message arrives from a chat app."),
  entry("src/agents/embedded-agent-runner/run.ts", "runEmbeddedAgent", 131, "export", 6, "Runs one agent turn, from prompt to final answer."),
  entry(`${H}/lifecycle.ts`, "runAgentHarnessLifecycleAttempt", 357, "export", 3, "Runs one harness attempt and reports each phase of it."),
  entry("ui/src/main.ts", "mountControlUi", 12, "main", 3, null),
  entry("src/cli/agent-cli.ts", "registerAgentCommand", 24, "command", 4, null),
  entry("tools/relay/main.go", "main", 22, "main", 1, "Listens for webhooks and forwards them."),
];

const inside = (path: string, dir: string) => !dir || path.startsWith(dir.replace(/\*$/, "").replace(/([^/])$/, "$1/"));

async function reply() {
  await wait(mode === "slow" ? 900 : 15);
  if (mode === "error") throw new Error("The index is locked by another process");
}

export const scopeMock = {
  getScope: async (path: string): Promise<ScopeView> => {
    await reply();
    if (mode === "empty") return view(path, null, [], [], { other: path ? 0 : 12 });
    // A folder that holds only one folder shows that one, as the engine does.
    const v = VIEWS.find((x) => x.path === path) ?? VIEWS.find((x) => x.path.startsWith(path + "/") && path === "tools");
    if (v) return structuredClone(v);
    const parent = VIEWS.flatMap((x) => x.boxes).find((b) => b.id === path);
    if (!parent) throw new Error(`No such folder: ${path}`);
    return view(path, parent.doc, ["index.ts", "types.ts", "resolve.ts", "store.ts"].map((n, i): BoxDef => [[0, 2, 1, 1][i], `${path}/${n}`, 1, [420, 88, 260, 130][i], 0, 0, null, i ? [] : parent.keySymbols.slice(0, 1).map((s) => `${s.name} fn ${path}/${n}:${s.line} ${s.usedBy}`)]), ["index.ts>resolve.ts 1 4", "index.ts>store.ts 1 2", "index.ts>types.ts 1 0", "resolve.ts>types.ts 1 0", "store.ts>types.ts 1 0"], { tests: 3 });
  },
  getScopeLink: async (path: string, from: string, to: string): Promise<LinkEvidence[]> => {
    const v = await scopeMock.getScope(path);
    return evidence(v, from, to);
  },
  getEntryPoints: async (path: string, limit = 20): Promise<EntryPoint[]> => {
    await reply();
    return mode === "empty" ? [] : ENTRIES.filter((e) => inside(e.path, path)).slice(0, limit);
  },
};
