import { spawn } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { SecretStore } from "../secretStore";
import { TestVenvManager } from "../python/testVenv";
import { GateCanceled, PythonPreflight } from "../python/preflight";
import { GLYPHS, logResult, logSection, logSectionEnd } from "../log";
import { showErrorWithOutput } from "../errors";
import { WalkthroughState } from "../walkthrough";
import { InfoJson, InfoJsonParam } from "../types";
import { passwordFieldNames } from "./run";

export type TestMode = "mocked" | "live";
export type TestFramework = "pytest" | "unittest";

export function getConfiguredTestFramework(): TestFramework {
  const v = vscode.workspace.getConfiguration("fortisoar").get<string>("testFramework");
  return v === "unittest" ? "unittest" : "pytest";
}

// Pure builders ----------------------------------------------------------

export function buildPytestIni(): string {
  return [
    "[pytest]",
    "markers =",
    "    live: tests that hit the real target service (require .env credentials)",
    "addopts = -ra",
    "",
  ].join("\n");
}

export function buildTestsRequirements(framework: TestFramework): string {
  const lines = framework === "pytest" ? ["pytest>=8.0"] : [];
  lines.push("responses>=0.25", "");
  return lines.join("\n");
}

// Renders an .env.example whose keys mirror the connector's configuration
// fields. Existing PATTERN: uppercase the field name. Password fields are
// flagged as required-secret so users know to fill them in for live runs.
export function buildEnvExample(info: InfoJson): string {
  const fields = info.configuration?.fields ?? [];
  const lines: string[] = [
    `# Live-test credentials for ${info.label ?? info.name}.`,
    "# Copy to .env (gitignored) and fill in values before running live tests.",
    "",
  ];
  if (fields.length === 0) {
    lines.push("# (no configuration fields declared in info.json)");
    lines.push("");
    return lines.join("\n");
  }
  for (const f of fields) {
    const key = envKey(f.name);
    const placeholder = envPlaceholder(f);
    if (f.tooltip) lines.push(`# ${f.tooltip}`);
    lines.push(`${key}=${placeholder}`);
  }
  lines.push("");
  return lines.join("\n");
}

function envKey(name: string): string {
  return name.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
}

function envPlaceholder(f: InfoJsonParam): string {
  if (f.value !== undefined && f.value !== null && typeof f.value !== "object") {
    return String(f.value);
  }
  if (f.type === "password") return "";
  return "";
}

function configFieldEntries(info: InfoJson): { realLines: string[]; mockLines: string[] } {
  const fields = info.configuration?.fields ?? [];
  const realLines = fields.map((f) => {
    const key = envKey(f.name);
    const coerce = configCoercion(f);
    return `        ${JSON.stringify(f.name)}: ${coerce.replace("ENV", `os.environ.get(${JSON.stringify(key)}, "")`)},`;
  });
  const mockLines = fields.map(
    (f) => `        ${JSON.stringify(f.name)}: ${mockedValue(f)},`,
  );
  return { realLines, mockLines };
}

// The connector is imported by folder name (`import_module("dad-jokes.operations")`),
// so the folder's PARENT has to be on sys.path -- not the folder itself. tests/
// can sit inside the connector folder (the default scaffold) or beside it (the
// RDK-style repo layout), so resolve it by walking up to whichever ancestor
// actually contains CONNECTOR_FOLDER instead of assuming a fixed depth.
function importRootLines(): string[] {
  return [
    "def _import_root():",
    "    d = TESTS_DIR",
    "    for _ in range(4):",
    "        d = os.path.dirname(d)",
    "        if os.path.isdir(os.path.join(d, CONNECTOR_FOLDER)):",
    "            return d",
    "    return os.path.dirname(TESTS_DIR)",
    "",
    "",
    "IMPORT_ROOT = _import_root()",
    "if IMPORT_ROOT not in sys.path:",
    "    sys.path.insert(0, IMPORT_ROOT)",
  ];
}

export function buildConftest(connectorFolderName: string, info: InfoJson): string {
  const { realLines, mockLines } = configFieldEntries(info);
  const fields = info.configuration?.fields ?? [];
  const keyMapLines = fields.map((f) => `#   ${f.name.padEnd(24)} ->  ${envKey(f.name)}`);
  return [
    `"""Shared pytest fixtures for ${info.label ?? info.name} tests.`,
    "",
    "Bootstraps sys.path so the connector package (whose folder name may",
    "contain dashes) is importable from tests via importlib.",
    `"""`,
    "import os",
    "import sys",
    "",
    "import pytest",
    "",
    "TESTS_DIR = os.path.dirname(os.path.abspath(__file__))",
    `CONNECTOR_FOLDER = ${JSON.stringify(connectorFolderName)}`,
    "",
    ...importRootLines(),
    "",
    "# The FortiSOAR extension injects saved connector config as env vars.",
    "# Field-name -> env-var key mapping:",
    ...keyMapLines,
    "",
    "",
    "@pytest.fixture",
    "def config():",
    "    \"\"\"Real config -- env vars injected by the extension into the test process.\"\"\"",
    "    return {",
    ...realLines,
    "    }",
    "",
    "",
    "@pytest.fixture",
    "def mocked_config():",
    "    \"\"\"Stable placeholder config -- used by mocked tests (no credentials needed).\"\"\"",
    "    return {",
    ...mockLines,
    "    }",
    "",
  ].join("\n");
}

// unittest counterpart of conftest.py -- a plain module that bootstraps
// sys.path and exposes plain dict helpers (no pytest fixtures).
export function buildUnittestBootstrap(connectorFolderName: string, info: InfoJson): string {
  const { realLines, mockLines } = configFieldEntries(info);
  const fields = info.configuration?.fields ?? [];
  const keyMapLines = fields.map((f) => `#   ${f.name.padEnd(24)} ->  ${envKey(f.name)}`);
  return [
    `"""Shared bootstrap for ${info.label ?? info.name} unittest tests.`,
    "",
    "Bootstraps sys.path so the connector package (whose folder name may",
    "contain dashes) is importable from tests via importlib. Loaded by every",
    "test module via `from _bootstrap import ...`.",
    `"""`,
    "import os",
    "import sys",
    "",
    "TESTS_DIR = os.path.dirname(os.path.abspath(__file__))",
    `CONNECTOR_FOLDER = ${JSON.stringify(connectorFolderName)}`,
    "",
    ...importRootLines(),
    "",
    "# The FortiSOAR extension injects saved connector config as env vars.",
    "# Field-name -> env-var key mapping:",
    ...keyMapLines,
    "",
    "",
    "def real_config():",
    "    \"\"\"Real config -- env vars injected by the extension into the test process.\"\"\"",
    "    return {",
    ...realLines,
    "    }",
    "",
    "",
    "def mocked_config():",
    "    \"\"\"Stable placeholder config -- used by mocked tests (no credentials needed).\"\"\"",
    "    return {",
    ...mockLines,
    "    }",
    "",
  ].join("\n");
}

function configCoercion(f: InfoJsonParam): string {
  switch ((f.type ?? "").toLowerCase()) {
    case "checkbox":
    case "boolean":
      return `ENV.lower() in ("1", "true", "yes")`;
    case "integer":
    case "number":
      return `int(ENV) if ENV else 0`;
    default:
      return `ENV`;
  }
}

function mockedValue(f: InfoJsonParam): string {
  switch ((f.type ?? "").toLowerCase()) {
    case "checkbox":
    case "boolean":
      return "True";
    case "integer":
    case "number":
      return "1";
    default:
      if (f.name === "server_url") return JSON.stringify("https://example.test");
      if (f.type === "password") return JSON.stringify("test-secret");
      return JSON.stringify(`test-${f.name}`);
  }
}

export function buildMockTest(connectorFolderName: string): string {
  return [
    `"""Mocked check_health test -- runs offline, no credentials needed.`,
    "",
    "Pattern: use the `responses` library to fake the HTTP response that",
    "check_health expects, then call the connector's check_health(config).",
    `"""`,
    "import importlib",
    "",
    "import responses",
    "",
    "from conftest import CONNECTOR_FOLDER",
    "",
    "_operations = importlib.import_module(f\"{CONNECTOR_FOLDER}.operations\")",
    "",
    "",
    "@responses.activate",
    "def test_check_health_mocked(mocked_config):",
    "    responses.add(",
    "        responses.GET,",
    "        mocked_config[\"server_url\"],",
    "        json={\"ok\": True},",
    "        status=200,",
    "    )",
    "    assert _operations.check_health(mocked_config) is True",
    "",
  ].join("\n");
}

export function buildLiveTest(connectorFolderName: string): string {
  return [
    `"""Live check_health test -- hits the real service.`,
    "",
    "Credentials come from the FortiSOAR extension's saved config (injected as",
    "env vars automatically) or from tests/.env as a fallback. Run via",
    "`pytest -m live`. Skipped by default and in CI.",
    `"""`,
    "import importlib",
    "",
    "import pytest",
    "",
    "from conftest import CONNECTOR_FOLDER",
    "",
    "_operations = importlib.import_module(f\"{CONNECTOR_FOLDER}.operations\")",
    "",
    "",
    "@pytest.mark.live",
    "def test_check_health_live(config):",
    "    if not config.get(\"server_url\"):",
    "        pytest.skip(\"server_url not configured (set in extension or tests/.env)\")",
    "    assert _operations.check_health(config) is True",
    "",
  ].join("\n");
}

export function buildUnittestMockTest(connectorFolderName: string): string {
  return [
    `"""Mocked check_health test -- runs offline, no credentials needed.`,
    "",
    "Pattern: use the `responses` library to fake the HTTP response that",
    "check_health expects, then call the connector's check_health(config).",
    `"""`,
    "import importlib",
    "import unittest",
    "",
    "import responses",
    "",
    "from _bootstrap import CONNECTOR_FOLDER, mocked_config",
    "",
    "_operations = importlib.import_module(f\"{CONNECTOR_FOLDER}.operations\")",
    "",
    "",
    "class CheckHealthMockTest(unittest.TestCase):",
    "    @responses.activate",
    "    def test_check_health_mocked(self):",
    "        cfg = mocked_config()",
    "        responses.add(",
    "            responses.GET,",
    "            cfg[\"server_url\"],",
    "            json={\"ok\": True},",
    "            status=200,",
    "        )",
    "        self.assertTrue(_operations.check_health(cfg))",
    "",
    "",
    "if __name__ == \"__main__\":",
    "    unittest.main()",
    "",
  ].join("\n");
}

export function buildUnittestLiveTest(connectorFolderName: string): string {
  return [
    `"""Live check_health test -- hits the real service.`,
    "",
    "Credentials come from the FortiSOAR extension's saved config (injected as",
    "env vars automatically) or from tests/.env as a fallback. The FortiSOAR",
    "\"Run Tests (Live)\" command sets RUN_LIVE=1 for you. Skipped by default",
    "and in CI.",
    `"""`,
    "import importlib",
    "import os",
    "import unittest",
    "",
    "from _bootstrap import CONNECTOR_FOLDER, real_config",
    "",
    "_operations = importlib.import_module(f\"{CONNECTOR_FOLDER}.operations\")",
    "",
    "",
    "@unittest.skipUnless(os.environ.get(\"RUN_LIVE\") == \"1\", \"live tests gated on RUN_LIVE=1\")",
    "class CheckHealthLiveTest(unittest.TestCase):",
    "    def test_check_health_live(self):",
    "        cfg = real_config()",
    "        if not cfg.get(\"server_url\"):",
    "            self.skipTest(\"server_url not configured (set in extension or tests/.env)\")",
    "        self.assertTrue(_operations.check_health(cfg))",
    "",
    "",
    "if __name__ == \"__main__\":",
    "    unittest.main()",
    "",
  ].join("\n");
}

export function buildTestsGitignore(): string {
  return ["__pycache__/", ".pytest_cache/", ""].join("\n");
}

export function buildTestsReadme(connectorFolderName: string, framework: TestFramework): string {
  if (framework === "unittest") {
    return [
      "# Tests",
      "",
      "Two flavors:",
      "",
      "- **Mocked** (default, offline): right-click the connector → **Run Tests (Mocked)**",
      "- **Live** (hits the real service): configure the connector in the FortiSOAR extension first, then right-click → **Run Tests (Live)**",
      "",
      "The extension injects your saved connector config as env vars into the test process -- no credential files needed.",
      "",
      "## Layout",
      "",
      "- `_bootstrap.py` -- adds the repo root to `sys.path` and exposes `real_config()` / `mocked_config()` helpers. `real_config()` reads the env vars injected by the extension.",
      `- Connector package is imported via \`importlib.import_module("${connectorFolderName}.operations")\` because Python doesn't allow dashes in module names.`,
      "- Mocked vs live split is by **filename pattern** (`test_*_mock.py` vs `test_*_live.py`); live tests are also gated on `RUN_LIVE=1` via `@unittest.skipUnless`.",
      "",
    ].join("\n");
  }
  return [
    "# Tests",
    "",
    "Two flavors:",
    "",
    "- **Mocked** (default, offline): right-click the connector → **Run Tests (Mocked)**",
    "- **Live** (hits the real service): configure the connector in the FortiSOAR extension first, then right-click → **Run Tests (Live)**",
    "",
    "The extension injects your saved connector config as env vars into the test process -- no credential files needed.",
    "",
    "## Layout",
    "",
    "- `conftest.py` -- adds the repo root to `sys.path` and exposes `config` / `mocked_config` fixtures. `config` reads the env vars injected by the extension.",
    `- Connector package is imported via \`importlib.import_module("${connectorFolderName}.operations")\` because Python doesn't allow dashes in module names.`,
    "",
  ].join("\n");
}

export function buildCiWorkflow(framework: TestFramework): string {
  const installAndRun = framework === "unittest"
    ? [
        "      - name: Install deps",
        "        run: |",
        "          python -m pip install --upgrade pip",
        "          pip install -r tests/requirements.txt",
        "          if [ -f requirements.txt ]; then pip install -r requirements.txt; fi",
        "      - name: Run mocked tests",
        "        run: python -m unittest discover -s tests -p \"test_*_mock.py\" -v",
      ]
    : [
        "      - name: Install deps",
        "        run: |",
        "          python -m pip install --upgrade pip",
        "          pip install -r tests/requirements.txt",
        "          if [ -f requirements.txt ]; then pip install -r requirements.txt; fi",
        "      - name: Run mocked tests",
        "        run: pytest -m \"not live\"",
      ];
  return [
    "name: tests",
    "on:",
    "  push:",
    "    branches: [main]",
    "  pull_request:",
    "",
    "jobs:",
    "  tests:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-python@v5",
    "        with:",
    "          python-version: '3.11'",
    ...installAndRun,
    "",
  ].join("\n");
}

// Scaffold + discovery --------------------------------------------------

export interface ScaffoldOptions {
  connectorPath: string;
  connectorFolderName: string;
  info: InfoJson;
  framework: TestFramework;
  // Where tests/ should live. Pattern A: inside connector folder.
  // Pattern B: sibling of connector folder. Default A.
  layout?: "inside" | "sibling";
  // Add a .github/workflows/tests.yml at workspace root if absent.
  ciWorkspaceRoot?: string;
}

export interface ScaffoldResult {
  testsDir: string;
  files: string[];
  ciWritten?: string;
  // Test file the caller should open as the teaching template.
  teachingTemplate: string;
}

export function scaffoldTests(opts: ScaffoldOptions): ScaffoldResult {
  const layout = opts.layout ?? "inside";
  const testsDir =
    layout === "inside"
      ? path.join(opts.connectorPath, "tests")
      : path.join(path.dirname(opts.connectorPath), "tests");

  const tmpParent = path.dirname(testsDir);
  fs.mkdirSync(tmpParent, { recursive: true });
  if (fs.existsSync(testsDir)) {
    throw new Error(`tests/ already exists at ${testsDir}.`);
  }
  const tmp = path.join(tmpParent, `.tests.tmp.${crypto.randomBytes(4).toString("hex")}`);
  fs.mkdirSync(tmp, { recursive: true });

  const written: string[] = [];
  const write = (rel: string, content: string): void => {
    const abs = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    written.push(rel);
  };

  let teachingTemplate: string;
  try {
    write("requirements.txt", buildTestsRequirements(opts.framework));
    write(".gitignore", buildTestsGitignore());
    if (opts.framework === "pytest") {
      write("pytest.ini", buildPytestIni());
      write("conftest.py", buildConftest(opts.connectorFolderName, opts.info));
      write("test_check_health_mock.py", buildMockTest(opts.connectorFolderName));
      write("test_check_health_live.py", buildLiveTest(opts.connectorFolderName));
      teachingTemplate = "test_check_health_mock.py";
    } else {
      write("_bootstrap.py", buildUnittestBootstrap(opts.connectorFolderName, opts.info));
      write("test_check_health_mock.py", buildUnittestMockTest(opts.connectorFolderName));
      write("test_check_health_live.py", buildUnittestLiveTest(opts.connectorFolderName));
      teachingTemplate = "test_check_health_mock.py";
    }
    write("README.md", buildTestsReadme(opts.connectorFolderName, opts.framework));
    fs.renameSync(tmp, testsDir);
  } catch (e) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw e;
  }

  let ciWritten: string | undefined;
  if (opts.ciWorkspaceRoot) {
    const ciPath = path.join(opts.ciWorkspaceRoot, ".github", "workflows", "tests.yml");
    if (!fs.existsSync(ciPath)) {
      fs.mkdirSync(path.dirname(ciPath), { recursive: true });
      fs.writeFileSync(ciPath, buildCiWorkflow(opts.framework));
      ciWritten = ciPath;
    }
  }

  return { testsDir, files: written, ciWritten, teachingTemplate };
}

// Returns the tests/ directory associated with this connector, preferring the
// in-folder layout, then the sibling layout. undefined = no scaffold present.
export function findTestsDir(connectorPath: string): string | undefined {
  const inside = path.join(connectorPath, "tests");
  if (isTestsDir(inside)) return inside;
  const sibling = path.join(path.dirname(connectorPath), "tests");
  if (isTestsDir(sibling)) return sibling;
  return undefined;
}

function isTestsDir(p: string): boolean {
  if (!fs.existsSync(p)) return false;
  if (!fs.statSync(p).isDirectory()) return false;
  // Accept any reasonable test folder shape: pytest.ini OR conftest.py OR
  // _bootstrap.py (unittest scaffold) OR test_*.py at any depth. Loose on
  // purpose so user-tweaked layouts still work.
  if (fs.existsSync(path.join(p, "pytest.ini"))) return true;
  if (fs.existsSync(path.join(p, "conftest.py"))) return true;
  if (fs.existsSync(path.join(p, "_bootstrap.py"))) return true;
  try {
    return fs.readdirSync(p).some((f) => /^test_.*\.py$/.test(f));
  } catch {
    return false;
  }
}

// Best-effort detection of the framework an existing tests/ folder uses, so
// the runner can pick the right command without re-asking the user. Falls
// back to the configured default when ambiguous.
export function detectTestsFramework(testsDir: string, fallback: TestFramework): TestFramework {
  if (fs.existsSync(path.join(testsDir, "pytest.ini"))) return "pytest";
  if (fs.existsSync(path.join(testsDir, "conftest.py"))) return "pytest";
  if (fs.existsSync(path.join(testsDir, "_bootstrap.py"))) return "unittest";
  return fallback;
}

// Loads the saved connector config (store + SecretStorage) and returns it as
// a flat env-var dict keyed by envKey(fieldName). The conftest.py / _bootstrap.py
// scaffolds already read these keys via os.environ.get(), so injecting them at
// spawn time makes .env optional when the connector has been configured.
async function configAsEnv(
  ctx: RunTestsContext,
  connectorName: string,
  connectorPath: string,
): Promise<Record<string, string>> {
  const infoPath = path.join(connectorPath, "info.json");
  if (!fs.existsSync(infoPath)) return {};
  let info: InfoJson;
  try {
    info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  } catch {
    return {};
  }
  const fields = info.configuration?.fields ?? [];
  if (fields.length === 0) return {};

  const nonSecret = ctx.store.getConfig(connectorName) ?? {};
  const pwFields = passwordFieldNames(info);
  const secretValues = await ctx.secrets.getAll(connectorName, pwFields);
  const merged = { ...nonSecret, ...secretValues };

  const env: Record<string, string> = {};
  for (const f of fields) {
    const v = merged[f.name];
    if (v !== undefined && v !== null) {
      env[envKey(f.name)] = String(v);
    }
  }
  return env;
}

// Commands --------------------------------------------------------------

export interface InitTestsContext {
  store: Store;
}

export async function initTestsCommand(ctx: InitTestsContext, connectorName: string | undefined): Promise<void> {
  if (!connectorName) {
    vscode.window.showErrorMessage("FortiSOAR: select a connector to scaffold tests for.");
    return;
  }
  const reg = ctx.store.find(connectorName);
  if (!reg) {
    vscode.window.showErrorMessage(`FortiSOAR: connector ${connectorName} not registered.`);
    return;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage(`FortiSOAR: info.json missing for ${reg.name}.`);
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const existing = findTestsDir(reg.path);
  if (existing) {
    vscode.window.showInformationMessage(`FortiSOAR: tests already exist at ${existing}.`);
    return;
  }
  const framework = getConfiguredTestFramework();
  const includeCi = await vscode.window.showQuickPick(
    [
      { label: "Yes -- also add .github/workflows/tests.yml", id: "yes" as const },
      { label: "No -- just the tests/ folder", id: "no" as const },
    ],
    { title: `Add a CI workflow that runs mocked ${framework} tests on push?`, ignoreFocusOut: true },
  );
  if (!includeCi) return;

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  let result: ScaffoldResult;
  try {
    result = scaffoldTests({
      connectorPath: reg.path,
      connectorFolderName: path.basename(reg.path),
      info,
      framework,
      ciWorkspaceRoot: includeCi.id === "yes" ? workspaceRoot : undefined,
    });
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: ${(e as Error).message}`);
    return;
  }

  // Open the mock test as the teaching template.
  try {
    const doc = await vscode.workspace.openTextDocument(path.join(result.testsDir, result.teachingTemplate));
    await vscode.window.showTextDocument(doc);
  } catch {
    /* best effort */
  }

  const msg = result.ciWritten
    ? `FortiSOAR: scaffolded ${framework} tests/ and ${path.relative(workspaceRoot ?? "", result.ciWritten)}.`
    : `FortiSOAR: scaffolded ${framework} tests/ at ${result.testsDir}.`;
  vscode.window.showInformationMessage(msg);
}

export interface RunTestsContext {
  store: Store;
  secrets: SecretStore;
  testVenv: TestVenvManager;
  preflight: PythonPreflight;
  output: vscode.OutputChannel;
  walkthrough?: WalkthroughState;
}

export interface RunTestsOptions {
  debug?: boolean;
  // Substring filter passed to `pytest -k` / `unittest -k` to limit the run
  // to tests whose name contains the value (e.g. one operation's tests).
  filter?: string;
}

interface RunnerArgs {
  module: "pytest" | "unittest";
  // Args passed AFTER `-m <module>` on the command line (and as the debugpy
  // `args`). For unittest these begin with the `discover` subcommand.
  args: string[];
  // Extra env to layer on top of process.env for this run.
  env?: Record<string, string>;
}

function buildRunnerArgs(
  framework: TestFramework,
  mode: TestMode,
  testsDir: string,
  filter: string | undefined,
): RunnerArgs {
  if (framework === "unittest") {
    const pattern = mode === "live" ? "test_*_live.py" : "test_*_mock.py";
    const args = ["discover", "-s", testsDir, "-p", pattern, "-v"];
    if (filter) args.push("-k", filter);
    return {
      module: "unittest",
      args,
      env: mode === "live" ? { RUN_LIVE: "1" } : undefined,
    };
  }
  const marker = mode === "live" ? "live" : "not live";
  const args = ["-m", marker, "-v"];
  if (filter) args.push("-k", filter);
  args.push(testsDir);
  return { module: "pytest", args };
}

export async function runTestsCommand(
  ctx: RunTestsContext,
  connectorName: string | undefined,
  mode: TestMode,
  debugOrOpts: boolean | RunTestsOptions = false,
): Promise<void> {
  const opts: RunTestsOptions = typeof debugOrOpts === "boolean" ? { debug: debugOrOpts } : debugOrOpts;
  const debug = !!opts.debug;
  if (!connectorName) {
    vscode.window.showErrorMessage("FortiSOAR: select a connector to run tests for.");
    return;
  }
  const reg = ctx.store.find(connectorName);
  if (!reg) {
    vscode.window.showErrorMessage(`FortiSOAR: connector ${connectorName} not registered.`);
    return;
  }

  const testsDir = findTestsDir(reg.path);
  if (!testsDir) {
    const choice = await vscode.window.showInformationMessage(
      `FortiSOAR: ${reg.name} has no tests yet. Scaffold them now?`,
      "Scaffold Tests",
    );
    if (choice === "Scaffold Tests") {
      await vscode.commands.executeCommand("fortisoar.initTests", { connectorName });
    }
    return;
  }

  const configured = getConfiguredTestFramework();
  const framework = detectTestsFramework(testsDir, configured);

  // Live mode requires saved connector config. Credentials are injected as
  // env vars by configAsEnv below -- warn early if none are saved.
  if (mode === "live" && !ctx.store.getConfig(reg.name)) {
    const choice = await vscode.window.showWarningMessage(
      `FortiSOAR: ${reg.name} has no saved config. Configure the connector first so credentials are available to live tests.`,
      "Configure Now",
      "Run Anyway",
    );
    if (choice === "Configure Now") {
      await vscode.commands.executeCommand("fortisoar.configureConnector", { connectorName: reg.name });
      return;
    }
    if (choice !== "Run Anyway") return;
  }

  let basePython: string;
  try {
    basePython = (await ctx.preflight.ensure()).python;
  } catch (e) {
    if (e instanceof GateCanceled) return;
    throw e;
  }

  const requirementsPath = path.join(testsDir, "requirements.txt");
  let py: string;
  try {
    py = await ctx.testVenv.ensureReady(
      reg.name,
      requirementsPath,
      basePython,
      framework,
      path.join(reg.path, "requirements.txt"),
    );
  } catch (e) {
    await showErrorWithOutput(`FortiSOAR: test venv setup failed -- ${(e as Error).message}`, ctx.output);
    return;
  }

  const savedConfigEnv = await configAsEnv(ctx, reg.name, reg.path);
  const runner = buildRunnerArgs(framework, mode, testsDir, opts.filter);
  runner.env = { ...savedConfigEnv, ...(runner.env ?? {}) };
  const sectionTitle = `🧪 ${reg.name} tests · ${mode} · ${framework}${opts.filter ? ` · -k ${opts.filter}` : ""}`;
  const cliPreview = `${py} -m ${runner.module} ${runner.args.join(" ")}`;
  const envPrefix = runner.env
    ? Object.entries(runner.env).map(([k, v]) => `${k}=${v}`).join(" ") + " "
    : "";

  if (debug) {
    const cfg: vscode.DebugConfiguration = {
      name: `FortiSOAR: ${reg.name} tests (${mode})`,
      type: "debugpy",
      request: "launch",
      module: runner.module,
      python: py,
      args: runner.args,
      cwd: reg.path,
      justMyCode: false,
      console: "internalConsole",
      env: runner.env,
    };
    const folder = vscode.workspace.workspaceFolders?.[0];
    ctx.output.show(true);
    logSection(ctx.output, `${sectionTitle} (debug)`);
    ctx.output.appendLine(`  ${GLYPHS.arrow} ${envPrefix}${cliPreview}`);
    logSectionEnd(ctx.output);
    const started = await vscode.debug.startDebugging(folder, cfg);
    if (!started) {
      await showErrorWithOutput(
        "FortiSOAR: VS Code refused to start the debug session. Make sure 'ms-python.debugpy' is installed and a Python interpreter is selected for this workspace.",
        ctx.output,
      );
    }
    return;
  }

  const args = ["-m", runner.module, ...runner.args];
  ctx.output.show(true);
  logSection(ctx.output, sectionTitle);
  ctx.output.appendLine(`  ${GLYPHS.arrow} ${envPrefix}${py} ${args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`);
  ctx.output.appendLine("");
  const start = Date.now();
  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(py, args, {
      cwd: reg.path,
      env: { ...process.env, ...(runner.env ?? {}) },
    });
    child.stdout.on("data", (b: Buffer) => ctx.output.append(b.toString("utf8")));
    child.stderr.on("data", (b: Buffer) => ctx.output.append(b.toString("utf8")));
    child.on("error", (e) => {
      ctx.output.appendLine(`  ${GLYPHS.fail} ${e.message}`);
      resolve(-1);
    });
    child.on("exit", (code) => resolve(code ?? -1));
  });
  ctx.output.appendLine("");
  logResult(ctx.output, exitCode === 0, exitCode === 0 ? "tests passed" : `tests failed (exit ${exitCode})`, Date.now() - start);
  logSectionEnd(ctx.output);

  if (exitCode === 0) {
    await ctx.walkthrough?.mark("fortisoar.walkthrough.hasTested");
    vscode.window.showInformationMessage(`FortiSOAR: ${reg.name} tests passed (${mode}).`);
  } else if (framework === "pytest" && exitCode === 5) {
    // pytest exit 5 = no tests collected -- surface as warning so the user can fix markers.
    vscode.window.showWarningMessage(
      `FortiSOAR: no ${mode} tests collected for ${reg.name}. Check the @pytest.mark.live markers.`,
    );
  } else {
    vscode.window.showErrorMessage(
      `FortiSOAR: ${reg.name} tests failed (${mode}, exit ${exitCode}). See FortiSOAR output.`,
    );
  }
}
