import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { InfoJson, InfoJsonOperation, InfoJsonParam } from "../types";
import { getConfiguredTestFramework, scaffoldTests } from "./tests";

export type AuthTemplate =
  | "none"
  | "api-key-header"
  | "api-key-query"
  | "basic"
  | "bearer"
  | "oauth2-client"
  | "oauth2-authcode"
  | "custom";

export type StarterOperation = "get_item" | "list_items" | "create_item";

export interface NewConnectorOptions {
  name: string;
  displayName: string;
  description: string;
  category: string;
  version: string;
  authTemplate: AuthTemplate;
  operations: StarterOperation[];
  targetDir: string;
  // When true, scaffold tests/ alongside the connector (per testing UX design).
  includeTests?: boolean;
}

const KEBAB_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export function validateConnectorName(name: string): string | undefined {
  if (!name) return "Name is required.";
  if (!KEBAB_RE.test(name)) {
    return "Use lowercase kebab-case: letters, digits, single hyphens (e.g. acme-firewall).";
  }
  if (name.length > 60) return "Name must be 60 characters or fewer.";
  return undefined;
}

// Pure builders ----------------------------------------------------------

export function buildInfoJson(opts: NewConnectorOptions): InfoJson {
  const fields = authConfigFields(opts.authTemplate);
  const operations: InfoJsonOperation[] = [
    {
      operation: "check_health",
      title: "Check Health",
      description: "Verifies that the configured credentials reach the target service.",
    },
    ...opts.operations.map(starterOperation),
  ];
  return {
    name: opts.name,
    label: opts.displayName,
    description: opts.description,
    publisher: "Community",
    cs_approved: false,
    cs_compatible: true,
    version: opts.version,
    category: opts.category,
    icon_small_name: "icon-small.png",
    icon_large_name: "icon-large.png",
    help_online: "",
    configuration: { fields },
    operations,
  };
}

function starterOperation(op: StarterOperation): InfoJsonOperation {
  switch (op) {
    case "get_item":
      return {
        operation: "get_item",
        title: "Get Item",
        description: "Fetch a single item by ID.",
        parameters: [
          { name: "item_id", title: "Item ID", type: "text", required: true },
        ],
      };
    case "list_items":
      return {
        operation: "list_items",
        title: "List Items",
        description: "List items, optionally filtered.",
        parameters: [
          { name: "limit", title: "Limit", type: "integer", value: 50 },
          { name: "filter", title: "Filter", type: "text" },
        ],
      };
    case "create_item":
      return {
        operation: "create_item",
        title: "Create Item",
        description: "Create a new item.",
        parameters: [
          { name: "payload", title: "Payload", type: "json", required: true },
        ],
      };
  }
}

export function authConfigFields(t: AuthTemplate): InfoJsonParam[] {
  const serverUrl: InfoJsonParam = {
    name: "server_url",
    title: "Server URL",
    type: "text",
    required: true,
    tooltip: "Base URL of the target service (e.g. https://api.example.com).",
  };
  const verifyTls: InfoJsonParam = {
    name: "verify_ssl",
    title: "Verify SSL",
    type: "checkbox",
    value: true,
  };
  switch (t) {
    case "none":
      return [serverUrl, verifyTls];
    case "api-key-header":
      return [
        serverUrl,
        { name: "api_key", title: "API Key", type: "password", required: true },
        { name: "api_key_header", title: "Header Name", type: "text", value: "X-API-Key" },
        verifyTls,
      ];
    case "api-key-query":
      return [
        serverUrl,
        { name: "api_key", title: "API Key", type: "password", required: true },
        { name: "api_key_param", title: "Query Param", type: "text", value: "api_key" },
        verifyTls,
      ];
    case "basic":
      return [
        serverUrl,
        { name: "username", title: "Username", type: "text", required: true },
        { name: "password", title: "Password", type: "password", required: true },
        verifyTls,
      ];
    case "bearer":
      return [
        serverUrl,
        { name: "token", title: "Bearer Token", type: "password", required: true },
        verifyTls,
      ];
    case "oauth2-client":
      return [
        serverUrl,
        { name: "token_url", title: "Token URL", type: "text", required: true },
        { name: "client_id", title: "Client ID", type: "text", required: true },
        { name: "client_secret", title: "Client Secret", type: "password", required: true },
        { name: "scope", title: "Scope", type: "text" },
        verifyTls,
      ];
    case "oauth2-authcode":
      return [
        serverUrl,
        { name: "authorize_url", title: "Authorize URL", type: "text", required: true },
        { name: "token_url", title: "Token URL", type: "text", required: true },
        { name: "client_id", title: "Client ID", type: "text", required: true },
        { name: "client_secret", title: "Client Secret", type: "password", required: true },
        { name: "redirect_uri", title: "Redirect URI", type: "text", required: true },
        { name: "refresh_token", title: "Refresh Token", type: "password", required: true },
        { name: "scope", title: "Scope", type: "text" },
        verifyTls,
      ];
    case "custom":
      return [serverUrl, verifyTls];
  }
}

export function buildRequirementsTxt(t: AuthTemplate): string {
  const base = ["requests>=2.31"];
  if (t === "oauth2-client" || t === "oauth2-authcode") {
    base.push("requests-oauthlib>=1.3");
  }
  return base.join("\n") + "\n";
}

export function buildGitignore(): string {
  return [
    "__pycache__/",
    "*.pyc",
    ".pytest_cache/",
    "build/",
    "dist/",
    ".env",
    ".venv/",
    ".idea/",
    ".vscode/",
    "local_data.json",
    "",
  ].join("\n");
}

export function buildConnectorPy(opts: NewConnectorOptions): string {
  return [
    `"""Connector entrypoint for ${opts.displayName}."""`,
    "from connectors.core.connector import Connector, ConnectorError",
    "from .operations import operation_map, check_health",
    "",
    "",
    `class ${pyClassName(opts.name)}(Connector):`,
    "    def execute(self, config, operation, params, **kwargs):",
    "        try:",
    "            handler = operation_map.get(operation)",
    "            if handler is None:",
    "                raise ConnectorError(f\"Unsupported operation: {operation}\")",
    "            return handler(config, params)",
    "        except Exception as exc:",
    "            raise ConnectorError(str(exc))",
    "",
    "    def check_health(self, config):",
    "        return check_health(config)",
    "",
  ].join("\n");
}

export function buildOperationsPy(opts: NewConnectorOptions): string {
  const lines: string[] = [
    `"""Operation handlers for ${opts.displayName}."""`,
    "from connectors.core.connector import ConnectorError",
    "",
    authImports(opts.authTemplate),
    "",
    authHelper(opts.authTemplate),
    "",
    checkHealthFn(opts.authTemplate),
    "",
  ];
  for (const op of opts.operations) {
    lines.push(starterOpFn(op, opts.authTemplate));
    lines.push("");
  }
  lines.push("operation_map = {");
  lines.push("    \"check_health\": check_health,");
  for (const op of opts.operations) {
    lines.push(`    "${op}": ${op},`);
  }
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

function authImports(t: AuthTemplate): string {
  const base = "import requests";
  if (t === "oauth2-client" || t === "oauth2-authcode") {
    return base + "\nfrom requests_oauthlib import OAuth2Session";
  }
  return base;
}

function authHelper(t: AuthTemplate): string {
  switch (t) {
    case "none":
      return [
        "def make_session(config):",
        "    s = requests.Session()",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "api-key-header":
      return [
        "def make_session(config):",
        "    s = requests.Session()",
        "    header = config.get(\"api_key_header\") or \"X-API-Key\"",
        "    s.headers[header] = config[\"api_key\"]",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "api-key-query":
      return [
        "def make_session(config):",
        "    s = requests.Session()",
        "    s.params = {config.get(\"api_key_param\") or \"api_key\": config[\"api_key\"]}",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "basic":
      return [
        "def make_session(config):",
        "    s = requests.Session()",
        "    s.auth = (config[\"username\"], config[\"password\"])",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "bearer":
      return [
        "def make_session(config):",
        "    s = requests.Session()",
        "    s.headers[\"Authorization\"] = f\"Bearer {config['token']}\"",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "oauth2-client":
      return [
        "_TOKEN_CACHE = {}",
        "",
        "def _fetch_client_creds_token(config):",
        "    key = (config[\"client_id\"], config[\"token_url\"])",
        "    cached = _TOKEN_CACHE.get(key)",
        "    if cached:",
        "        return cached",
        "    resp = requests.post(",
        "        config[\"token_url\"],",
        "        data={\"grant_type\": \"client_credentials\", \"scope\": config.get(\"scope\", \"\")},",
        "        auth=(config[\"client_id\"], config[\"client_secret\"]),",
        "        verify=bool(config.get(\"verify_ssl\", True)),",
        "        timeout=30,",
        "    )",
        "    resp.raise_for_status()",
        "    token = resp.json()[\"access_token\"]",
        "    _TOKEN_CACHE[key] = token",
        "    return token",
        "",
        "def make_session(config):",
        "    s = requests.Session()",
        "    s.headers[\"Authorization\"] = f\"Bearer {_fetch_client_creds_token(config)}\"",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "oauth2-authcode":
      return [
        "def make_session(config):",
        "    # Uses a stored refresh_token to obtain access tokens. The initial",
        "    # authorization-code exchange is expected to happen out-of-band; the",
        "    # resulting refresh_token is what's stored in connector configuration.",
        "    token = {\"refresh_token\": config[\"refresh_token\"], \"token_type\": \"Bearer\"}",
        "    extra = {\"client_id\": config[\"client_id\"], \"client_secret\": config[\"client_secret\"]}",
        "    s = OAuth2Session(",
        "        client_id=config[\"client_id\"],",
        "        token=token,",
        "        auto_refresh_url=config[\"token_url\"],",
        "        auto_refresh_kwargs=extra,",
        "        token_updater=lambda t: None,",
        "    )",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
    case "custom":
      return [
        "def make_session(config):",
        "    # TODO: implement custom auth (signed requests, mTLS, etc.).",
        "    s = requests.Session()",
        "    s.verify = bool(config.get(\"verify_ssl\", True))",
        "    return s",
      ].join("\n");
  }
}

function checkHealthFn(_t: AuthTemplate): string {
  return [
    "def check_health(config):",
    "    try:",
    "        s = make_session(config)",
    "        resp = s.get(config[\"server_url\"], timeout=15)",
    "        resp.raise_for_status()",
    "        return True",
    "    except Exception as exc:",
    "        raise ConnectorError(f\"Health check failed: {exc}\")",
  ].join("\n");
}

function starterOpFn(op: StarterOperation, _t: AuthTemplate): string {
  switch (op) {
    case "get_item":
      return [
        "def get_item(config, params):",
        "    s = make_session(config)",
        "    item_id = params[\"item_id\"]",
        "    resp = s.get(f\"{config['server_url'].rstrip('/')}/items/{item_id}\", timeout=30)",
        "    resp.raise_for_status()",
        "    return resp.json()",
      ].join("\n");
    case "list_items":
      return [
        "def list_items(config, params):",
        "    s = make_session(config)",
        "    query = {\"limit\": params.get(\"limit\", 50)}",
        "    if params.get(\"filter\"):",
        "        query[\"filter\"] = params[\"filter\"]",
        "    resp = s.get(f\"{config['server_url'].rstrip('/')}/items\", params=query, timeout=30)",
        "    resp.raise_for_status()",
        "    return resp.json()",
      ].join("\n");
    case "create_item":
      return [
        "def create_item(config, params):",
        "    s = make_session(config)",
        "    resp = s.post(f\"{config['server_url'].rstrip('/')}/items\", json=params[\"payload\"], timeout=30)",
        "    resp.raise_for_status()",
        "    return resp.json()",
      ].join("\n");
  }
}

export function buildReadme(opts: NewConnectorOptions): string {
  return [
    `# ${opts.displayName}`,
    "",
    opts.description,
    "",
    "## Configure",
    "",
    "Right-click the connector in the **FortiSOAR Connectors** view → **Configure Connector**. Fill in credentials.",
    "",
    "## Run an operation",
    "",
    "Expand the connector in the tree, right-click an operation → **Run Operation**.",
    "",
    "## Debug",
    "",
    "Set a breakpoint in `operations.py`, then **Debug Operation**.",
    "",
    "## Export",
    "",
    "Right-click the connector → **Export Connector as Tarball** to produce a `.tgz` ready to import into a FortiSOAR instance.",
    "",
  ].join("\n");
}

function pyClassName(connectorName: string): string {
  return connectorName
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

// Generation -------------------------------------------------------------

export interface GenerationResult {
  connectorPath: string;
  files: string[];
}

// Atomic-ish: write files into a temp sibling dir, then rename into place.
// On any error, the temp dir is cleaned up and no partial connector is left.
export async function generateConnector(opts: NewConnectorOptions): Promise<GenerationResult> {
  const err = validateConnectorName(opts.name);
  if (err) throw new Error(err);
  const finalPath = path.join(opts.targetDir, opts.name);
  if (fs.existsSync(finalPath)) {
    throw new Error(`A folder named "${opts.name}" already exists at ${opts.targetDir}.`);
  }
  fs.mkdirSync(opts.targetDir, { recursive: true });
  const tmp = path.join(opts.targetDir, `.${opts.name}.tmp.${crypto.randomBytes(4).toString("hex")}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    const written: string[] = [];
    const write = (rel: string, content: string): void => {
      const abs = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      written.push(rel);
    };
    write("info.json", JSON.stringify(buildInfoJson(opts), null, 2) + "\n");
    write("connector.py", buildConnectorPy(opts));
    write("operations.py", buildOperationsPy(opts));
    write("requirements.txt", buildRequirementsTxt(opts.authTemplate));
    write(".gitignore", buildGitignore());
    write("README.md", buildReadme(opts));
    write("__init__.py", "");
    fs.renameSync(tmp, finalPath);
    if (opts.includeTests) {
      try {
        scaffoldTests({
          connectorPath: finalPath,
          connectorFolderName: opts.name,
          info: buildInfoJson(opts),
          framework: getConfiguredTestFramework(),
        });
      } catch (e) {
        // Test scaffold failure is non-fatal — connector itself is on disk.
        // Surface a console hint; the user can re-run "Scaffold Tests" later.
        // eslint-disable-next-line no-console
        console.warn(`[fortisoar] tests scaffold skipped: ${(e as Error).message}`);
      }
    }
    return { connectorPath: finalPath, files: written };
  } catch (e) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    throw e;
  }
}

// UI ---------------------------------------------------------------------

const AUTH_LABELS: Array<{ id: AuthTemplate; label: string; description: string }> = [
  { id: "none", label: "None", description: "No authentication" },
  { id: "api-key-header", label: "API Key (header)", description: "Static key sent in a request header" },
  { id: "api-key-query", label: "API Key (query)", description: "Static key sent as a query parameter" },
  { id: "basic", label: "Basic Auth", description: "Username + password (HTTP Basic)" },
  { id: "bearer", label: "Bearer Token", description: "Static bearer token in Authorization header" },
  { id: "oauth2-client", label: "OAuth2 Client Credentials", description: "Service-to-service OAuth2 with token caching" },
  { id: "oauth2-authcode", label: "OAuth2 Authorization Code", description: "User OAuth2 with refresh token" },
  { id: "custom", label: "Custom", description: "Empty stub — implement your own auth" },
];

const STARTER_LABELS: Array<{ id: StarterOperation; label: string; picked?: boolean }> = [
  { id: "get_item", label: "get_item", picked: true },
  { id: "list_items", label: "list_items", picked: true },
  { id: "create_item", label: "create_item" },
];

const CATEGORIES = [
  "Endpoint Security",
  "Network Security",
  "Threat Intelligence",
  "IT Services",
  "Identity and Access Management",
  "Cloud Services",
  "Vulnerability and Risk Management",
  "Utilities",
];

export async function newConnectorCommand(store: Store): Promise<void> {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!workspaceRoot) {
    vscode.window.showErrorMessage(
      "FortiSOAR: open a folder before creating a connector — the registry lives in <workspace>/.fortisoar/local_data.json.",
    );
    return;
  }

  const name = await vscode.window.showInputBox({
    title: "New Connector — name",
    prompt: "Use lowercase kebab-case (e.g. acme-firewall).",
    ignoreFocusOut: true,
    validateInput: (v) => {
      const e = validateConnectorName(v);
      if (e) return e;
      if (fs.existsSync(path.join(workspaceRoot, v))) {
        return `A folder named "${v}" already exists in this workspace.`;
      }
      return undefined;
    },
  });
  if (!name) return;

  const displayName = await vscode.window.showInputBox({
    title: "New Connector — display name",
    value: titleCase(name),
    ignoreFocusOut: true,
  });
  if (displayName === undefined) return;

  const description = await vscode.window.showInputBox({
    title: "New Connector — description",
    prompt: "One-line summary shown in the FortiSOAR UI.",
    value: `${displayName} connector`,
    ignoreFocusOut: true,
  });
  if (description === undefined) return;

  const category = await vscode.window.showQuickPick(CATEGORIES, {
    title: "New Connector — category",
    ignoreFocusOut: true,
  });
  if (!category) return;

  const authPick = await vscode.window.showQuickPick(
    AUTH_LABELS.map((a) => ({ label: a.label, description: a.description, id: a.id })),
    { title: "New Connector — authentication template", ignoreFocusOut: true },
  );
  if (!authPick) return;

  const opsPick = await vscode.window.showQuickPick(
    STARTER_LABELS.map((o) => ({ label: o.label, picked: o.picked, id: o.id })),
    { title: "New Connector — starter operations (check_health is always included)", canPickMany: true, ignoreFocusOut: true },
  );
  if (opsPick === undefined) return;

  const testsPick = await vscode.window.showQuickPick(
    [
      { label: "Yes — scaffold tests/ (recommended)", id: "yes" as const, picked: true },
      { label: "No — skip tests for now", id: "no" as const },
    ],
    { title: "New Connector — include a tests/ scaffold?", ignoreFocusOut: true },
  );
  if (!testsPick) return;

  const opts: NewConnectorOptions = {
    name,
    displayName: displayName || titleCase(name),
    description: description || "",
    category,
    version: "1.0.0",
    authTemplate: (authPick as unknown as { id: AuthTemplate }).id,
    operations: (opsPick as Array<{ id: StarterOperation }>).map((o) => o.id),
    targetDir: workspaceRoot,
    includeTests: testsPick.id === "yes",
  };

  let result: GenerationResult;
  try {
    result = await generateConnector(opts);
  } catch (e) {
    vscode.window.showErrorMessage(`FortiSOAR: ${(e as Error).message}`);
    return;
  }

  store.upsert({ name: opts.name, version: opts.version, path: result.connectorPath });

  const opsPath = path.join(result.connectorPath, "operations.py");
  try {
    const doc = await vscode.workspace.openTextDocument(opsPath);
    await vscode.window.showTextDocument(doc);
  } catch {
    // editor open is best-effort
  }
  const action = await vscode.window.showInformationMessage(
    `FortiSOAR: created ${opts.displayName}. Configure credentials to run operations.`,
    "Configure Now",
  );
  if (action === "Configure Now") {
    await vscode.commands.executeCommand("fortisoar.configureConnector", { connectorName: opts.name });
  }
}

function titleCase(kebab: string): string {
  return kebab
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
