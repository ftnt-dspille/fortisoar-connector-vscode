import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { SecretStore } from "../secretStore";
import { VenvManager } from "../python/venv";
import { ConnectorDepsManager } from "../python/connectorDeps";
import { GateCanceled, PythonPreflight } from "../python/preflight";
import { showErrorWithOutput } from "../errors";
import { GLYPHS, logDebug, logResult, logSection, logSectionEnd } from "../log";
import { WalkthroughState } from "../walkthrough";
import { InfoJson, InfoJsonOperation, InfoJsonParam } from "../types";
import { collectParamsViaWebview } from "./runForm";
import { fieldKind } from "./runForm";

const ENGINE_MODULE = "connectors.scripts.execute_operation";
const DEFAULT_CONFIG_NAME = "default";

export interface RunArgs {
  connectorName: string;
  operationName: string;
}

export interface ResolvedTarget {
  connectorPath: string;
  connectorFolderName: string;
  info: InfoJson;
  operation: InfoJsonOperation;
}

export function resolveTarget(store: Store, args: RunArgs | undefined): ResolvedTarget | undefined {
  if (!args?.connectorName || !args.operationName) {
    vscode.window.showErrorMessage("FortiSOAR: select an operation from the tree to run.");
    return;
  }
  const reg = store.find(args.connectorName);
  if (!reg) {
    vscode.window.showErrorMessage(`FortiSOAR: connector ${args.connectorName} not registered.`);
    return;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage(`FortiSOAR: info.json missing for ${reg.name}.`);
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const op = (info.operations ?? []).find((o) => o.operation === args.operationName);
  if (!op) {
    vscode.window.showErrorMessage(`FortiSOAR: operation ${args.operationName} not found in info.json.`);
    return;
  }
  return {
    connectorPath: reg.path,
    connectorFolderName: path.basename(reg.path),
    info,
    operation: op,
  };
}

async function promptForParams(
  params: InfoJsonParam[],
  prefill: Record<string, unknown> | undefined,
): Promise<Record<string, unknown> | undefined> {
  const collected: Record<string, unknown> = {};
  for (const p of params) {
    const previous = prefill?.[p.name] ?? p.value;
    const promptDefault = previous === undefined || previous === null ? "" : typeof previous === "string" ? previous : JSON.stringify(previous);
    const placeholder = p.required ? "(required)" : "(optional)";
    const value = await vscode.window.showInputBox({
      title: `${p.title ?? p.name}`,
      prompt: `${p.name}${p.type ? ` · ${p.type}` : ""} ${placeholder}`,
      value: promptDefault,
      ignoreFocusOut: true,
    });
    if (value === undefined) {
      return undefined; // user cancelled
    }
    if (value === "" && !p.required) {
      continue;
    }
    collected[p.name] = coerce(value, p.type);
  }
  return collected;
}

export function coerce(raw: string, type: string | undefined): unknown {
  switch ((type ?? "").toLowerCase()) {
    case "checkbox":
    case "boolean":
      return /^(true|1|yes)$/i.test(raw);
    case "integer":
    case "number": {
      const n = Number(raw);
      return Number.isFinite(n) ? n : raw;
    }
    case "json":
    case "object":
    case "array":
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    default:
      // best-effort JSON detection for objects/arrays
      const trimmed = raw.trim();
      if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
        try {
          return JSON.parse(trimmed);
        } catch {
          /* fall through */
        }
      }
      return raw;
  }
}

export function buildConnectorData(
  configName: string,
  operationName: string,
  params: Record<string, unknown>,
  configValues?: Record<string, unknown>,
): string {
  return JSON.stringify({
    config: { [configName]: configValues ?? {} },
    params: { [operationName]: params },
  });
}

export function passwordFieldNames(info: InfoJson): string[] {
  return (info.configuration?.fields ?? [])
    .filter((f) => fieldKind(f) === "password")
    .map((f) => f.name);
}

// Redacts the value of any flag whose name appears in REDACT_FLAGS so secrets
// passed via --connector-data don't show up in the output channel echo.
const REDACT_FLAGS = new Set(["--connector-data"]);

function formatArgsForLog(args: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    out.push(a.includes(" ") ? `"${a}"` : a);
    if (REDACT_FLAGS.has(a) && i + 1 < args.length) {
      out.push("<redacted>");
      i++;
    }
  }
  return out.join(" ");
}

async function runEngine(
  python: string,
  args: string[],
  cwd: string,
  output: vscode.OutputChannel,
): Promise<number> {
  const result = await runEngineCapture(python, args, cwd, output);
  return result.code;
}

interface CapturedRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function runEngineCapture(
  python: string,
  args: string[],
  cwd: string,
  output: vscode.OutputChannel,
): Promise<CapturedRun> {
  output.show(true);
  // Pull operation name + connector folder out of the engine args for a
  // friendlier section title and concise top-line. The full command is one
  // log-level click away (debug) — keep the channel scannable by default.
  const opIdx = args.indexOf("--operation-name");
  const opName = opIdx >= 0 ? args[opIdx + 1] : "operation";
  const connectorIdx = args.indexOf("--connector-name");
  const connectorName = connectorIdx >= 0 ? args[connectorIdx + 1] : path.basename(cwd);
  logSection(output, `${GLYPHS.run} ${opName}`);
  output.appendLine(`  ${GLYPHS.arrow} ${connectorName} :: ${opName}  (cwd: ${path.basename(cwd)})`);
  logDebug(output, `  ${GLYPHS.arrow} ${python} ${formatArgsForLog(args)}`);
  output.appendLine("");
  const start = Date.now();
  return await new Promise<CapturedRun>((resolve) => {
    const child = spawn(python, args, { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => {
      const s = b.toString("utf8");
      stdout += s;
      output.append(s);
    });
    child.stderr.on("data", (b: Buffer) => {
      const s = b.toString("utf8");
      stderr += s;
      output.append(s);
    });
    child.on("error", (e) => {
      output.appendLine(`  ${GLYPHS.fail} ${e.message}`);
      logSectionEnd(output);
      resolve({ code: -1, stdout, stderr });
    });
    child.on("exit", (code) => {
      const ok = (code ?? -1) === 0;
      output.appendLine("");
      logResult(output, ok, ok ? `${opName} completed` : `${opName} exited with ${code}`, Date.now() - start);
      logSectionEnd(output);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

interface RunContext {
  store: Store;
  secrets: SecretStore;
  venv: VenvManager;
  deps: ConnectorDepsManager;
  preflight: PythonPreflight;
  walkthrough: WalkthroughState;
  output: vscode.OutputChannel;
  context: vscode.ExtensionContext;
}

// Preflight + venv prep, gated. Returns the managed-venv interpreter path, or
// undefined if the user dismissed the preflight modal (caller should bail
// silently — the modal already explained what to do).
async function preparePython(ctx: RunContext): Promise<string | undefined> {
  let basePython: string;
  try {
    const result = await ctx.preflight.ensure();
    basePython = result.python;
  } catch (e) {
    if (e instanceof GateCanceled) return undefined;
    throw e;
  }
  await ctx.walkthrough.mark("fortisoar.walkthrough.pythonReady");
  try {
    return await ctx.venv.ensureReady(basePython);
  } catch (e) {
    await showErrorWithOutput((e as Error).message, ctx.output);
    return undefined;
  }
}

// preparePython + per-connector requirements.txt install. Returns undefined
// when the user cancels preflight OR pip install fails (we surface the error
// here so callers just bail).
async function preparePythonForConnector(
  ctx: RunContext,
  connectorName: string,
  connectorPath: string,
): Promise<string | undefined> {
  const python = await preparePython(ctx);
  if (!python) return undefined;
  try {
    await ctx.deps.ensureInstalled(connectorName, connectorPath, python);
  } catch (e) {
    await showErrorWithOutput((e as Error).message, ctx.output);
    return undefined;
  }
  return python;
}

async function loadMergedConfig(
  ctx: RunContext,
  info: InfoJson,
): Promise<Record<string, unknown>> {
  const nonSecret = ctx.store.getConfig(info.name) ?? {};
  const pwFields = passwordFieldNames(info);
  if (pwFields.length === 0) {
    return { ...nonSecret };
  }
  const secrets = await ctx.secrets.getAll(info.name, pwFields);
  return { ...nonSecret, ...secrets };
}

async function hasAnySavedConfig(ctx: RunContext, info: InfoJson): Promise<boolean> {
  if (ctx.store.getConfig(info.name)) return true;
  const pwFields = passwordFieldNames(info);
  for (const f of pwFields) {
    const v = await ctx.secrets.get(info.name, f);
    if (v !== undefined && v !== "") return true;
  }
  return false;
}

export async function runOperation(ctx: RunContext, args: RunArgs | undefined, debug = false): Promise<void> {
  if (debug) ctx.output.show(true);
  const target = resolveTarget(ctx.store, args);
  if (!target) {
    return;
  }
  const declaredConfig = target.info.configuration?.fields ?? [];
  if (declaredConfig.length > 0 && !(await hasAnySavedConfig(ctx, target.info))) {
    const choice = await vscode.window.showWarningMessage(
      `FortiSOAR: ${target.info.name} declares configuration fields (${declaredConfig.length}) but none are saved. Run will proceed with an empty config.`,
      "Configure Now",
      "Run Anyway",
    );
    if (choice === "Configure Now") {
      await vscode.commands.executeCommand("fortisoar.configureConnector", { connectorName: target.info.name });
      return;
    }
  }
  const prefill = ctx.store.paramsFor(target.info.name, target.operation.operation);
  let params: Record<string, unknown> | undefined;
  let effectiveDebug = debug;
  if (typeof vscode.window.createWebviewPanel === "function") {
    const submission = await collectParamsViaWebview(target, prefill);
    if (submission === undefined) return;
    params = submission.params;
    effectiveDebug = submission.debug || debug;
  } else {
    params = await promptForParams(target.operation.parameters ?? [], prefill);
    if (params === undefined) return;
  }
  ctx.store.recordRun(target.info.name, target.operation.operation, params);
  ctx.store.setLastRun(target.info.name, target.operation.operation);

  const python = await preparePythonForConnector(ctx, target.info.name, target.connectorPath);
  if (!python) return;
  const localDataPath = path.join(
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? target.connectorPath,
    ".fortisoar",
    "local_data.json",
  );
  const mergedConfig = await loadMergedConfig(ctx, target.info);
  const connectorData = buildConnectorData(
    DEFAULT_CONFIG_NAME,
    target.operation.operation,
    params,
    mergedConfig,
  );
  const keysToMask = passwordFieldNames(target.info).join(",");

  const engineArgs = [
    "-m",
    ENGINE_MODULE,
    "--connector-path",
    target.connectorPath,
    "--connector-name",
    target.connectorFolderName,
    "--config-name",
    DEFAULT_CONFIG_NAME,
    "--operation-name",
    target.operation.operation,
    "--local-data-path",
    localDataPath,
    "--connector-data",
    connectorData,
    "--keys-to-mask",
    keysToMask,
  ];

  if (effectiveDebug) {
    const cfg: vscode.DebugConfiguration = {
      name: `FortiSOAR: ${target.info.name} · ${target.operation.operation}`,
      type: "debugpy",
      request: "launch",
      module: ENGINE_MODULE,
      python,
      args: engineArgs.slice(2),
      cwd: target.connectorPath,
      justMyCode: false,
      console: "internalConsole",
    };
    const folder = vscode.workspace.workspaceFolders?.[0];
    const observer = observeDebugSession(ctx.output, cfg.name, ctx.walkthrough);
    const started = await vscode.debug.startDebugging(folder, cfg);
    if (!started) {
      observer.dispose();
      vscode.window.showErrorMessage(
        "FortiSOAR: VS Code refused to start the debug session. Make sure 'ms-python.debugpy' is installed and a Python interpreter is selected for this workspace.",
      );
    }
    return;
  }

  const exitCode = await runEngine(python, engineArgs, target.connectorPath, ctx.output);
  if (exitCode === 0) {
    await ctx.walkthrough.mark("fortisoar.walkthrough.hasRun");
  }
}

// Mirror the connector's stdout/stderr from the debug session into the
// FortiSOAR output channel, AND detect the "session started but crashed
// silently" failure mode (vscode#54214 — startDebugging returns true even when
// the underlying session never produces output). If the session terminates
// without ever emitting stdout/stderr, surface the channel + an error toast
// pointing at the most likely cause (missing debugpy in the target venv).
function observeDebugSession(output: vscode.OutputChannel, sessionName: string, walkthrough?: WalkthroughState): vscode.Disposable {
  const subs: vscode.Disposable[] = [];
  let sawOutput = false;
  let stderrBuf = "";
  const startedAt = Date.now();

  subs.push(
    vscode.debug.registerDebugAdapterTrackerFactory("*", {
      createDebugAdapterTracker(session: vscode.DebugSession) {
        if (session.name !== sessionName) return undefined;
        return {
          onDidSendMessage(m: { type?: string; event?: string; body?: { category?: string; output?: string } }) {
            if (m.type !== "event" || m.event !== "output") return;
            const cat = m.body?.category;
            if (cat !== "stdout" && cat !== "stderr") return;
            const text = m.body?.output ?? "";
            if (text) {
              sawOutput = true;
              if (cat === "stderr") stderrBuf += text;
              output.append(text);
            }
          },
        };
      },
    }),
  );
  subs.push(
    vscode.debug.onDidTerminateDebugSession((s) => {
      if (s.name !== sessionName) return;
      const elapsed = Date.now() - startedAt;
      if (!sawOutput && elapsed < 4000) {
        output.appendLine(
          `\n[debug] session "${sessionName}" terminated after ${elapsed}ms with no output — debug adapter likely failed to attach.`,
        );
        output.show(true);
        vscode.window.showErrorMessage(
          "FortiSOAR: debug session ended before producing output. The managed venv may be missing 'debugpy', or the Python extension may not have a valid interpreter selected. See the FortiSOAR output channel.",
        );
      } else if (stderrBuf.includes("ModuleNotFoundError") && stderrBuf.includes("debugpy")) {
        output.show(true);
        vscode.window.showErrorMessage(
          "FortiSOAR: 'debugpy' is not installed in the managed venv. Run 'FortiSOAR: Reset Python Environment' to reinstall.",
        );
      } else if (sawOutput) {
        void walkthrough?.mark("fortisoar.walkthrough.hasDebugged");
      }
      for (const d of subs) d.dispose();
    }),
  );
  return { dispose: () => subs.forEach((d) => d.dispose()) };
}

export interface HealthResult {
  ok: boolean;
  reason?: string;
  exitCode: number;
}

// Pure pass/fail decision from captured engine output. Exported so tests can
// assert on synthetic stdout without spawning Python.
export function decideHealth(code: number, stdout: string): HealthResult {
  const failed =
    code !== 0 ||
    /\bTraceback \(most recent call last\):/i.test(stdout) ||
    /\bConnectorError\b/.test(stdout) ||
    !isResultTruthy(stdout);
  if (!failed) return { ok: true, exitCode: code };
  return {
    ok: false,
    reason: extractFailureReason(stdout) ?? `exit ${code}`,
    exitCode: code,
  };
}

// Runs the engine's check_health entrypoint with the given config dict —
// without persisting it. Used by Test Connection (unsaved form values) and
// Check Health (merged saved values).
export async function runCheckHealthWithConfig(
  ctx: RunContext,
  reg: { name: string; path: string },
  info: InfoJson,
  configValues: Record<string, unknown>,
): Promise<HealthResult | undefined> {
  const python = await preparePythonForConnector(ctx, reg.name, reg.path);
  if (!python) return undefined;
  const localDataPath = path.join(
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? reg.path,
    ".fortisoar",
    "local_data.json",
  );
  const connectorData = buildConnectorData(DEFAULT_CONFIG_NAME, "check_health", {}, configValues);
  const keysToMask = passwordFieldNames(info).join(",");
  const engineArgs = [
    "-m", ENGINE_MODULE,
    "--connector-path", reg.path,
    "--connector-name", path.basename(reg.path),
    "--config-name", DEFAULT_CONFIG_NAME,
    "--operation-name", "check_health",
    "--local-data-path", localDataPath,
    "--connector-data", connectorData,
    "--keys-to-mask", keysToMask,
  ];
  const { code, stdout } = await runEngineCapture(python, engineArgs, reg.path, ctx.output);
  return decideHealth(code, stdout);
}

// Calls the connector's `check_health(config)` via the engine — same script
// the FortiSOAR runtime uses (execute_operation.py special-cases
// operation_name == "check_health"). Uses the saved (merged) config.
export async function checkHealth(ctx: RunContext, connectorName?: string): Promise<void> {
  const reg = connectorName ? ctx.store.find(connectorName) : undefined;
  if (!reg) {
    vscode.window.showErrorMessage("FortiSOAR: select a connector to check.");
    return;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage(`FortiSOAR: info.json missing for ${reg.name}.`);
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const mergedConfig = await loadMergedConfig(ctx, info);
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `FortiSOAR: checking health of ${info.name}…` },
    async () => {
      const result = await runCheckHealthWithConfig(ctx, reg, info, mergedConfig);
      if (!result) return;
      if (result.ok) {
        vscode.window.showInformationMessage(`FortiSOAR: ${info.name} health check passed.`);
      } else {
        await showErrorWithOutput(
          `FortiSOAR: ${info.name} health check failed — ${result.reason}.`,
          ctx.output,
        );
      }
    },
  );
}

// Pulls the body after the engine's "Result:" marker and tests whether it
// parses to a truthy value (true / non-empty string / non-empty object).
function isResultTruthy(stdout: string): boolean {
  const idx = stdout.lastIndexOf("Result:");
  if (idx < 0) return false;
  const body = stdout.slice(idx + "Result:".length).trim();
  if (!body) return false;
  // Body might end with trailing log lines; only consider the first
  // contiguous JSON-looking chunk.
  const firstLine = body.split(/\n\s*\n/)[0].trim();
  try {
    const parsed = JSON.parse(firstLine);
    if (typeof parsed === "boolean") return parsed;
    if (parsed === null || parsed === undefined) return false;
    if (typeof parsed === "string") return parsed.length > 0;
    return true;
  } catch {
    // Not JSON — accept literal "True"/"true" stringly, anything else fails.
    return /^true$/i.test(firstLine);
  }
}

function extractFailureReason(stdout: string): string | undefined {
  const ce = stdout.match(/ConnectorError(?:\(['"](.+?)['"]\)|: (.+))/);
  if (ce) return ce[1] ?? ce[2];
  const lastTraceback = stdout.split(/\bTraceback \(most recent call last\):/).pop();
  if (lastTraceback) {
    const lines = lastTraceback.trim().split(/\n/).map((l) => l.trim()).filter(Boolean);
    // The last non-empty line is usually the exception summary.
    return lines[lines.length - 1];
  }
  return undefined;
}

export async function runLast(ctx: RunContext): Promise<void> {
  const last = ctx.store.getLastRun();
  if (!last) {
    vscode.window.showInformationMessage("FortiSOAR: no previous run to repeat.");
    return;
  }
  await runOperation(ctx, last, false);
}
