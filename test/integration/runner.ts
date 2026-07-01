import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as tar from "tar";
import {
  downloadAndUnzipVSCode,
  resolveCliArgsFromVSCodeExecutablePath,
  runTests,
} from "@vscode/test-electron";

function fixtureTgz(): string {
  return path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "connector-pycharm-plugin-release.3.0.0",
    "src",
    "test",
    "resources",
    "fixtures",
    "connectors",
    "hello-world-1.0.1.tgz",
  );
}

function prepareWorkspace(): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "fortisoar-itest-ws-"));
  const tgz = fixtureTgz();
  if (!fs.existsSync(tgz)) {
    throw new Error(`fixture missing: ${tgz}`);
  }
  // Extract hello-world into the workspace so a real connector folder exists.
  const extractDir = path.join(ws, "hello-world");
  fs.mkdirSync(extractDir, { recursive: true });
  tar.x({ file: tgz, cwd: extractDir, sync: true });
  // Some tarballs nest a single top-level dir — flatten if so.
  const entries = fs.readdirSync(extractDir);
  let connectorRoot = extractDir;
  if (entries.length === 1) {
    const inner = path.join(extractDir, entries[0]);
    if (fs.statSync(inner).isDirectory() && fs.existsSync(path.join(inner, "info.json"))) {
      connectorRoot = inner;
    }
  }
  // Pre-seed local_data.json with the connector registered. The activated
  // extension will load this on Store.load() and the refreshTree command.
  const fortisoarDir = path.join(ws, ".fortisoar");
  fs.mkdirSync(fortisoarDir, { recursive: true });
  const info = JSON.parse(fs.readFileSync(path.join(connectorRoot, "info.json"), "utf8")) as {
    name: string;
    version: string;
  };
  fs.writeFileSync(
    path.join(fortisoarDir, "local_data.json"),
    JSON.stringify({ connectors: [{ name: info.name, version: info.version, path: connectorRoot }] }, null, 2),
  );
  return ws;
}

async function main(): Promise<void> {
  let workspace: string | undefined;
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, "..", "..", "..");
    const extensionTestsPath = path.resolve(__dirname, "index.js");

    const vscodeExecutablePath = await downloadAndUnzipVSCode();
    const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath);
    // ms-python.python provides interpreter selection; ms-python.debugpy provides
    // the "debugpy" debug type used by fortisoar.debugOperation. Both are required
    // for the debug-launch integration test to start a session at all.
    for (const ext of ["ms-python.python", "ms-python.debugpy"]) {
      const install = spawnSync(
        cli,
        [...cliArgs, "--install-extension", ext, "--force"],
        { encoding: "utf8", stdio: "inherit" },
      );
      if (install.status !== 0) {
        throw new Error(`Failed to install ${ext} (exit ${install.status})`);
      }
    }

    workspace = prepareWorkspace();

    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [workspace],
      extensionTestsEnv: { FORTISOAR_ITEST_WORKSPACE: workspace },
    });
  } catch (err) {
    console.error("Integration tests failed:", err);
    process.exit(1);
  } finally {
    if (workspace && fs.existsSync(workspace)) {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }
}

void main();
