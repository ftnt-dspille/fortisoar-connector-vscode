import * as vscode from "vscode";
import { Store } from "./store";
import { GateCanceled, PreflightResult, PythonPreflight } from "./python/preflight";
import { exportTarball } from "./commands/export";

// `<publisher>.<name>#<walkthroughId>`. Must match the publisher + name in
// package.json and the `id` of the contributed walkthrough.
export const WALKTHROUGH_ID = "fortisoar.fortisoar-connector#getStarted";

// One persisted bit per walkthrough step. Setting a flag both writes it to
// globalState (so it survives reloads) and exposes it as a `setContext` value
// the walkthrough's `onContext:<flag>` completionEvent can listen for.
export const WALKTHROUGH_FLAGS = [
  "fortisoar.walkthrough.pythonReady",
  "fortisoar.walkthrough.hasConnector",
  "fortisoar.walkthrough.hasConfigured",
  "fortisoar.walkthrough.hasRun",
  "fortisoar.walkthrough.hasDebugged",
  "fortisoar.walkthrough.hasTested",
  "fortisoar.walkthrough.hasExported",
] as const;

export type WalkthroughFlag = (typeof WALKTHROUGH_FLAGS)[number];

const FLAG_KEY_PREFIX = "fortisoar.walkthroughFlag.";

export class WalkthroughState {
  constructor(private readonly memento: vscode.Memento) {}

  isMarked(flag: WalkthroughFlag): boolean {
    return this.memento.get<boolean>(FLAG_KEY_PREFIX + flag) === true;
  }

  async mark(flag: WalkthroughFlag): Promise<void> {
    if (this.isMarked(flag)) return;
    await this.memento.update(FLAG_KEY_PREFIX + flag, true);
    await vscode.commands.executeCommand("setContext", flag, true);
  }

  // Re-apply persisted flags as context values on activation. Walkthrough
  // completion is per-globalState; without restoring, a reload would un-tick
  // every step until the user re-triggers each event.
  async restore(): Promise<void> {
    for (const f of WALKTHROUGH_FLAGS) {
      if (this.isMarked(f)) {
        await vscode.commands.executeCommand("setContext", f, true);
      }
    }
  }

  // Reset (testing / "Reopen walkthrough as fresh"). Not currently exposed.
  async reset(): Promise<void> {
    for (const f of WALKTHROUGH_FLAGS) {
      await this.memento.update(FLAG_KEY_PREFIX + f, undefined);
      await vscode.commands.executeCommand("setContext", f, false);
    }
  }
}

// Marks `hasConnector` whenever the store transitions from empty to non-empty.
// Sticky: removing all connectors does NOT un-mark — "you've done this once"
// is the right semantic for walkthrough completion.
export function bindStoreToWalkthrough(
  store: Store,
  walkthrough: WalkthroughState,
): vscode.Disposable {
  return store.onDidChange(() => {
    if (store.list().length > 0) {
      void walkthrough.mark("fortisoar.walkthrough.hasConnector");
    }
  });
}

// Runs preflight and, on success, marks `pythonReady`. Cancel is silent
// (returns undefined); other errors propagate.
export async function runCheckPython(
  preflight: PythonPreflight,
  walkthrough: WalkthroughState,
): Promise<PreflightResult | undefined> {
  try {
    const r = await preflight.ensure();
    await walkthrough.mark("fortisoar.walkthrough.pythonReady");
    return r;
  } catch (e) {
    if (e instanceof GateCanceled) return undefined;
    throw e;
  }
}

// Exports a tarball and marks `hasExported` only on success. The export path
// is forwarded so callers can show toasts / reveal-in-finder.
export async function runExportAndMark(
  store: Store,
  walkthrough: WalkthroughState,
  connectorName: string | undefined,
  output?: vscode.OutputChannel,
): Promise<string | undefined> {
  const result = await exportTarball(store, connectorName, output);
  if (result) await walkthrough.mark("fortisoar.walkthrough.hasExported");
  return result;
}

export async function openWalkthroughCommand(): Promise<void> {
  await vscode.commands.executeCommand(
    "workbench.action.openWalkthrough",
    WALKTHROUGH_ID,
    false,
  );
}
