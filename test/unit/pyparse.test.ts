import { expect } from "chai";
import { parseOperationsPy } from "../../src/python/pyparse";

describe("pyparse — parseOperationsPy", () => {
  it("extracts operations from operation_map and links each to its def line", () => {
    const src = [
      "import requests",
      "",
      "def check_health(config):",
      "    return True",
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
    const r = parseOperationsPy(src);
    expect(r.operations.map((o) => o.name)).to.deep.equal(["check_health", "get_item", "list_items"]);
    expect(r.operations.find((o) => o.name === "get_item")?.defLine).to.equal(6);
    expect(r.operations.find((o) => o.name === "list_items")?.defLine).to.equal(9);
  });

  it("captures operation_map header + closing lines for injection", () => {
    const src = [
      "def get_item(config, params): pass",
      "",
      "operation_map = {",
      "    \"get_item\": get_item,",
      "}",
    ].join("\n");
    const r = parseOperationsPy(src);
    expect(r.operationMap?.headerLine).to.equal(3);
    expect(r.operationMap?.closingLine).to.equal(5);
    expect(r.operationMap?.entries).to.have.length(1);
    expect(r.operationMap?.entries[0].mapLine).to.equal(4);
  });

  it("falls back to top-level (config, params) defs when no operation_map exists", () => {
    const src = [
      "def alpha(config, params):",
      "    return 1",
      "",
      "def helper(x):",
      "    return x",
      "",
      "def beta(config, params, foo=None):",
      "    return 2",
    ].join("\n");
    const r = parseOperationsPy(src);
    expect(r.operations.map((o) => o.name)).to.deep.equal(["alpha", "beta"]);
    expect(r.operationMap).to.equal(undefined);
  });

  it("ignores nested defs (methods, inner functions)", () => {
    const src = [
      "class Foo:",
      "    def get_item(self, config, params):",
      "        return 1",
      "",
      "def real_op(config, params):",
      "    def inner(config, params): return 0",
      "    return inner({}, {})",
    ].join("\n");
    const r = parseOperationsPy(src);
    expect(r.operations.map((o) => o.name)).to.deep.equal(["real_op"]);
  });

  it("yields defLine = -1 for handlers referenced via dotted module paths", () => {
    const src = [
      "import other",
      "",
      "def local(config, params): return 0",
      "",
      "operation_map = {",
      "    \"a\": local,",
      "    \"b\": other.handler,",
      "}",
    ].join("\n");
    const r = parseOperationsPy(src);
    const b = r.operations.find((o) => o.name === "b");
    expect(b?.defLine).to.equal(-1);
    expect(r.operations.find((o) => o.name === "a")?.defLine).to.equal(3);
  });

  it("tolerates entries with comments and a missing trailing comma", () => {
    const src = [
      "def get_item(config, params): pass",
      "operation_map = {",
      "    \"get_item\": get_item  # primary",
      "}",
    ].join("\n");
    const r = parseOperationsPy(src);
    expect(r.operations.map((o) => o.name)).to.deep.equal(["get_item"]);
  });

  it("handles CRLF line endings", () => {
    const src = "def get_item(config, params): pass\r\n\r\noperation_map = {\r\n    \"get_item\": get_item,\r\n}\r\n";
    const r = parseOperationsPy(src);
    expect(r.operations.map((o) => o.name)).to.deep.equal(["get_item"]);
    expect(r.operationMap?.closingLine).to.equal(5);
  });

  it("returns empty when neither operation_map nor handler defs exist", () => {
    const src = "import os\n\nx = 1\n";
    const r = parseOperationsPy(src);
    expect(r.operations).to.deep.equal([]);
    expect(r.operationMap).to.equal(undefined);
  });
});
