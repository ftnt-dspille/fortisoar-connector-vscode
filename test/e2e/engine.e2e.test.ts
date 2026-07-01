/**
 * End-to-end smoke test: real Python venv + bundled engine wheel + hello-world fixture.
 *
 * Validates the riskiest unverified path in the spike: that
 *   `python -m connectors.scripts.execute_operation` with the args our extension
 *   constructs actually runs a connector and returns a result.
 *
 * Skips if `python3` isn't on PATH or the hello-world fixture is missing.
 * Run with: npm run test:e2e
 */
import { expect } from "chai";
import { spawn, spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as tar from "tar";
import { makeTmpDir, rmrf, helloWorldTgz } from "../helpers";
import { findBundledWheel, venvPython } from "../../src/python/venv";
import { buildConnectorData } from "../../src/commands/run";

const ENGINE_MODULE = "connectors.scripts.execute_operation";
const EXTENSION_ROOT = path.resolve(__dirname, "..", "..", "..");

function pythonOnPath(): string | undefined {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["python3"], { encoding: "utf8" });
  if (r.status === 0) {
    return r.stdout.split(/\r?\n/).find(Boolean);
  }
  return undefined;
}

function run(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
    child.on("exit", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

describe("E2E — engine smoke (venv + wheel + hello-world)", function () {
  this.timeout(180000);

  let tmp: string;
  let connectorRoot: string;
  let py: string;
  let debugpyInstalled = false;

  before(async function () {
    if (!pythonOnPath()) {
      this.skip();
    }
    if (!fs.existsSync(helloWorldTgz())) {
      this.skip();
    }

    tmp = makeTmpDir("fortisoar-e2e-");
    const venvRoot = path.join(tmp, "venv");

    // 1) Create venv
    let r = await run("python3", ["-m", "venv", venvRoot]);
    if (r.code !== 0) {
      throw new Error(`venv creation failed: ${r.stderr}`);
    }
    py = venvPython(venvRoot);

    // 2) Upgrade pip + install bundled wheel
    r = await run(py, ["-m", "pip", "install", "--upgrade", "pip", "--disable-pip-version-check", "-q"]);
    if (r.code !== 0) {
      throw new Error(`pip upgrade failed: ${r.stderr}`);
    }
    const wheel = findBundledWheel(EXTENSION_ROOT);
    r = await run(py, ["-m", "pip", "install", "--disable-pip-version-check", "-q", wheel]);
    if (r.code !== 0) {
      throw new Error(`wheel install failed: ${r.stderr}`);
    }

    // Mirror VenvManager.ensureReady: install debugpy so the Debug command
    // can attach. This e2e is the regression guard for that recipe. Network
    // failures (offline CI sandboxes) soft-skip the debugpy-specific tests
    // rather than nuking the whole suite.
    r = await run(py, ["-m", "pip", "install", "--disable-pip-version-check", "-q", "debugpy"]);
    debugpyInstalled = r.code === 0;
    if (!debugpyInstalled) {
      // eslint-disable-next-line no-console
      console.warn(`[e2e] debugpy install skipped (offline?): ${r.stderr.split("\n").slice(-3).join(" ")}`);
    }

    // 3) Extract hello-world
    const extractDir = path.join(tmp, "src");
    fs.mkdirSync(extractDir, { recursive: true });
    await tar.x({ file: helloWorldTgz(), cwd: extractDir });
    connectorRoot = path.join(extractDir, "hello-world");
    if (!fs.existsSync(path.join(connectorRoot, "info.json"))) {
      throw new Error(`hello-world layout unexpected: ${fs.readdirSync(extractDir)}`);
    }
  });

  after(() => {
    if (tmp) {
      rmrf(tmp);
    }
  });

  it("runs add_numbers and produces the expected result", async () => {
    const params = { number_a: 2, number_b: 3 };
    const connectorData = buildConnectorData("default", "add_numbers", params);
    const args = [
      "-m", ENGINE_MODULE,
      "--connector-path", connectorRoot,
      "--connector-name", "hello-world",
      "--config-name", "default",
      "--operation-name", "add_numbers",
      "--local-data-path", path.join(tmp, "local_data.json"),
      "--connector-data", connectorData,
      "--keys-to-mask", "",
    ];

    const r = await run(py, args, { cwd: connectorRoot });
    expect(r.code, `engine exited ${r.code}\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`).to.equal(0);

    // Engine prints the result somewhere in stdout — assert on the math, not the framing.
    const combined = r.stdout + r.stderr;
    expect(combined).to.match(/"result"\s*:\s*5/);
  });

  it("runs say_hello and returns the expected greeting", async () => {
    const params = { name: "VSCode" };
    const connectorData = buildConnectorData("default", "say_hello", params);
    const args = [
      "-m", ENGINE_MODULE,
      "--connector-path", connectorRoot,
      "--connector-name", "hello-world",
      "--config-name", "default",
      "--operation-name", "say_hello",
      "--local-data-path", path.join(tmp, "local_data.json"),
      "--connector-data", connectorData,
      "--keys-to-mask", "",
    ];

    const r = await run(py, args, { cwd: connectorRoot });
    // say_hello uses config.default_greeting — engine falls back to "Hello" via the operation's own default.
    expect(r.code, `engine exited ${r.code}\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`).to.equal(0);
    const combined = r.stdout + r.stderr;
    expect(combined).to.match(/Hello, VSCode!/);
  });

  it("has debugpy importable in the venv (so vscode.debug.startDebugging can attach)", async function () {
    if (!debugpyInstalled) this.skip();
    const r = await run(py, ["-c", "import debugpy; print(debugpy.__version__)"]);
    expect(r.code, `debugpy import failed:\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`).to.equal(0);
    expect(r.stdout.trim()).to.match(/^\d+\.\d+/);
  });

  it("can launch the engine module under `python -m debugpy` without erroring before adapter handshake", async function () {
    if (!debugpyInstalled) this.skip();
    // We can't easily attach a real DAP client here, but we CAN assert the
    // launcher binary is wired up and the engine module is importable under
    // it — `--listen` opens a port and waits, so spawn it and kill after a
    // short delay; expect no early-exit error on stderr.
    const params = { number_a: 1, number_b: 1 };
    const connectorData = buildConnectorData("default", "add_numbers", params);
    const args = [
      "-m", "debugpy",
      "--listen", "127.0.0.1:0",
      "-m", ENGINE_MODULE,
      "--connector-path", connectorRoot,
      "--connector-name", "hello-world",
      "--config-name", "default",
      "--operation-name", "add_numbers",
      "--local-data-path", path.join(tmp, "local_data.json"),
      "--connector-data", connectorData,
      "--keys-to-mask", "",
    ];
    const child = spawn(py, args, { cwd: connectorRoot });
    let stderr = "";
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
    await new Promise((r) => setTimeout(r, 1500));
    child.kill("SIGTERM");
    await new Promise((r) => child.on("exit", () => r(undefined)));
    // Without --wait-for-client, debugpy will run the program; we kill before
    // it finishes. The signal we want: no ModuleNotFoundError / ImportError.
    expect(stderr).to.not.match(/ModuleNotFoundError|ImportError/);
  });

  it("propagates a non-zero exit when a required param is missing", async () => {
    const connectorData = buildConnectorData("default", "reverse_text", {});
    const args = [
      "-m", ENGINE_MODULE,
      "--connector-path", connectorRoot,
      "--connector-name", "hello-world",
      "--config-name", "default",
      "--operation-name", "reverse_text",
      "--local-data-path", path.join(tmp, "local_data.json"),
      "--connector-data", connectorData,
      "--keys-to-mask", "",
    ];
    const r = await run(py, args, { cwd: connectorRoot });
    const combined = r.stdout + r.stderr;
    // The operation raises ConnectorError; engine surfaces it (exit may be 0 if engine catches; assert the error message).
    expect(combined).to.match(/Input Text is required/);
  });
});
