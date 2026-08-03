import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as sinon from "sinon";
import * as vscode from "vscode";

const COMMANDS = [
  "fortisoar.importFromFolder",
  "fortisoar.importFromTarball",
  "fortisoar.runOperation",
  "fortisoar.debugOperation",
  "fortisoar.runLast",
  "fortisoar.configureConnector",
  "fortisoar.exportTarball",
  "fortisoar.newVersion",
  "fortisoar.removeConnector",
  "fortisoar.revealInOS",
  "fortisoar.refreshTree",
  "fortisoar.checkHealth",
];

interface LocalDataShape {
  connectors: Array<{ name: string; version: string; path: string }>;
}

const workspace = process.env.FORTISOAR_ITEST_WORKSPACE;
const localDataPath = workspace ? path.join(workspace, ".fortisoar", "local_data.json") : undefined;

function readLocalData(): LocalDataShape {
  return JSON.parse(fs.readFileSync(localDataPath!, "utf8")) as LocalDataShape;
}

let seededConnector: { name: string; version: string; path: string } | undefined;

function reseed(): void {
  if (!seededConnector || !localDataPath) {
    return;
  }
  fs.writeFileSync(
    localDataPath,
    JSON.stringify({ connectors: [seededConnector] }, null, 2),
  );
}

async function activateExtension(): Promise<void> {
  const ext = vscode.extensions.getExtension("fortisoar.fortisoar-connector");
  expect(ext, "extension manifest not loaded").to.exist;
  if (!ext!.isActive) {
    await ext!.activate();
  }
}

describe("Extension activation (integration)", function () {
  this.timeout(120000);

  it("activates and registers all contributed commands", async () => {
    await activateExtension();
    const all = await vscode.commands.getCommands(true);
    for (const cmd of COMMANDS) {
      expect(all, `missing command ${cmd}`).to.include(cmd);
    }
  });

  it("contributes the FortiSOAR Connectors tree view", async () => {
    const ext = vscode.extensions.getExtension("fortisoar.fortisoar-connector");
    // The view lives in its own `fortisoar` view container, not in `explorer` --
    // scan every container so moving it between containers doesn't false-fail.
    const views = (ext?.packageJSON?.contributes?.views ?? {}) as Record<string, Array<{ id: string }>>;
    const found = Object.values(views).some((items) =>
      items.some((v) => v.id === "fortisoarConnectors"),
    );
    expect(found).to.equal(true);
  });
});

describe("Command flows (integration)", function () {
  this.timeout(60000);

  before(async function () {
    if (!workspace || !localDataPath || !fs.existsSync(localDataPath)) {
      this.skip();
    }
    seededConnector = readLocalData().connectors[0];
    expect(seededConnector, "runner did not pre-seed local_data.json").to.exist;
    await activateExtension();
    // Force a Store.load() now that we know the workspace is wired up.
    await vscode.commands.executeCommand("fortisoar.refreshTree");
  });

  let sandbox: sinon.SinonSandbox;
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    reseed();
    // refreshTree picks up the re-seeded local_data.json.
    return vscode.commands.executeCommand("fortisoar.refreshTree");
  });
  afterEach(() => sandbox.restore());

  it("loads pre-seeded connector and removes it via command", async () => {
    const before = readLocalData();
    expect(before.connectors).to.have.length(1);
    const name = before.connectors[0].name;

    await vscode.commands.executeCommand("fortisoar.removeConnector", { connectorName: name });

    expect(readLocalData().connectors).to.deep.equal([]);
  });

  it("imports a connector from a tarball via showOpenDialog stubs", async () => {
    // Strip the seeded entry so we observe import re-adding it.
    fs.writeFileSync(localDataPath!, JSON.stringify({ connectors: [] }, null, 2));
    await vscode.commands.executeCommand("fortisoar.refreshTree");
    expect(readLocalData().connectors).to.have.length(0);

    // Build a tgz from a copy of the seeded connector with a different
    // info.name so the import lands at <workspace>/<imported-name> and does
    // NOT collide with the seeded fixture (which subsequent tests reuse).
    const importName = "hello-world-imp";
    const stagingSource = fs.mkdtempSync(path.join(workspace!, "import-source-"));
    const tar = await import("tar");
    for (const entry of fs.readdirSync(seededConnector!.path)) {
      const src = path.join(seededConnector!.path, entry);
      const dst = path.join(stagingSource, entry);
      if (fs.statSync(src).isDirectory()) {
        fs.cpSync(src, dst, { recursive: true });
      } else {
        fs.copyFileSync(src, dst);
      }
    }
    const stagedInfoPath = path.join(stagingSource, "info.json");
    const stagedInfo = JSON.parse(fs.readFileSync(stagedInfoPath, "utf8")) as { name: string };
    stagedInfo.name = importName;
    fs.writeFileSync(stagedInfoPath, JSON.stringify(stagedInfo, null, 2));
    const tgzPath = path.join(workspace!, "hello-world-roundtrip.tgz");
    const entries = fs.readdirSync(stagingSource);
    await tar.c({ gzip: true, file: tgzPath, cwd: stagingSource, portable: true }, entries);

    // With a workspace open, importFromTarball skips the "extract into"
    // dialog and lands the connector at <workspace>/<info.name>.
    const stub = sandbox.stub(vscode.window, "showOpenDialog");
    stub.onCall(0).resolves([vscode.Uri.file(tgzPath)]);

    await vscode.commands.executeCommand("fortisoar.importFromTarball");

    const after = readLocalData();
    expect(after.connectors).to.have.length(1);
    expect(after.connectors[0].name).to.equal(importName);
    expect(after.connectors[0].path).to.equal(path.join(workspace!, importName));
    expect(fs.existsSync(path.join(after.connectors[0].path, "info.json"))).to.equal(true);
  });

  it("exports a tarball via showSaveDialog stub", async () => {
    const outDir = fs.mkdtempSync(path.join(workspace!, "export-target-"));
    const outFile = path.join(outDir, "exported.tgz");

    // The hello-world fixture ships no icon files, so validateConnectorForExport
    // returns two `icons.*` warnings and presentExportIssues opens a QuickPick
    // before the save dialog. Leaving it unstubbed hangs the whole test until
    // mocha's timeout -- a real QuickPick never resolves in a headless host.
    sandbox.stub(vscode.window, "showQuickPick").resolves(undefined as never);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Export Anyway" as never);
    sandbox.stub(vscode.window, "showSaveDialog").resolves(vscode.Uri.file(outFile));
    // Suppress the post-export "Reveal in Finder" prompt -- it returns undefined → no-op.
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.exportTarball", {
      connectorName: seededConnector!.name,
    });

    expect(fs.existsSync(outFile), "exported tgz not produced").to.equal(true);
    expect(fs.statSync(outFile).size).to.be.greaterThan(0);
  });

  it("creates a new version via showInputBox stub", async () => {
    sandbox.stub(vscode.window, "showInputBox").resolves("9.9.9");
    sandbox.stub(vscode.window, "showInformationMessage").resolves(undefined);

    await vscode.commands.executeCommand("fortisoar.newVersion", {
      connectorName: seededConnector!.name,
    });

    const after = readLocalData();
    // Either two entries (old + new) or upserted single -- assert the new version was registered.
    const created = after.connectors.find((c) => c.version === "9.9.9");
    expect(created, "new version not registered in local_data").to.exist;
    expect(fs.existsSync(path.join(created!.path, "info.json"))).to.equal(true);
    const info = JSON.parse(fs.readFileSync(path.join(created!.path, "info.json"), "utf8")) as {
      version: string;
    };
    expect(info.version).to.equal("9.9.9");
  });
});

// Stubs vscode.window.createWebviewPanel so runOperation's param-collection step
// resolves immediately with a synthetic submission. Returns helpers to fire the
// "submit" message after the panel is created. We can't drive a real webview
// from a headless integration runner, so this is the cleanest substitute.
function fakeWebviewPanel(): {
  panel: vscode.WebviewPanel;
  fire: (msg: unknown) => void;
} {
  const messageListeners: Array<(m: unknown) => void> = [];
  const disposeListeners: Array<() => void> = [];
  const webview = {
    html: "",
    cspSource: "",
    options: {},
    asWebviewUri: (u: vscode.Uri) => u,
    onDidReceiveMessage: (cb: (m: unknown) => void) => {
      messageListeners.push(cb);
      return { dispose: () => undefined };
    },
    postMessage: async () => true,
  } as unknown as vscode.Webview;
  const panel: vscode.WebviewPanel = {
    webview,
    title: "test",
    viewType: "test",
    visible: true,
    active: true,
    viewColumn: vscode.ViewColumn.Active,
    options: { retainContextWhenHidden: false, enableFindWidget: false },
    onDidDispose: (cb: () => void) => {
      disposeListeners.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeViewState: () => ({ dispose: () => undefined }),
    reveal: () => undefined,
    dispose: () => disposeListeners.forEach((d) => d()),
  } as unknown as vscode.WebviewPanel;
  return { panel, fire: (m) => messageListeners.forEach((l) => l(m)) };
}

describe("Debug launch (integration)", function () {
  this.timeout(120000);

  let sandbox: sinon.SinonSandbox;

  before(async function () {
    if (!workspace || !localDataPath || !fs.existsSync(localDataPath)) {
      this.skip();
    }
    // Don't overwrite seededConnector if Command flows already captured the
    // original 1.0.1 entry -- by now local_data may also contain the 9.9.9
    // version that newVersion created, and connectors[0] could be that one,
    // whose generated folder name breaks the engine's module import.
    if (!seededConnector) {
      seededConnector = readLocalData().connectors[0];
    }
    await activateExtension();
    await vscode.commands.executeCommand("fortisoar.refreshTree");
  });
  beforeEach(() => {
    sandbox = sinon.createSandbox();
    reseed();
    return vscode.commands.executeCommand("fortisoar.refreshTree");
  });
  afterEach(async () => {
    sandbox.restore();
    // Best-effort cleanup so leftover sessions don't bleed into the next test.
    // Swallow errors -- the session may already be tearing down (terminated
    // event fired) and the stop command throws "Canceled" in that window.
    if (vscode.debug.activeDebugSession) {
      try {
        await vscode.commands.executeCommand("workbench.action.debug.stop");
      } catch {
        // ignore
      }
    }
  });

  // Layer 1: capture-the-config. Stubs both the webview (param collection) and
  // vscode.debug.startDebugging so the test can inspect exactly what we hand to
  // the debug API. Catches typos in the DebugConfiguration shape -- e.g. wrong
  // `type`, missing `module`, mis-sliced argv. Does NOT catch problems on the
  // VSCode/debugpy side that only surface when the API is called for real.
  it("debug → builds a DebugConfiguration with the expected shape", async () => {
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    // Hello-world declares configuration.fields, so runOperation would block on
    // the "configure now / run anyway" warning. Bypass it by clicking "Run Anyway".
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
    const startStub = sandbox.stub(vscode.debug, "startDebugging").resolves(true);
    // Webview submission has to land after runOperation's onDidReceiveMessage
    // hookup. setImmediate is enough -- runOperation awaits it on the same tick.
    setImmediate(() => fake.fire({ type: "submit", params: { name: "World" }, debug: true }));

    const op = "say_hello";
    await vscode.commands.executeCommand("fortisoar.debugOperation", {
      connectorName: seededConnector!.name,
      operationName: op,
    });

    expect(startStub.calledOnce, "vscode.debug.startDebugging not invoked").to.equal(true);
    const cfg = startStub.firstCall.args[1] as vscode.DebugConfiguration;
    expect(cfg.type).to.equal("debugpy");
    expect(cfg.request).to.equal("launch");
    expect(cfg.module).to.equal("connectors.scripts.execute_operation");
    expect(typeof cfg.python).to.equal("string");
    expect(fs.existsSync(cfg.python as string), "venv python path does not exist on disk").to.equal(true);
    const args = cfg.args as string[];
    expect(args).to.include("--operation-name");
    expect(args[args.indexOf("--operation-name") + 1]).to.equal(op);
    expect(args).to.include("--connector-data");
    expect(args).to.include("--connector-path");
    expect(args).to.include("--keys-to-mask");
    expect(cfg.justMyCode).to.equal(false);
  });

  // Layer 2: end-to-end smoke. Calls vscode.debug.startDebugging for real and
  // races onDidStartDebugSession against onDidTerminateDebugSession. The "Debug
  // Stopped → Open launch.json" popup the user just hit is exactly: terminate
  // fires within ~500ms of (or before) start. This test would have caught it.
  // Caveat: still doesn't validate that breakpoints work or that the debugger
  // can step -- only that a session lifecycle starts cleanly.
  it("debug → session starts and runs (no immediate Debug Stopped)", async () => {
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
    setImmediate(() => fake.fire({ type: "submit", params: { name: "World" }, debug: true }));

    let startedAt = 0;
    let terminatedTooFast = false;
    const sessionDone = new Promise<void>((resolve) => {
      const start = vscode.debug.onDidStartDebugSession((s) => {
        if (s.name.startsWith("FortiSOAR:")) startedAt = Date.now();
      });
      const term = vscode.debug.onDidTerminateDebugSession((s) => {
        if (!s.name.startsWith("FortiSOAR:")) return;
        if (startedAt === 0 || Date.now() - startedAt < 500) {
          terminatedTooFast = true;
        }
        start.dispose();
        term.dispose();
        resolve();
      });
      // Cap the wait -- if neither event fires within 30s, fail loudly.
      setTimeout(() => {
        start.dispose();
        term.dispose();
        resolve();
      }, 30000);
    });

    await vscode.commands.executeCommand("fortisoar.debugOperation", {
      connectorName: seededConnector!.name,
      operationName: "say_hello",
    });
    await sessionDone;

    expect(startedAt, "debug session never started -- usually means debug type 'debugpy' was rejected (ms-python.debugpy missing or disabled?) or the launch config was malformed").to.be.greaterThan(0);
    expect(terminatedTooFast, "debug session terminated within 500ms -- this is the 'Debug Stopped → Open launch.json' symptom; the engine likely failed to import or the venv is broken").to.equal(false);
  });

  // Layer 3: real breakpoint hit. Sets a SourceBreakpoint inside the
  // hello-world `say_hello` operation, runs the debugger end-to-end, and uses a
  // DebugAdapterTracker to observe the DAP `stopped` event. While paused we
  // evaluate `message` and `params.get('name')` via the `evaluate` request, then
  // issue `continue`, then wait for `terminated`. Asserts: the debugger really
  // paused at our line, the connector computed `Hello, World!`, and the session
  // resumed and exited cleanly. This catches breakage in venv/debugpy/justMyCode
  // wiring that the lifecycle-only test misses.
  it("debug → pauses at breakpoint, evaluates connector state, continues, result matches", async function () {
    this.timeout(60000);
    const fake = fakeWebviewPanel();
    sandbox.stub(vscode.window, "createWebviewPanel").returns(fake.panel);
    sandbox.stub(vscode.window, "showWarningMessage").resolves("Run Anyway" as never);
    setImmediate(() => fake.fire({ type: "submit", params: { name: "World" }, debug: true }));

    const opsPath = path.join(seededConnector!.path, "operations.py");
    expect(fs.existsSync(opsPath), `operations.py missing at ${opsPath}`).to.equal(true);
    const opsLines = fs.readFileSync(opsPath, "utf8").split("\n");
    // Break on the `logger.debug(...)` line -- `message` has already been
    // assigned above, so we can evaluate it from the paused frame.
    const bpLineIdx = opsLines.findIndex((l) => l.includes('logger.debug(f"message:{message}'));
    expect(bpLineIdx, "could not locate logger.debug line in operations.py").to.be.greaterThan(-1);
    const bp = new vscode.SourceBreakpoint(
      new vscode.Location(vscode.Uri.file(opsPath), new vscode.Position(bpLineIdx, 0)),
      true,
    );
    vscode.debug.addBreakpoints([bp]);

    let stoppedThreadId: number | undefined;
    let evaluatedMessage: string | undefined;
    let evaluatedName: string | undefined;
    let evalError: unknown;
    let trackerReg: vscode.Disposable | undefined;

    const done = new Promise<void>((resolve) => {
      trackerReg = vscode.debug.registerDebugAdapterTrackerFactory("debugpy", {
        createDebugAdapterTracker(session: vscode.DebugSession) {
          if (!session.name.startsWith("FortiSOAR:")) return undefined;
          return {
            async onDidSendMessage(m: { type?: string; event?: string; body?: { reason?: string; threadId?: number } }) {
              if (m.type === "event" && m.event === "stopped" && m.body?.reason === "breakpoint") {
                stoppedThreadId = m.body.threadId;
                try {
                  const st = await session.customRequest("stackTrace", { threadId: stoppedThreadId, levels: 1 });
                  const frameId = st.stackFrames[0].id;
                  const msg = await session.customRequest("evaluate", { expression: "message", frameId, context: "watch" });
                  evaluatedMessage = msg.result;
                  const nm = await session.customRequest("evaluate", { expression: "params.get('name')", frameId, context: "watch" });
                  evaluatedName = nm.result;
                  await session.customRequest("continue", { threadId: stoppedThreadId });
                } catch (e) {
                  evalError = e;
                }
              }
              if (m.type === "event" && m.event === "terminated") {
                resolve();
              }
            },
          };
        },
      });
      setTimeout(resolve, 45000);
    });

    try {
      await vscode.commands.executeCommand("fortisoar.debugOperation", {
        connectorName: seededConnector!.name,
        operationName: "say_hello",
      });
      await done;
    } finally {
      trackerReg?.dispose();
      vscode.debug.removeBreakpoints([bp]);
    }

    if (evalError) throw evalError;
    expect(stoppedThreadId, "debugger never paused at the breakpoint inside say_hello").to.be.a("number");
    // debugpy returns the string with surrounding quotes in its repr.
    expect(evaluatedMessage, "could not read `message` while paused").to.match(/Hello, World!/);
    expect(evaluatedName, "could not read `params.get('name')` while paused").to.match(/World/);
  });
});

// ─── Coverage gaps still not exercised by integration tests ───────────────────
// 1. Breakpoint hit / step-through -- would require addBreakpoints + waiting for
//    onDidChangeActiveStackItem, then continuing. Brittle in headless runners.
// 2. The webview UI itself (Run/Debug/Cancel button clicks, password placeholder
//    rendering, JSON validation) -- covered by unit tests against the rendered
//    HTML; we don't load it in a real browser.
// 3. SecretStorage round-trip in the configure form -- the form is webview-driven
//    and we stub the panel. Adding a "configure → save → re-open and assert
//    placeholder" test would need fakeWebviewPanel hooks in config.ts too.
// 4. The auto-discover prompt on workspace open -- the runner pre-seeds
//    local_data.json so auto-discover sees zero candidates. Add a separate
//    workspace fixture if you want to cover it.
// 5. The "needs configuration" warning on the tree -- TreeDataProvider state
//    isn't directly inspectable from integration tests without a public hook.
