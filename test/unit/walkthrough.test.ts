import { expect } from "chai";
import { resetVscodeMock } from "../helpers";
import {
  WALKTHROUGH_FLAGS,
  WALKTHROUGH_ID,
  WalkthroughState,
  bindStoreToWalkthrough,
  openWalkthroughCommand,
  runCheckPython,
  runExportAndMark,
} from "../../src/walkthrough";
import { GateCanceled, PreflightResult, PythonPreflight } from "../../src/python/preflight";
import { Store } from "../../src/store";
import * as fs from "fs";
import * as path from "path";
import { makeTmpDir, rmrf, setWorkspaceRoot, makeConnectorDir } from "../helpers";

function makeMemento() {
  const m = new Map<string, unknown>();
  return {
    memento: {
      get: <T>(k: string, dflt?: T) => (m.has(k) ? (m.get(k) as T) : dflt) as T,
      update: async (k: string, v: unknown) => { if (v === undefined) m.delete(k); else m.set(k, v); },
      keys: () => Array.from(m.keys()),
    } as unknown as import("vscode").Memento,
    raw: m,
  };
}

describe("WalkthroughState", () => {
  beforeEach(() => resetVscodeMock());

  it("marking a flag persists and fires setContext", async () => {
    const { memento } = makeMemento();
    const w = new WalkthroughState(memento);
    expect(w.isMarked("fortisoar.walkthrough.hasRun")).to.equal(false);
    await w.mark("fortisoar.walkthrough.hasRun");
    expect(w.isMarked("fortisoar.walkthrough.hasRun")).to.equal(true);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const ctx = vscode._mocks.commands.executed.find(
      (e) => e.name === "setContext" && e.args[0] === "fortisoar.walkthrough.hasRun",
    );
    expect(ctx?.args[1]).to.equal(true);
  });

  it("marking is idempotent (no double setContext)", async () => {
    const { memento } = makeMemento();
    const w = new WalkthroughState(memento);
    await w.mark("fortisoar.walkthrough.pythonReady");
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const before = vscode._mocks.commands.executed.filter(
      (e) => e.name === "setContext" && e.args[0] === "fortisoar.walkthrough.pythonReady",
    ).length;
    await w.mark("fortisoar.walkthrough.pythonReady");
    const after = vscode._mocks.commands.executed.filter(
      (e) => e.name === "setContext" && e.args[0] === "fortisoar.walkthrough.pythonReady",
    ).length;
    expect(after).to.equal(before);
  });

  it("restore() re-applies setContext for every previously marked flag", async () => {
    const { memento } = makeMemento();
    const w1 = new WalkthroughState(memento);
    await w1.mark("fortisoar.walkthrough.hasConnector");
    await w1.mark("fortisoar.walkthrough.hasRun");

    // Simulate a reload — fresh state object backed by the same memento.
    resetVscodeMock();
    const w2 = new WalkthroughState(memento);
    await w2.restore();
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const flags = vscode._mocks.commands.executed
      .filter((e) => e.name === "setContext" && e.args[1] === true)
      .map((e) => e.args[0]);
    expect(flags).to.include.members([
      "fortisoar.walkthrough.hasConnector",
      "fortisoar.walkthrough.hasRun",
    ]);
    expect(flags).not.to.include("fortisoar.walkthrough.hasExported");
  });

  it("reset() clears every flag", async () => {
    const { memento } = makeMemento();
    const w = new WalkthroughState(memento);
    for (const f of WALKTHROUGH_FLAGS) await w.mark(f);
    await w.reset();
    for (const f of WALKTHROUGH_FLAGS) {
      expect(w.isMarked(f), f).to.equal(false);
    }
  });

  it("WALKTHROUGH_ID matches package.json publisher.name#walkthroughId", () => {
    const pkg = require("../../../package.json") as {
      publisher: string;
      name: string;
      contributes: { walkthroughs: Array<{ id: string }> };
    };
    const expected = `${pkg.publisher}.${pkg.name}#${pkg.contributes.walkthroughs[0].id}`;
    expect(WALKTHROUGH_ID).to.equal(expected);
  });

  it("openWalkthroughCommand invokes workbench.action.openWalkthrough with the matching id", async () => {
    await openWalkthroughCommand();
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const call = vscode._mocks.commands.executed.find(
      (e) => e.name === "workbench.action.openWalkthrough",
    );
    expect(call?.args[0]).to.equal(WALKTHROUGH_ID);
    expect(call?.args[1]).to.equal(false);
  });

  it("WALKTHROUGH_FLAGS list matches package.json walkthrough completionEvents", () => {
    // Read the package.json and assert each step's onContext flag is in the
    // typed flag list. Catches drift between code and walkthrough config.
    const pkg = require("../../../package.json") as {
      contributes: { walkthroughs: Array<{ steps: Array<{ completionEvents?: string[] }> }> };
    };
    const stepFlags = pkg.contributes.walkthroughs
      .flatMap((w) => w.steps)
      .flatMap((s) => s.completionEvents ?? [])
      .filter((e) => e.startsWith("onContext:fortisoar.walkthrough."))
      .map((e) => e.slice("onContext:".length));
    for (const flag of stepFlags) {
      expect(WALKTHROUGH_FLAGS as readonly string[]).to.include(flag);
    }
  });
});

describe("bindStoreToWalkthrough", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  function makeWalkthrough() {
    const m = new Map<string, unknown>();
    const memento = {
      get: <T>(k: string, dflt?: T) => (m.has(k) ? (m.get(k) as T) : dflt) as T,
      update: async (k: string, v: unknown) => { if (v === undefined) m.delete(k); else m.set(k, v); },
      keys: () => Array.from(m.keys()),
    } as unknown as import("vscode").Memento;
    return new WalkthroughState(memento);
  }

  it("marks hasConnector when the store transitions to non-empty", async () => {
    const store = new Store(); store.load();
    const w = makeWalkthrough();
    const sub = bindStoreToWalkthrough(store, w);
    expect(w.isMarked("fortisoar.walkthrough.hasConnector")).to.equal(false);
    store.upsert({ name: "alpha", version: "1.0", path: path.join(tmp, "alpha") });
    // onDidChange fires synchronously after upsert; mark is async but the
    // memento update lands before the next microtask.
    await new Promise((r) => setImmediate(r));
    expect(w.isMarked("fortisoar.walkthrough.hasConnector")).to.equal(true);
    sub.dispose();
  });

  it("does NOT mark when store changes but list is still empty (e.g. config-only saves)", async () => {
    const store = new Store(); store.load();
    const w = makeWalkthrough();
    const sub = bindStoreToWalkthrough(store, w);
    // Trigger onDidChange via setLastRun on a non-existent connector — store
    // emits but list() stays empty.
    store.setLastRun("nope", "ping");
    await new Promise((r) => setImmediate(r));
    expect(w.isMarked("fortisoar.walkthrough.hasConnector")).to.equal(false);
    sub.dispose();
  });
});

function makeWalkthroughState() {
  const m = new Map<string, unknown>();
  const memento = {
    get: <T>(k: string, dflt?: T) => (m.has(k) ? (m.get(k) as T) : dflt) as T,
    update: async (k: string, v: unknown) => { if (v === undefined) m.delete(k); else m.set(k, v); },
    keys: () => Array.from(m.keys()),
  } as unknown as import("vscode").Memento;
  return new WalkthroughState(memento);
}

describe("runCheckPython", () => {
  beforeEach(() => resetVscodeMock());

  it("marks pythonReady on success and returns the result", async () => {
    const w = makeWalkthroughState();
    const result: PreflightResult = { python: "/x/python", version: "3.11.0", source: "path" };
    const stub = { ensure: async () => result } as unknown as PythonPreflight;
    const got = await runCheckPython(stub, w);
    expect(got).to.equal(result);
    expect(w.isMarked("fortisoar.walkthrough.pythonReady")).to.equal(true);
  });

  it("returns undefined and does not mark on GateCanceled", async () => {
    const w = makeWalkthroughState();
    const stub = { ensure: async () => { throw new GateCanceled(); } } as unknown as PythonPreflight;
    const got = await runCheckPython(stub, w);
    expect(got).to.equal(undefined);
    expect(w.isMarked("fortisoar.walkthrough.pythonReady")).to.equal(false);
  });

  it("propagates non-Cancel errors and does not mark", async () => {
    const w = makeWalkthroughState();
    const stub = { ensure: async () => { throw new Error("boom"); } } as unknown as PythonPreflight;
    let err: Error | undefined;
    try { await runCheckPython(stub, w); } catch (e) { err = e as Error; }
    expect(err?.message).to.equal("boom");
    expect(w.isMarked("fortisoar.walkthrough.pythonReady")).to.equal(false);
  });
});

describe("runExportAndMark", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("marks hasExported when exportTarball returns a path", async () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "check_health" }, { operation: "ping" }],
    }, {
      "operations.py": "def ping(config, params): return True\n\noperation_map = {\n    \"ping\": ping,\n}\n",
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const w = makeWalkthroughState();
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    const out = path.join(tmp, "alpha-1.0.tgz");
    vscode._mocks.window.showSaveDialog.queue.push({ fsPath: out });
    vscode._mocks.window.showInformationMessage.queue.push(undefined);

    const result = await runExportAndMark(store, w, "alpha");
    expect(result).to.equal(out);
    expect(fs.existsSync(out)).to.equal(true);
    expect(w.isMarked("fortisoar.walkthrough.hasExported")).to.equal(true);
  });

  it("does NOT mark hasExported when the save-dialog is cancelled", async () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "check_health" }, { operation: "ping" }],
    }, {
      "operations.py": "def ping(config, params): return True\n\noperation_map = {\n    \"ping\": ping,\n}\n",
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0", path: dir });
    const w = makeWalkthroughState();
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    vscode._mocks.window.showSaveDialog.queue.push(undefined);

    const result = await runExportAndMark(store, w, "alpha");
    expect(result).to.equal(undefined);
    expect(w.isMarked("fortisoar.walkthrough.hasExported")).to.equal(false);
  });
});
