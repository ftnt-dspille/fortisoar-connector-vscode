import { expect } from "chai";
import { ConnectorTreeProvider, ConnectorNode, OperationNode, PythonBannerNode } from "../../src/tree";
import { Store } from "../../src/store";
import { PreflightFailure } from "../../src/python/preflight";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";

interface FakePreflight {
  failure?: PreflightFailure;
  peekFailure: () => Promise<PreflightFailure | undefined>;
}
function fakePreflight(failure?: PreflightFailure): FakePreflight {
  const f: FakePreflight = {
    failure,
    peekFailure: async () => f.failure,
  };
  return f;
}

describe("ConnectorTreeProvider", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("shows a loading placeholder until markReady() is called", () => {
    const store = new Store(); store.load();
    const tree = new ConnectorTreeProvider(store);
    const before = tree.getChildren();
    expect(before).to.have.length(1);
    expect((before[0] as { label?: string }).label).to.match(/Loading/);
    tree.markReady();
    expect(tree.getChildren()).to.deep.equal([]);
  });

  it("lists registered connectors as ConnectorNodes", () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha",
      version: "1.0.0",
      label: "Alpha",
      operations: [{ operation: "ping" }],
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const tree = new ConnectorTreeProvider(store);
    tree.markReady();

    const roots = tree.getChildren();
    expect(roots).to.have.length(1);
    expect(roots[0]).to.be.instanceOf(ConnectorNode);
    expect((roots[0] as ConnectorNode).label).to.match(/Alpha/);
  });

  it("expands connector to operation children", () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha",
      version: "1.0.0",
      operations: [{ operation: "ping", title: "Ping" }, { operation: "lookup" }],
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const tree = new ConnectorTreeProvider(store);
    tree.markReady();

    const root = tree.getChildren()[0] as ConnectorNode;
    const ops = tree.getChildren(root);
    expect(ops).to.have.length(2);
    expect(ops[0]).to.be.instanceOf(OperationNode);
    expect((ops[0] as OperationNode).operationName).to.equal("ping");
  });

  it("connector with no operations renders a placeholder", () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0", operations: [] });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const tree = new ConnectorTreeProvider(store);
    tree.markReady();

    const root = tree.getChildren()[0] as ConnectorNode;
    const children = tree.getChildren(root);
    expect(children).to.have.length(1);
    expect((children[0] as any).label).to.match(/No operations/);
  });

  it("prepends a Python banner when preflight reports a failure", async () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0", operations: [] });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const pre = fakePreflight({ kind: "not-found", tried: ["python3"] });
    const tree = new ConnectorTreeProvider(store, undefined, pre as any);
    tree.markReady();
    await tree.refreshPythonBanner();

    const roots = tree.getChildren();
    expect(roots[0]).to.be.instanceOf(PythonBannerNode);
    expect((roots[0] as PythonBannerNode).command?.command).to.equal("fortisoar.checkPython");
    expect(roots[1]).to.be.instanceOf(ConnectorNode);
  });

  it("hides the banner when preflight reports no failure", async () => {
    const store = new Store(); store.load();
    const pre = fakePreflight(undefined);
    const tree = new ConnectorTreeProvider(store, undefined, pre as any);
    tree.markReady();
    await tree.refreshPythonBanner();
    expect(tree.getChildren()).to.deep.equal([]);
  });

  it("clears the banner once preflight transitions to OK", async () => {
    const store = new Store(); store.load();
    const pre = fakePreflight({ kind: "too-old", python: "/x", version: "3.7.0" });
    const tree = new ConnectorTreeProvider(store, undefined, pre as any);
    tree.markReady();
    await tree.refreshPythonBanner();
    expect(tree.getChildren()[0]).to.be.instanceOf(PythonBannerNode);

    pre.failure = undefined;
    await tree.refreshPythonBanner();
    expect(tree.getChildren()).to.deep.equal([]);
  });

  it("refreshes when the store changes", (done) => {
    const store = new Store(); store.load();
    const tree = new ConnectorTreeProvider(store);
    tree.onDidChangeTreeData(() => done());
    store.upsert({ name: "x", version: "1", path: "/p" });
  });
});
