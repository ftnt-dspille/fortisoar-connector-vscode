import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "./store";
import { SecretStore } from "./secretStore";
import { ConnectorNode, ConnectorTreeProvider, OperationNode } from "./tree";
import { autoDiscover, importFromFolder, importFromTarball, removeConnector } from "./commands/import";
import { runOperation, runLast, checkHealth, runCheckHealthWithConfig, RunArgs } from "./commands/run";
import { newVersion } from "./commands/export";
import { configureConnector } from "./commands/config";
import { newConnectorCommand } from "./commands/newConnector";
import { addOperationCommand } from "./commands/addOperation";
import { installSampleCommand } from "./commands/installSample";
import { fieldKind } from "./commands/runForm";
import { VenvManager } from "./python/venv";
import { TestVenvManager } from "./python/testVenv";
import { ConnectorDepsManager } from "./python/connectorDeps";
import { PythonPreflight } from "./python/preflight";
import { initTestsCommand, runTestsCommand, TestMode } from "./commands/tests";
import { OperationsCodeLensProvider, watchOperationsForLens } from "./codelens/operationsLens";
import { attachDriftDiagnostics } from "./diagnostics/drift";
import {
  WalkthroughState,
  bindStoreToWalkthrough,
  openWalkthroughCommand,
  runCheckPython,
  runExportAndMark,
} from "./walkthrough";
import { InfoJson } from "./types";

export function activate(context: vscode.ExtensionContext): void {
  const store = new Store();
  store.load();

  // LogOutputChannel (created via the `{ log: true }` overload) auto-prefixes
  // timestamps + a level badge, gives users a built-in level filter, and is
  // a structural superset of OutputChannel so existing appendLine call sites
  // keep working unchanged.
  const output = vscode.window.createOutputChannel("FortiSOAR", { log: true });
  const secrets = new SecretStore(context.secrets, output);
  const venv = new VenvManager(context, output);
  const testVenv = new TestVenvManager(context, output);
  const deps = new ConnectorDepsManager(context, output);
  const preflight = new PythonPreflight(output);
  const walkthrough = new WalkthroughState(context.globalState);
  const tree = new ConnectorTreeProvider(store, secrets, preflight);
  const operationsLens = new OperationsCodeLensProvider(store);
  const runCtx = { store, secrets, venv, deps, preflight, walkthrough, output, context };

  context.subscriptions.push(
    output,
    preflight,
    vscode.commands.registerCommand("fortisoar.checkPython", async () => {
      const r = await runCheckPython(preflight, walkthrough);
      await tree.refreshPythonBanner();
      if (r) {
        vscode.window.showInformationMessage(
          `FortiSOAR: Python ${r.version} ready (${r.source}: ${r.python}).`,
        );
      }
    }),
    vscode.commands.registerCommand("fortisoar.openWalkthrough", openWalkthroughCommand),
    vscode.commands.registerCommand("fortisoar.resetPythonEnvironment", async () => {
      const choice = await vscode.window.showWarningMessage(
        "FortiSOAR: remove the managed Python environment? It will be recreated on the next run.",
        { modal: true },
        "Remove",
      );
      if (choice !== "Remove") return;
      await venv.reset();
      deps.invalidateAll();
      preflight.invalidate();
      await tree.refreshPythonBanner();
      vscode.window.showInformationMessage("FortiSOAR: managed Python environment removed.");
    }),
    vscode.window.registerTreeDataProvider("fortisoarConnectors", tree),
    vscode.languages.registerCodeLensProvider({ language: "python", scheme: "file" }, operationsLens),
    watchOperationsForLens(operationsLens, store),
    vscode.commands.registerCommand("fortisoar.refreshTree", async () => {
      store.load();
      await tree.refreshConfigReady();
      await tree.refreshPythonBanner();
      tree.refresh();
    }),
    vscode.commands.registerCommand("fortisoar.newConnector", async () => {
      await newConnectorCommand(store);
      await tree.refreshConfigReady();
      tree.refresh();
    }),
    vscode.commands.registerCommand("fortisoar.addOperation", async (arg: unknown) => {
      await addOperationCommand(store, connectorNameOf(arg));
      tree.refresh();
    }),
    vscode.commands.registerCommand("fortisoar.installSample", async () => {
      await installSampleCommand(context, store);
      await tree.refreshConfigReady();
      tree.refresh();
    }),
    vscode.commands.registerCommand("fortisoar.importFromFolder", () => importFromFolder(store)),
    vscode.commands.registerCommand("fortisoar.importFromTarball", () => importFromTarball(store)),
    vscode.commands.registerCommand("fortisoar.runOperation", (arg: unknown) =>
      runOperation(runCtx, normalizeRunArg(arg), false),
    ),
    vscode.commands.registerCommand("fortisoar.debugOperation", (arg: unknown) =>
      runOperation(runCtx, normalizeRunArg(arg), true),
    ),
    vscode.commands.registerCommand("fortisoar.runLast", () => runLast(runCtx)),
    vscode.commands.registerCommand("fortisoar.checkHealth", (arg: unknown) =>
      checkHealth(runCtx, connectorNameOf(arg)),
    ),
    vscode.commands.registerCommand("fortisoar.configureConnector", async (arg: unknown) => {
      await configureConnector(
        store,
        secrets,
        connectorNameOf(arg),
        (info, reg) => async (values) => {
          const result = await runCheckHealthWithConfig(runCtx, reg, info, values);
          if (!result) return { ok: false, reason: "Python preflight cancelled." };
          return { ok: result.ok, reason: result.reason };
        },
      );
      await tree.refreshConfigReady();
      await walkthrough.mark("fortisoar.walkthrough.hasConfigured");
    }),
    vscode.commands.registerCommand("fortisoar.exportTarball", (arg: unknown) =>
      runExportAndMark(store, walkthrough, connectorNameOf(arg), output),
    ),
    vscode.commands.registerCommand("fortisoar.newVersion", (arg: unknown) =>
      newVersion(store, connectorNameOf(arg)),
    ),
    vscode.commands.registerCommand("fortisoar.removeConnector", async (arg: unknown) => {
      const name = connectorNameOf(arg);
      if (name) {
        await removeConnector(store, secrets, name);
      }
    }),
    vscode.commands.registerCommand("fortisoar.initTests", (arg: unknown) =>
      initTestsCommand({ store }, connectorNameOf(arg)),
    ),
    vscode.commands.registerCommand("fortisoar.runTestsMocked", (arg: unknown) =>
      runTestsCommand({ store, secrets, testVenv, preflight, output, walkthrough }, connectorNameOf(arg), "mocked" as TestMode),
    ),
    vscode.commands.registerCommand("fortisoar.runTestsLive", (arg: unknown) =>
      runTestsCommand({ store, secrets, testVenv, preflight, output, walkthrough }, connectorNameOf(arg), "live" as TestMode),
    ),
    vscode.commands.registerCommand("fortisoar.debugTestsMocked", (arg: unknown) =>
      runTestsCommand({ store, secrets, testVenv, preflight, output, walkthrough }, connectorNameOf(arg), "mocked" as TestMode, true),
    ),
    vscode.commands.registerCommand("fortisoar.debugTestsLive", (arg: unknown) =>
      runTestsCommand({ store, secrets, testVenv, preflight, output, walkthrough }, connectorNameOf(arg), "live" as TestMode, true),
    ),
    vscode.commands.registerCommand("fortisoar.runOperationTests", (arg: unknown) => {
      const a = arg as { connectorName?: string; operationName?: string } | undefined;
      if (!a?.connectorName || !a.operationName) return;
      return runTestsCommand(
        { store, secrets, testVenv, preflight, output, walkthrough },
        a.connectorName,
        "mocked" as TestMode,
        { filter: a.operationName },
      );
    }),
    vscode.commands.registerCommand("fortisoar.resetTestEnvironment", async (arg: unknown) => {
      const name = connectorNameOf(arg);
      if (!name) {
        vscode.window.showErrorMessage("FortiSOAR: select a connector to reset its test environment.");
        return;
      }
      const choice = await vscode.window.showWarningMessage(
        `FortiSOAR: remove the test environment for ${name}? It will be recreated on the next test run.`,
        { modal: true },
        "Remove",
      );
      if (choice !== "Remove") return;
      await testVenv.reset(name);
      vscode.window.showInformationMessage(`FortiSOAR: test environment for ${name} removed.`);
    }),
    vscode.commands.registerCommand("fortisoar.revealInOS", (arg: unknown) => {
      const name = connectorNameOf(arg);
      const reg = name ? store.find(name) : undefined;
      if (reg) {
        return vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(reg.path));
      }
    }),
  );

  // Background: migrate legacy plaintext password fields, run auto-discover,
  // and compute config-readiness. Mark the tree ready once these settle so we
  // render a spinner placeholder instead of briefly flashing the empty-state
  // welcome screen during init.
  void (async () => {
    await maybeWarnMultiFolder(context);
    await migrateLegacyPasswordFields(store, secrets, output);
    // Activation backstop: if any of the init steps stall (slow disk, NFS,
    // hung Python probe), still flip the tree to ready after 10s with a
    // warning instead of leaving it on the "Loading…" placeholder forever.
    let timedOut = false;
    const initWork = (async () => {
      await autoDiscover(store);
      await tree.refreshConfigReady();
      await tree.refreshPythonBanner();
    })();
    const timeout = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), 10_000),
    );
    const race = await Promise.race([initWork.then(() => "ok" as const), timeout]);
    if (race === "timeout") {
      timedOut = true;
      output.appendLine("[activate] init exceeded 10s — flipping tree to ready; init still running.");
      void vscode.window.showWarningMessage(
        "FortiSOAR: initialization is taking longer than expected. The tree may be incomplete.",
        "Show Output",
      ).then((c) => { if (c === "Show Output") output.show(true); });
    }
    await walkthrough.restore();
    if (store.list().length > 0) {
      await walkthrough.mark("fortisoar.walkthrough.hasConnector");
    }
    await vscode.commands.executeCommand("setContext", "fortisoar.ready", true);
    tree.markReady();
    // Late-finish: if init eventually completes after the timeout, refresh
    // the tree so it reflects discovered connectors.
    if (timedOut) {
      void initWork.then(() => {
        tree.refresh();
        output.appendLine("[activate] init completed (post-timeout)");
      });
    }

    // First-time install: surface the walkthrough automatically when the
    // workspace has no connectors yet. Tracked in globalState so we don't
    // spam returning users.
    const SHOWN_KEY = "fortisoar.walkthroughAutoShown";
    if (!context.globalState.get<boolean>(SHOWN_KEY) && store.list().length === 0) {
      await context.globalState.update(SHOWN_KEY, true);
      await vscode.commands.executeCommand("fortisoar.openWalkthrough");
    }
  })();

  context.subscriptions.push(bindStoreToWalkthrough(store, walkthrough));
  context.subscriptions.push(attachDriftDiagnostics(store));
}

// Multi-root workspaces are silently unsupported in v1: Store reads/writes
// `.fortisoar/local_data.json` in workspaceFolders[0] only. Warn once per
// workspace fingerprint so users don't think folder #2 was scanned.
async function maybeWarnMultiFolder(context: vscode.ExtensionContext): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length < 2) return;
  const fingerprint = folders.map((f) => f.uri.fsPath).sort().join("|");
  const KEY = "fortisoar.multiFolderWarnedFor";
  if (context.globalState.get<string>(KEY) === fingerprint) return;
  await context.globalState.update(KEY, fingerprint);
  const primary = folders[0].name;
  void vscode.window.showWarningMessage(
    `FortiSOAR: multi-root workspace detected. Connectors are tracked only in the first folder ("${primary}"). Other folders are ignored in v1.`,
  );
}

// One-shot migration: any password-typed field still sitting in
// .fortisoar/local_data.json (from before SecretStorage support) is moved to
// the OS keychain and stripped from the JSON.
async function migrateLegacyPasswordFields(
  store: Store,
  secrets: SecretStore,
  output: vscode.OutputChannel,
): Promise<void> {
  for (const c of store.list()) {
    const cfg = store.getConfig(c.name);
    if (!cfg) continue;
    let info: InfoJson;
    try {
      const infoPath = path.join(c.path, "info.json");
      if (!fs.existsSync(infoPath)) continue;
      info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
    } catch {
      continue;
    }
    const pwNames = (info.configuration?.fields ?? [])
      .filter((f) => fieldKind(f) === "password")
      .map((f) => f.name);
    let migrated = 0;
    const updated = { ...cfg };
    for (const n of pwNames) {
      const v = updated[n];
      if (typeof v === "string" && v !== "") {
        await secrets.set(c.name, n, v);
        delete updated[n];
        migrated++;
      }
    }
    if (migrated > 0) {
      store.setConfig(c.name, updated);
      output.appendLine(
        `[migration] moved ${migrated} password field(s) for ${c.name} from local_data.json to SecretStorage`,
      );
    }
  }
}

function normalizeRunArg(arg: unknown): RunArgs | undefined {
  if (arg instanceof OperationNode) {
    return { connectorName: arg.connector.name, operationName: arg.operationName };
  }
  if (arg && typeof arg === "object" && "connectorName" in arg && "operationName" in arg) {
    return arg as RunArgs;
  }
  return undefined;
}

function connectorNameOf(arg: unknown): string | undefined {
  if (arg instanceof ConnectorNode) {
    return arg.connector.name;
  }
  if (arg && typeof arg === "object" && "connectorName" in arg) {
    return (arg as { connectorName: string }).connectorName;
  }
  return undefined;
}

export function deactivate(): void {
  /* nothing to clean up */
}
