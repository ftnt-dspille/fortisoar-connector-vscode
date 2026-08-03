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

// The tarball fixture lives in a sibling checkout that only exists on a dev
// machine. `resources/sample-connectors/hello-world` ships in this repo and is
// the same connector (same name, version, and say_hello/add_numbers/
// reverse_text operations), so CI falls back to it rather than skipping the
// whole integration suite.
function bundledSample(): string {
  return path.resolve(__dirname, "..", "..", "..", "resources", "sample-connectors", "hello-world");
}

function prepareWorkspace(): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "fortisoar-itest-ws-"));
  const extractDir = path.join(ws, "hello-world");
  fs.mkdirSync(extractDir, { recursive: true });

  const tgz = fixtureTgz();
  let connectorRoot = extractDir;
  if (fs.existsSync(tgz)) {
    tar.x({ file: tgz, cwd: extractDir, sync: true });
    // Some tarballs nest a single top-level dir -- flatten if so.
    const entries = fs.readdirSync(extractDir);
    if (entries.length === 1) {
      const inner = path.join(extractDir, entries[0]);
      if (fs.statSync(inner).isDirectory() && fs.existsSync(path.join(inner, "info.json"))) {
        connectorRoot = inner;
      }
    }
  } else {
    const sample = bundledSample();
    if (!fs.existsSync(path.join(sample, "info.json"))) {
      throw new Error(`no fixture: neither ${tgz} nor the bundled sample at ${sample}`);
    }
    console.log(`fixture tarball not found -- using bundled sample at ${sample}`);
    fs.cpSync(sample, extractDir, { recursive: true });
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
      extensionTestsEnv: {
        FORTISOAR_ITEST_WORKSPACE: workspace,
        ...(process.env.FORTISOAR_ITEST_GREP
          ? { FORTISOAR_ITEST_GREP: process.env.FORTISOAR_ITEST_GREP }
          : {}),
      },
    });
  } catch (err) {
    console.error("Integration tests failed:", err);
    process.exit(1);
  } finally {
    // FORTISOAR_ITEST_KEEP_WS keeps the scratch workspace so a failing run can
    // be inspected (or its pytest re-run) by hand afterwards.
    if (process.env.FORTISOAR_ITEST_KEEP_WS) {
      console.log(`Workspace kept at: ${workspace}`);
    } else if (workspace && fs.existsSync(workspace)) {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }
}

void main();
