import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import {
  AuthTemplate,
  authConfigFields,
  buildInfoJson,
  buildOperationsPy,
  buildRequirementsTxt,
  generateConnector,
  validateConnectorName,
  NewConnectorOptions,
} from "../../src/commands/newConnector";
import { makeTmpDir, rmrf } from "../helpers";

const ALL_AUTH: AuthTemplate[] = [
  "none",
  "api-key-header",
  "api-key-query",
  "basic",
  "bearer",
  "oauth2-client",
  "oauth2-authcode",
  "custom",
];

function baseOpts(overrides: Partial<NewConnectorOptions> = {}): NewConnectorOptions {
  return {
    name: "acme-firewall",
    displayName: "Acme Firewall",
    description: "Acme Firewall connector",
    category: "Network Security",
    version: "1.0.0",
    authTemplate: "api-key-header",
    operations: ["get_item", "list_items"],
    targetDir: "/tmp/unused",
    ...overrides,
  };
}

describe("newConnector — validateConnectorName", () => {
  it("accepts kebab-case", () => {
    expect(validateConnectorName("acme")).to.be.undefined;
    expect(validateConnectorName("acme-firewall")).to.be.undefined;
    expect(validateConnectorName("acme-firewall-v2")).to.be.undefined;
  });
  it("rejects empty / uppercase / underscores / leading-digit", () => {
    expect(validateConnectorName("")).to.be.a("string");
    expect(validateConnectorName("Acme")).to.be.a("string");
    expect(validateConnectorName("acme_firewall")).to.be.a("string");
    expect(validateConnectorName("1acme")).to.be.a("string");
    expect(validateConnectorName("acme--firewall")).to.be.a("string");
    expect(validateConnectorName("-acme")).to.be.a("string");
  });
  it("rejects > 60 chars", () => {
    expect(validateConnectorName("a".repeat(61))).to.match(/60 characters/);
  });
});

describe("newConnector — buildInfoJson", () => {
  it("always includes check_health first", () => {
    const info = buildInfoJson(baseOpts({ operations: [] }));
    expect(info.operations?.[0].operation).to.equal("check_health");
  });
  it("appends selected starter operations", () => {
    const info = buildInfoJson(baseOpts({ operations: ["create_item"] }));
    const names = info.operations?.map((o) => o.operation);
    expect(names).to.deep.equal(["check_health", "create_item"]);
  });
  it("threads metadata through", () => {
    const info = buildInfoJson(baseOpts({ name: "x-y", displayName: "Hi", category: "Cloud Services" }));
    expect(info.name).to.equal("x-y");
    expect(info.label).to.equal("Hi");
    expect(info.category).to.equal("Cloud Services");
  });
});

describe("newConnector — authConfigFields", () => {
  for (const t of ALL_AUTH) {
    it(`${t}: includes server_url + verify_ssl`, () => {
      const fields = authConfigFields(t);
      expect(fields.find((f) => f.name === "server_url")?.required).to.equal(true);
      expect(fields.find((f) => f.name === "verify_ssl")?.type).to.equal("checkbox");
    });
  }
  it("api-key templates declare a password-typed api_key", () => {
    for (const t of ["api-key-header", "api-key-query"] as AuthTemplate[]) {
      const k = authConfigFields(t).find((f) => f.name === "api_key");
      expect(k?.type, t).to.equal("password");
      expect(k?.required, t).to.equal(true);
    }
  });
  it("basic auth declares username + password", () => {
    const fields = authConfigFields("basic");
    expect(fields.find((f) => f.name === "username")?.required).to.equal(true);
    expect(fields.find((f) => f.name === "password")?.type).to.equal("password");
  });
  it("oauth2 templates declare client_secret as password", () => {
    for (const t of ["oauth2-client", "oauth2-authcode"] as AuthTemplate[]) {
      const cs = authConfigFields(t).find((f) => f.name === "client_secret");
      expect(cs?.type, t).to.equal("password");
    }
  });
  it("oauth2-authcode declares refresh_token as password", () => {
    const rt = authConfigFields("oauth2-authcode").find((f) => f.name === "refresh_token");
    expect(rt?.type).to.equal("password");
  });
});

describe("newConnector — buildRequirementsTxt", () => {
  it("includes requests by default", () => {
    expect(buildRequirementsTxt("none")).to.match(/requests/);
  });
  it("adds requests-oauthlib for oauth templates", () => {
    expect(buildRequirementsTxt("oauth2-client")).to.match(/requests-oauthlib/);
    expect(buildRequirementsTxt("oauth2-authcode")).to.match(/requests-oauthlib/);
  });
  it("does not add oauthlib for non-oauth templates", () => {
    expect(buildRequirementsTxt("basic")).not.to.match(/oauthlib/);
  });
});

describe("newConnector — buildOperationsPy", () => {
  it("registers all selected operations in operation_map", () => {
    const py = buildOperationsPy(baseOpts({ operations: ["get_item", "create_item"] }));
    expect(py).to.include("\"get_item\": get_item");
    expect(py).to.include("\"create_item\": create_item");
    expect(py).to.include("\"check_health\": check_health");
    expect(py).not.to.include("list_items");
  });
  it("imports OAuth2Session for oauth templates", () => {
    const py = buildOperationsPy(baseOpts({ authTemplate: "oauth2-client" }));
    expect(py).to.include("from requests_oauthlib import OAuth2Session");
  });
  it("does NOT import OAuth2Session for non-oauth templates", () => {
    const py = buildOperationsPy(baseOpts({ authTemplate: "bearer" }));
    expect(py).not.to.include("OAuth2Session");
  });
});

describe("newConnector — generateConnector", () => {
  let tmp: string;
  beforeEach(() => { tmp = makeTmpDir(); });
  afterEach(() => rmrf(tmp));

  it("writes the expected files atomically", async () => {
    const result = await generateConnector(baseOpts({ targetDir: tmp }));
    expect(result.connectorPath).to.equal(path.join(tmp, "acme-firewall"));
    for (const rel of ["info.json", "connector.py", "operations.py", "requirements.txt", "README.md", ".gitignore", "__init__.py"]) {
      expect(fs.existsSync(path.join(result.connectorPath, rel)), rel).to.equal(true);
    }
  });

  it("info.json is valid JSON with the expected name/version", async () => {
    const result = await generateConnector(baseOpts({ targetDir: tmp }));
    const info = JSON.parse(fs.readFileSync(path.join(result.connectorPath, "info.json"), "utf8"));
    expect(info.name).to.equal("acme-firewall");
    expect(info.version).to.equal("1.0.0");
  });

  it("refuses to overwrite an existing folder", async () => {
    fs.mkdirSync(path.join(tmp, "acme-firewall"));
    let err: Error | undefined;
    try { await generateConnector(baseOpts({ targetDir: tmp })); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/already exists/);
  });

  it("rejects an invalid name before touching the filesystem", async () => {
    let err: Error | undefined;
    try { await generateConnector(baseOpts({ targetDir: tmp, name: "Bad_Name" })); } catch (e) { err = e as Error; }
    expect(err?.message).to.match(/kebab-case/);
    expect(fs.readdirSync(tmp)).to.deep.equal([]);
  });

  it("leaves no .tmp.* dir on success", async () => {
    await generateConnector(baseOpts({ targetDir: tmp }));
    const stragglers = fs.readdirSync(tmp).filter((f) => f.includes(".tmp."));
    expect(stragglers).to.deep.equal([]);
  });
});
