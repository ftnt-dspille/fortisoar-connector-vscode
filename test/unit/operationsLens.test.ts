import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  OperationsCodeLensProvider,
  isOperationsFile,
  resolveConnectorForFile,
} from "../../src/codelens/operationsLens";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";
import { scaffoldTests } from "../../src/commands/tests";

const OPS_PY = [
  "def check_health(config): return True",
  "",
  "def get_item(config, params):",
  "    return {}",
  "",
  "def list_items(config, params):",
  "    return []",
  "",
  "operation_map = {",
  "    \"check_health\": check_health,",
  "    \"get_item\": get_item,",
  "    \"list_items\": list_items,",
  "}",
  "",
].join("\n");

function fakeDoc(uriPath: string, text: string): any {
  return {
    languageId: "python",
    uri: { fsPath: uriPath },
    getText: () => text,
  };
}

describe("operationsLens — resolveConnectorForFile", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("returns the connector whose path contains the file", () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const found = resolveConnectorForFile(store, path.join(dir, "operations.py"));
    expect(found?.name).to.equal("alpha");
  });

  it("returns undefined for files outside any registered connector", () => {
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: path.join(tmp, "alpha") });
    const found = resolveConnectorForFile(store, path.join(tmp, "elsewhere", "x.py"));
    expect(found).to.equal(undefined);
  });

  it("prefers the deepest matching connector when nested", () => {
    const outer = path.join(tmp, "outer"); fs.mkdirSync(outer);
    const inner = path.join(outer, "inner"); fs.mkdirSync(inner);
    const store = new Store(); store.load();
    store.upsert({ name: "outer", version: "1.0.0", path: outer });
    store.upsert({ name: "inner", version: "1.0.0", path: inner });
    const found = resolveConnectorForFile(store, path.join(inner, "operations.py"));
    expect(found?.name).to.equal("inner");
  });
});

describe("operationsLens — isOperationsFile", () => {
  it("only matches the connector's top-level operations.py", () => {
    const c = { name: "x", version: "1", path: "/p/x" };
    expect(isOperationsFile(c, "/p/x/operations.py")).to.equal(true);
    expect(isOperationsFile(c, "/p/x/sub/operations.py")).to.equal(false);
    expect(isOperationsFile(c, "/p/x/connector.py")).to.equal(false);
  });
});

describe("operationsLens — provideCodeLenses", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("emits Run + Debug lenses per operation, no Test lens when scaffold absent", () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" }, { "operations.py": OPS_PY });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });

    const provider = new OperationsCodeLensProvider(store);
    const lenses = provider.provideCodeLenses(fakeDoc(path.join(dir, "operations.py"), OPS_PY)) as any[];
    // 3 ops in operation_map × 2 lenses each (Run + Debug, no Test).
    expect(lenses).to.have.length(6);
    const titles = lenses.map((l) => l.command.title);
    expect(titles.filter((t) => t === "▶ Run")).to.have.length(3);
    expect(titles.filter((t) => t === "🐞 Debug")).to.have.length(3);
    expect(titles.filter((t) => t === "🧪 Test")).to.have.length(0);
  });

  it("adds the Test lens when a tests scaffold exists", () => {
    const dir = makeConnectorDir(
      tmp,
      {
        name: "alpha",
        version: "1.0.0",
        configuration: { fields: [{ name: "server_url", title: "Server URL", type: "text", required: true }] },
      },
      { "operations.py": OPS_PY },
    );
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    scaffoldTests({
      connectorPath: dir,
      connectorFolderName: "alpha",
      info: JSON.parse(fs.readFileSync(path.join(dir, "info.json"), "utf8")),
      framework: "pytest",
    });

    const provider = new OperationsCodeLensProvider(store);
    const lenses = provider.provideCodeLenses(fakeDoc(path.join(dir, "operations.py"), OPS_PY)) as any[];
    // 3 ops × 3 lenses (Run + Debug + Test).
    expect(lenses).to.have.length(9);
    const testLens = lenses.find((l) => l.command.title === "🧪 Test");
    expect(testLens.command.command).to.equal("fortisoar.runOperationTests");
  });

  it("returns no lenses for non-operations.py files", () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" }, { "operations.py": OPS_PY, "connector.py": "" });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });

    const provider = new OperationsCodeLensProvider(store);
    const lenses = provider.provideCodeLenses(fakeDoc(path.join(dir, "connector.py"), "")) as any[];
    expect(lenses).to.deep.equal([]);
  });

  it("returns no lenses for operations.py outside any registered connector", () => {
    const store = new Store(); store.load();
    const provider = new OperationsCodeLensProvider(store);
    const lenses = provider.provideCodeLenses(fakeDoc(path.join(tmp, "stray", "operations.py"), OPS_PY)) as any[];
    expect(lenses).to.deep.equal([]);
  });

  it("skips operations whose handler isn't a top-level def in this file", () => {
    const src = [
      "import other",
      "operation_map = {",
      "    \"a\": other.handler,",
      "}",
    ].join("\n");
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1.0.0" }, { "operations.py": src });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });
    const provider = new OperationsCodeLensProvider(store);
    const lenses = provider.provideCodeLenses(fakeDoc(path.join(dir, "operations.py"), src)) as any[];
    expect(lenses).to.deep.equal([]);
  });
});
