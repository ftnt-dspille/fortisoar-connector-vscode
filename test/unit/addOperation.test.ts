import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  appendOperationToInfo,
  appendOperationToPy,
  buildOperationStub,
  performAddOperation,
  validateOperationName,
} from "../../src/commands/addOperation";
import { InfoJson } from "../../src/types";
import { makeTmpDir, rmrf } from "../helpers";

const OPS_PY = [
  "import requests",
  "",
  "def make_session(config):",
  "    return requests.Session()",
  "",
  "def check_health(config):",
  "    return True",
  "",
  "def get_item(config, params):",
  "    return {}",
  "",
  "operation_map = {",
  "    \"check_health\": check_health,",
  "    \"get_item\": get_item,",
  "}",
  "",
].join("\n");

describe("addOperation — validateOperationName", () => {
  it("accepts snake_case", () => {
    expect(validateOperationName("get_item", new Set())).to.be.undefined;
    expect(validateOperationName("a", new Set())).to.be.undefined;
    expect(validateOperationName("create_user_v2", new Set())).to.be.undefined;
  });
  it("rejects non-snake / empty / too long / duplicate", () => {
    expect(validateOperationName("", new Set())).to.be.a("string");
    expect(validateOperationName("GetItem", new Set())).to.be.a("string");
    expect(validateOperationName("get-item", new Set())).to.be.a("string");
    expect(validateOperationName("1get", new Set())).to.be.a("string");
    expect(validateOperationName("a".repeat(61), new Set())).to.match(/60/);
    expect(validateOperationName("get_item", new Set(["get_item"]))).to.match(/already exists/);
  });
});

describe("addOperation — appendOperationToInfo", () => {
  it("appends to operations array, preserving existing", () => {
    const info: InfoJson = { name: "x", version: "1.0.0", operations: [{ operation: "check_health" }] };
    const updated = appendOperationToInfo(info, {
      name: "get_item",
      title: "Get Item",
      description: "Fetch one item.",
      parameters: [{ name: "item_id", type: "text", required: true }],
    });
    expect(updated.operations).to.have.length(2);
    expect(updated.operations?.[1].operation).to.equal("get_item");
    expect(updated.operations?.[1].parameters).to.have.length(1);
  });

  it("omits parameters key when no parameters declared", () => {
    const info: InfoJson = { name: "x", version: "1.0.0", operations: [] };
    const updated = appendOperationToInfo(info, {
      name: "ping",
      title: "Ping",
      description: "",
      parameters: [],
    });
    expect(updated.operations?.[0]).to.not.have.property("parameters");
  });
});

describe("addOperation — buildOperationStub", () => {
  it("emits a (config, params) signature with a NotImplementedError", () => {
    const stub = buildOperationStub({
      name: "get_item",
      title: "Get Item",
      description: "Fetch one.",
      parameters: [{ name: "item_id", type: "text", required: true }],
    });
    expect(stub).to.match(/def get_item\(config, params\):/);
    expect(stub).to.include("NotImplementedError");
    expect(stub).to.include("item_id (required)");
  });
});

describe("addOperation — appendOperationToPy", () => {
  it("inserts the stub before operation_map and registers the entry", () => {
    const updated = appendOperationToPy(OPS_PY, {
      name: "list_items",
      title: "List Items",
      description: "List.",
      parameters: [],
    });
    expect(updated).to.include("def list_items(config, params):");
    expect(updated).to.include("\"list_items\": list_items,");
    // Stub must appear before the dict header so the name resolves at parse.
    expect(updated.indexOf("def list_items")).to.be.lessThan(updated.indexOf("operation_map = {"));
    // Existing entries preserved.
    expect(updated).to.include("\"check_health\": check_health,");
    expect(updated).to.include("\"get_item\": get_item,");
  });

  it("preserves the original indentation of operation_map entries", () => {
    const src = [
      "def existing(config, params): pass",
      "operation_map = {",
      "      \"existing\": existing,",
      "}",
    ].join("\n");
    const updated = appendOperationToPy(src, {
      name: "fresh",
      title: "F",
      description: "",
      parameters: [],
    });
    // Six-space indent should be reused.
    expect(updated).to.include("      \"fresh\": fresh,");
  });

  it("rejects names already in operation_map", () => {
    let err: Error | undefined;
    try {
      appendOperationToPy(OPS_PY, { name: "get_item", title: "x", description: "", parameters: [] });
    } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/already contains/);
  });

  it("rejects files without an operation_map", () => {
    let err: Error | undefined;
    try {
      appendOperationToPy("def x(config, params): pass\n", { name: "y", title: "Y", description: "", parameters: [] });
    } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/missing an `operation_map/);
  });
});

describe("addOperation — performAddOperation", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  function setup(infoOps: { operation: string }[] = []): { info: string; ops: string } {
    const info = path.join(tmp, "info.json");
    const ops = path.join(tmp, "operations.py");
    fs.writeFileSync(
      info,
      JSON.stringify({ name: "alpha", version: "1.0.0", operations: infoOps }, null, 2) + "\n",
    );
    fs.writeFileSync(ops, OPS_PY);
    return { info, ops };
  }

  it("writes both files atomically on success", () => {
    const f = setup([{ operation: "check_health" }, { operation: "get_item" }]);
    performAddOperation(
      { infoPath: f.info, opsPath: f.ops },
      { name: "list_items", title: "List Items", description: "List.", parameters: [] },
    );
    const info = JSON.parse(fs.readFileSync(f.info, "utf8")) as InfoJson;
    expect(info.operations?.map((o) => o.operation)).to.deep.equal(["check_health", "get_item", "list_items"]);
    expect(fs.readFileSync(f.ops, "utf8")).to.include("def list_items");
  });

  it("preserves trailing newline on info.json", () => {
    const f = setup();
    performAddOperation(
      { infoPath: f.info, opsPath: f.ops },
      { name: "list_items", title: "List Items", description: "L", parameters: [] },
    );
    expect(fs.readFileSync(f.info, "utf8").endsWith("\n")).to.equal(true);
  });

  it("rejects duplicate names without modifying files", () => {
    const f = setup([{ operation: "get_item" }]);
    const beforeInfo = fs.readFileSync(f.info, "utf8");
    const beforeOps = fs.readFileSync(f.ops, "utf8");
    let err: Error | undefined;
    try {
      performAddOperation(
        { infoPath: f.info, opsPath: f.ops },
        { name: "get_item", title: "G", description: "", parameters: [] },
      );
    } catch (e) { err = e as Error; }
    expect(err).to.not.equal(undefined);
    expect(fs.readFileSync(f.info, "utf8")).to.equal(beforeInfo);
    expect(fs.readFileSync(f.ops, "utf8")).to.equal(beforeOps);
  });

  it("leaves no .tmp.* siblings on success", () => {
    const f = setup();
    performAddOperation(
      { infoPath: f.info, opsPath: f.ops },
      { name: "ping", title: "Ping", description: "", parameters: [] },
    );
    const stragglers = fs.readdirSync(tmp).filter((n) => n.includes(".tmp."));
    expect(stragglers).to.deep.equal([]);
  });
});
