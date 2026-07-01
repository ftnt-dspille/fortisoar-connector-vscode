import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  ExportIssue,
  countBySeverity,
  validateConnectorForExport,
  validateFolderName,
  validateIcons,
  validateInfoJson,
  validateNoSecrets,
  validateOperationsRegistration,
  validateRequirements,
} from "../../src/commands/exportValidators";
import { InfoJson } from "../../src/types";
import { makeTmpDir, rmrf } from "../helpers";

function setup(tmp: string, name = "alpha"): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  return dir;
}

function writeInfo(dir: string, info: Partial<InfoJson>): void {
  fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({ name: path.basename(dir), version: "1.0.0", ...info }, null, 2));
}

function writeOps(dir: string, body: string): void {
  fs.writeFileSync(path.join(dir, "operations.py"), body);
}

// Multi-line dict — pyparse only walks entries on lines between header and
// closing brace, so single-line dicts are intentionally not supported.
const VALID_OPS = [
  "def check_health(config): return True",
  "def get_item(config, params): return {}",
  "operation_map = {",
  "    \"get_item\": get_item,",
  "}",
  "",
].join("\n");

describe("exportValidators — validateInfoJson", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("flags missing info.json as error", () => {
    const dir = setup(tmp);
    const issues = validateInfoJson(dir);
    expect(issues[0].code).to.equal("info.missing");
    expect(issues[0].severity).to.equal("error");
  });

  it("flags malformed JSON", () => {
    const dir = setup(tmp);
    fs.writeFileSync(path.join(dir, "info.json"), "{not json");
    expect(validateInfoJson(dir)[0].code).to.equal("info.parse");
  });

  it("flags missing required fields", () => {
    const dir = setup(tmp);
    fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({ name: "x" })); // missing version
    const codes = validateInfoJson(dir).map((i) => i.code);
    expect(codes).to.include("info.version");
  });

  it("warns on non-semver version", () => {
    const dir = setup(tmp);
    writeInfo(dir, { version: "v1" });
    const codes = validateInfoJson(dir).map((i) => i.code);
    expect(codes).to.include("info.version.format");
  });
});

describe("exportValidators — validateOperationsRegistration", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("errors on operation declared in info.json but missing from operation_map", () => {
    const dir = setup(tmp);
    writeOps(dir, VALID_OPS);
    const issues = validateOperationsRegistration(dir, {
      name: "alpha",
      version: "1.0.0",
      operations: [{ operation: "ghost" }],
    });
    expect(issues.find((i) => i.code === "ops.unregistered")?.severity).to.equal("error");
  });

  it("warns on operation_map entry not declared in info.json", () => {
    const dir = setup(tmp);
    writeOps(dir, VALID_OPS);
    const issues = validateOperationsRegistration(dir, {
      name: "alpha",
      version: "1.0.0",
      operations: [],
    });
    expect(issues.find((i) => i.code === "ops.unused")?.severity).to.equal("warning");
  });

  it("treats check_health as always-OK without an operation_map entry", () => {
    const dir = setup(tmp);
    writeOps(dir, VALID_OPS);
    const issues = validateOperationsRegistration(dir, {
      name: "alpha",
      version: "1.0.0",
      operations: [{ operation: "check_health" }, { operation: "get_item" }],
    });
    expect(issues).to.deep.equal([]);
  });

  it("errors when operations.py is missing", () => {
    const dir = setup(tmp);
    expect(validateOperationsRegistration(dir, { name: "alpha", version: "1.0.0" })[0].code).to.equal("ops.missing");
  });
});

describe("exportValidators — validateIcons", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("warns on icon paths that don't exist", () => {
    const dir = setup(tmp);
    const info = { name: "alpha", version: "1.0.0", icon_small_name: "missing.png", icon_large_name: "also-missing.png" } as unknown as InfoJson;
    const issues = validateIcons(dir, info);
    expect(issues).to.have.length(2);
    expect(issues.every((i) => i.severity === "warning")).to.equal(true);
  });

  it("passes when icons exist", () => {
    const dir = setup(tmp);
    fs.writeFileSync(path.join(dir, "icon-small.png"), "fake");
    const info = { name: "alpha", version: "1.0.0", icon_small_name: "icon-small.png" } as unknown as InfoJson;
    expect(validateIcons(dir, info)).to.deep.equal([]);
  });
});

describe("exportValidators — validateRequirements", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("ignores comments / blanks / -r flags / valid pinned reqs", () => {
    const dir = setup(tmp);
    fs.writeFileSync(path.join(dir, "requirements.txt"), [
      "# top-of-file comment",
      "",
      "requests>=2.31",
      "requests-oauthlib==1.3.1",
      "package[extra]>=1.0,<2.0",
      "-r more.txt",
    ].join("\n"));
    expect(validateRequirements(dir)).to.deep.equal([]);
  });

  it("warns on suspicious lines", () => {
    const dir = setup(tmp);
    fs.writeFileSync(path.join(dir, "requirements.txt"), "this is not a requirement\n");
    expect(validateRequirements(dir)[0].code).to.equal("requirements.parse");
  });

  it("is a no-op when requirements.txt is absent", () => {
    const dir = setup(tmp);
    expect(validateRequirements(dir)).to.deep.equal([]);
  });
});

describe("exportValidators — validateNoSecrets", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("flags hardcoded credentials", () => {
    const dir = setup(tmp);
    writeOps(dir, "API_KEY = \"abc12345\"\n");
    const issues = validateNoSecrets(dir);
    expect(issues[0].code).to.equal("secrets.literal");
    expect(issues[0].message).to.match(/api_key/);
    // Value should be masked.
    expect(issues[0].message).to.match(/ab\*+45/);
  });

  it("ignores obvious placeholders", () => {
    const dir = setup(tmp);
    writeOps(dir, [
      "PASSWORD = \"your-password-here\"",
      "TOKEN = \"<replace-me>\"",
      "SECRET = \"xxxx\"",
    ].join("\n"));
    expect(validateNoSecrets(dir)).to.deep.equal([]);
  });
});

describe("exportValidators — validateFolderName", () => {
  it("errors when folder doesn't match info.json name", () => {
    const issues = validateFolderName("/tmp/wrong-folder", { name: "alpha", version: "1.0.0" });
    expect(issues[0].code).to.equal("folder.mismatch");
    expect(issues[0].severity).to.equal("error");
  });
  it("passes when they match", () => {
    expect(validateFolderName("/tmp/alpha", { name: "alpha", version: "1.0.0" })).to.deep.equal([]);
  });
});

describe("exportValidators — validateConnectorForExport", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("returns no issues for a clean connector", () => {
    const dir = setup(tmp);
    writeInfo(dir, {
      operations: [{ operation: "check_health" }, { operation: "get_item" }],
    });
    writeOps(dir, VALID_OPS);
    const issues = validateConnectorForExport(dir);
    expect(issues).to.deep.equal([]);
  });

  it("aggregates issues from every validator", () => {
    const dir = setup(tmp, "wrong-name");
    fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({
      name: "alpha", // mismatches folder
      version: "v1",
      operations: [{ operation: "ghost" }],
      icon_small_name: "missing.png",
    }));
    writeOps(dir, "API_KEY = \"abcd1234\"\n" + VALID_OPS);
    fs.writeFileSync(path.join(dir, "requirements.txt"), "this is not valid\n");

    const issues = validateConnectorForExport(dir);
    const codes = issues.map((i) => i.code);
    expect(codes).to.include.members([
      "folder.mismatch",
      "info.version.format",
      "ops.unregistered",
      "ops.unused", // get_item is in operation_map but not declared
      "icons.icon_small_name",
      "secrets.literal",
      "requirements.parse",
    ]);
  });
});

describe("exportValidators — countBySeverity", () => {
  it("counts errors and warnings", () => {
    const issues: ExportIssue[] = [
      { severity: "error", code: "a", message: "" },
      { severity: "warning", code: "b", message: "" },
      { severity: "warning", code: "c", message: "" },
    ];
    expect(countBySeverity(issues)).to.deep.equal({ errors: 1, warnings: 2 });
  });
});
