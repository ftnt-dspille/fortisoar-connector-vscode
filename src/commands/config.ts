import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Store } from "../store";
import { SecretStore } from "../secretStore";
import { InfoJson, InfoJsonParam } from "../types";
import { fieldKind, renderForm } from "./runForm";

const DEFAULT_CONFIG_NAME = "default";

export interface TestConnectionResult {
  ok: boolean;
  reason?: string;
}

// Runs a connection test against unsaved form values. Receives the configure
// form's current submission, returns a pass/fail. Caller wires it to the
// engine's check_health entrypoint.
export type TestConnectionFn = (
  values: Record<string, unknown>,
) => Promise<TestConnectionResult>;

function nonceStr(): string {
  let s = "";
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export async function configureConnector(
  store: Store,
  secrets: SecretStore,
  connectorName: string | undefined,
  testConnection?: (info: InfoJson, reg: { name: string; path: string }) => TestConnectionFn,
): Promise<void> {
  const reg = connectorName ? store.find(connectorName) : await pickConnector(store);
  if (!reg) {
    return;
  }
  const infoPath = path.join(reg.path, "info.json");
  if (!fs.existsSync(infoPath)) {
    vscode.window.showErrorMessage(`FortiSOAR: info.json missing for ${reg.name}.`);
    return;
  }
  const info = JSON.parse(fs.readFileSync(infoPath, "utf8")) as InfoJson;
  const fields = info.configuration?.fields ?? [];
  if (fields.length === 0) {
    vscode.window.showInformationMessage(`FortiSOAR: ${reg.name} declares no configuration fields.`);
    return;
  }

  const passwordNames = fields.filter((f) => fieldKind(f) === "password").map((f) => f.name);
  const savedSecretFields: string[] = [];
  for (const n of passwordNames) {
    const v = await secrets.get(reg.name, n);
    if (v !== undefined && v !== "") savedSecretFields.push(n);
  }

  const prefill = store.getConfig(reg.name);
  // Build a tester that merges saved secrets in for any password fields the
  // user left blank -- so "leave blank to keep" works for Test Connection too.
  const tester: TestConnectionFn | undefined = testConnection
    ? async (formValues) => {
        const merged: Record<string, unknown> = { ...formValues };
        for (const n of passwordNames) {
          if (merged[n] === undefined || merged[n] === "") {
            const v = await secrets.get(reg.name, n);
            if (v !== undefined) merged[n] = v;
          }
        }
        return testConnection(info, reg)(merged);
      }
    : undefined;
  await collectViaWebview(
    reg.name,
    info.label ?? reg.name,
    fields,
    prefill,
    savedSecretFields,
    tester,
    async (submission) => {
      // Split: password fields -> SecretStorage. Others -> local_data.json.
      const nonSecret: Record<string, unknown> = {};
      const secretValues: Record<string, string> = {};
      for (const f of fields) {
        if (!Object.prototype.hasOwnProperty.call(submission, f.name)) continue;
        const v = submission[f.name];
        if (fieldKind(f) === "password") {
          secretValues[f.name] = String(v);
        } else {
          nonSecret[f.name] = v;
        }
      }
      store.setConfig(reg.name, nonSecret);
      for (const [name, value] of Object.entries(secretValues)) {
        await secrets.set(reg.name, name, value);
      }
      if (tester) {
        return tester(submission);
      }
      return { ok: true };
    },
  );
}

async function pickConnector(store: Store) {
  const items = store.list().map((c) => ({ label: c.name, description: c.version, detail: c.path, c }));
  if (items.length === 0) {
    vscode.window.showInformationMessage("FortiSOAR: no connectors imported.");
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(items, { title: "Configure which connector?" });
  return picked?.c;
}

async function collectViaWebview(
  connectorName: string,
  label: string,
  fields: InfoJsonParam[],
  prefill: Record<string, unknown> | undefined,
  savedSecretFields: string[],
  tester: TestConnectionFn | undefined,
  onSave: (values: Record<string, unknown>) => Promise<TestConnectionResult>,
): Promise<void> {
  const panel = vscode.window.createWebviewPanel(
    "fortisoar.configForm",
    `Configure: ${connectorName}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  const nonce = nonceStr();
  panel.webview.html = renderForm({
    title: label,
    description: `Connector configuration (single "${DEFAULT_CONFIG_NAME}" config -- multi-config is a v2 feature). Password fields are stored in your OS keychain via VSCode SecretStorage; other fields are written to .fortisoar/local_data.json.`,
    params: fields,
    prefill,
    cspSource: panel.webview.cspSource,
    nonce,
    mode: "config",
    savedSecretFields,
    supportsTestConnection: !!tester,
  });
  return new Promise<void>((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      resolve();
      panel.dispose();
    };
    panel.webview.onDidReceiveMessage(async (msg: { type?: string; params?: Record<string, unknown> }) => {
      if (msg?.type === "submit") {
        try {
          const result = await onSave(msg.params ?? {});
          panel.webview.postMessage({ type: "saveResult", ok: result.ok, reason: result.reason });
        } catch (e) {
          panel.webview.postMessage({
            type: "saveResult",
            ok: false,
            reason: (e as Error).message ?? String(e),
          });
        }
      } else if (msg?.type === "cancel") {
        finish();
      } else if (msg?.type === "test" && tester) {
        try {
          const result = await tester(msg.params ?? {});
          panel.webview.postMessage({ type: "testResult", ok: result.ok, reason: result.reason });
        } catch (e) {
          panel.webview.postMessage({
            type: "testResult",
            ok: false,
            reason: (e as Error).message ?? String(e),
          });
        }
      }
    });
    panel.onDidDispose(() => finish());
  });
}
