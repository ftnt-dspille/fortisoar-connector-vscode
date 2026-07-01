import { expect } from "chai";
import * as path from "path";
import { coerce, buildConnectorData, resolveTarget } from "../../src/commands/run";
import { Store } from "../../src/store";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock, makeConnectorDir } from "../helpers";

describe("Run — coerce", () => {
  it("checkbox/boolean coerces truthy strings", () => {
    expect(coerce("true", "checkbox")).to.equal(true);
    expect(coerce("yes", "boolean")).to.equal(true);
    expect(coerce("1", "checkbox")).to.equal(true);
    expect(coerce("no", "checkbox")).to.equal(false);
    expect(coerce("false", "boolean")).to.equal(false);
  });

  it("integer/number coerces", () => {
    expect(coerce("42", "integer")).to.equal(42);
    expect(coerce("3.14", "number")).to.equal(3.14);
    expect(coerce("nan-ish", "integer")).to.equal("nan-ish");
  });

  it("json/object/array parse", () => {
    expect(coerce('{"a":1}', "json")).to.deep.equal({ a: 1 });
    expect(coerce("[1,2]", "array")).to.deep.equal([1, 2]);
    expect(coerce("not-json", "json")).to.equal("not-json");
  });

  it("auto-detects JSON-shaped strings for unknown types", () => {
    expect(coerce('{"k":"v"}', undefined)).to.deep.equal({ k: "v" });
    expect(coerce("[1,2,3]", undefined)).to.deep.equal([1, 2, 3]);
    expect(coerce("plain", undefined)).to.equal("plain");
  });
});

describe("Run — buildConnectorData", () => {
  it("produces the engine-expected shape", () => {
    const out = JSON.parse(buildConnectorData("default", "ping", { host: "example.com" }));
    expect(out).to.deep.equal({
      config: { default: {} },
      params: { ping: { host: "example.com" } },
    });
  });
});

describe("Run — resolveTarget", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("returns null and surfaces error for missing args", () => {
    const store = new Store(); store.load();
    expect(resolveTarget(store, undefined)).to.equal(undefined);
    const vscode = require("vscode") as typeof import("../mocks/vscode");
    expect(vscode._mocks.window.errors.length).to.be.greaterThan(0);
  });

  it("returns null when connector not registered", () => {
    const store = new Store(); store.load();
    expect(resolveTarget(store, { connectorName: "ghost", operationName: "x" })).to.equal(undefined);
  });

  it("returns null when operation not in info.json", () => {
    const dir = makeConnectorDir(tmp, { name: "alpha", version: "1", operations: [{ operation: "ping" }] });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1", path: dir });
    expect(resolveTarget(store, { connectorName: "alpha", operationName: "lookup" })).to.equal(undefined);
  });

  it("resolves a registered connector + operation", () => {
    const dir = makeConnectorDir(tmp, {
      name: "alpha",
      version: "1",
      operations: [{ operation: "ping", title: "Ping", parameters: [{ name: "host" }] }],
    });
    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1", path: dir });
    const t = resolveTarget(store, { connectorName: "alpha", operationName: "ping" });
    expect(t?.connectorPath).to.equal(dir);
    expect(t?.connectorFolderName).to.equal(path.basename(dir));
    expect(t?.operation.operation).to.equal("ping");
  });
});
