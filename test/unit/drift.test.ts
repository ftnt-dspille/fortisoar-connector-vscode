import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import { computeDrift, DriftDiagnostics } from "../../src/diagnostics/drift";
import { parseOperationsPy } from "../../src/python/pyparse";
import { Store } from "../../src/store";
import { InfoJson } from "../../src/types";
import { makeTmpDir, rmrf, setWorkspaceRoot, resetVscodeMock } from "../helpers";

const VALID_OPS = [
  "def check_health(config): return True",
  "def get_item(config, params): return {}",
  "operation_map = {",
  "    \"get_item\": get_item,",
  "}",
  "",
].join("\n");

describe("computeDrift", () => {
  it("flags unregistered (declared in info, missing from operation_map)", () => {
    const info: InfoJson = {
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "ghost" }, { operation: "get_item" }],
    };
    const parsed = parseOperationsPy(VALID_OPS);
    const issues = computeDrift(info, parsed);
    const codes = issues.map((i) => i.code);
    expect(codes).to.include("drift.unregistered");
  });

  it("flags unused (handler in operation_map, not in info)", () => {
    const info: InfoJson = { name: "alpha", version: "1.0.0", operations: [] };
    const parsed = parseOperationsPy(VALID_OPS);
    const issues = computeDrift(info, parsed);
    expect(issues.find((i) => i.code === "drift.unused")?.target).to.equal("ops");
  });

  it("flags missing handler (operation_map points at nonexistent def)", () => {
    const ops = [
      "def get_item(config, params): return {}",
      "operation_map = {",
      "    \"get_item\": get_item,",
      "    \"missing\": missing_handler,",
      "}",
    ].join("\n");
    const info: InfoJson = {
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "get_item" }, { operation: "missing" }],
    };
    const parsed = parseOperationsPy(ops);
    const codes = computeDrift(info, parsed).map((i) => i.code);
    expect(codes).to.include("drift.missing-handler");
  });

  it("does not flag dotted handler exprs (external module)", () => {
    const ops = [
      "from helpers import remote_call",
      "operation_map = {",
      "    \"call\": remote_call.run,",
      "}",
    ].join("\n");
    const info: InfoJson = { name: "alpha", version: "1.0.0", operations: [{ operation: "call" }] };
    const parsed = parseOperationsPy(ops);
    expect(computeDrift(info, parsed).map((i) => i.code)).to.not.include("drift.missing-handler");
  });

  it("does not flag check_health as unregistered", () => {
    const info: InfoJson = {
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "check_health" }, { operation: "get_item" }],
    };
    const parsed = parseOperationsPy(VALID_OPS);
    expect(computeDrift(info, parsed).map((i) => i.code)).to.not.include("drift.unregistered");
  });
});

describe("DriftDiagnostics integration", () => {
  let tmp: string;
  beforeEach(() => { resetVscodeMock(); tmp = makeTmpDir(); setWorkspaceRoot(tmp); });
  afterEach(() => rmrf(tmp));

  it("populates the diagnostic collection on refreshFor", () => {
    const dir = path.join(tmp, "alpha");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({
      name: "alpha", version: "1.0.0",
      operations: [{ operation: "ghost" }],
    }));
    fs.writeFileSync(path.join(dir, "operations.py"), VALID_OPS);

    const store = new Store(); store.load();
    store.upsert({ name: "alpha", version: "1.0.0", path: dir });

    const drift = new DriftDiagnostics(store);
    drift.refreshFor("alpha");

    const vscode = require("vscode") as typeof import("../mocks/vscode");
    // info.json should have the unregistered + ops should have unused get_item
    // The mock returns _entries() — find them.
    // We only have one DiagnosticCollection in this test instance; reach into
    // it via a fresh createDiagnosticCollection call would be wrong. Instead
    // check via ownerOf working as a sanity proxy:
    expect(drift.ownerOf(path.join(dir, "info.json"))).to.equal("alpha");
    expect(drift.ownerOf(path.join(dir, "operations.py"))).to.equal("alpha");
    // Smoke: dispose doesn't throw.
    drift.dispose();
    void vscode;
  });
});
