import * as vscode from "vscode";

const KEY_PREFIX = "fortisoar:secret";

// Wraps vscode.SecretStorage. The underlying API can throw when the OS
// keychain is locked, unavailable (e.g. no Keychain Access on macOS Recovery,
// no libsecret on a stripped-down Linux container), or rate-limited. We
// translate those into a single user-facing toast (once per session) and
// return a sentinel for callers to interpret:
//   - get():  returns undefined on error so the call site treats it as "no
//             saved secret" — UX-equivalent to "first run, you must configure"
//             rather than crashing the run path.
//   - set()/delete(): throws SecretStoreError so callers (configureConnector,
//                     removeConnector) can fail visibly — silently dropping a
//                     password save would be worse than a clear error.
export class SecretStoreError extends Error {
  constructor(public readonly op: "get" | "set" | "delete", cause: unknown) {
    super(`SecretStorage ${op} failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "SecretStoreError";
  }
}

export class SecretStore {
  private warned = false;
  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly output?: vscode.OutputChannel,
  ) {}

  private key(connector: string, configName: string, field: string): string {
    return `${KEY_PREFIX}:${connector}:${configName}:${field}`;
  }

  private warnOnce(op: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    this.output?.appendLine(`[secrets] ${op} failed: ${msg}`);
    if (this.warned) return;
    this.warned = true;
    void vscode.window.showWarningMessage(
      `FortiSOAR: OS keychain is unavailable (${msg}). Saved passwords cannot be read or written until it's unlocked.`,
    );
  }

  async get(connector: string, field: string, configName = "default"): Promise<string | undefined> {
    try {
      return await this.secrets.get(this.key(connector, configName, field));
    } catch (e) {
      this.warnOnce("get", e);
      return undefined;
    }
  }

  async set(connector: string, field: string, value: string, configName = "default"): Promise<void> {
    try {
      await this.secrets.store(this.key(connector, configName, field), value);
    } catch (e) {
      this.warnOnce("set", e);
      throw new SecretStoreError("set", e);
    }
  }

  async delete(connector: string, field: string, configName = "default"): Promise<void> {
    try {
      await this.secrets.delete(this.key(connector, configName, field));
    } catch (e) {
      // Delete is best-effort: stale keychain entries on remove are not worth
      // blocking the unregister flow over.
      this.warnOnce("delete", e);
    }
  }

  async getAll(
    connector: string,
    fieldNames: string[],
    configName = "default",
  ): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const f of fieldNames) {
      const v = await this.get(connector, f, configName);
      if (v !== undefined) {
        out[f] = v;
      }
    }
    return out;
  }

  async hasAllRequired(
    connector: string,
    requiredFieldNames: string[],
    configName = "default",
  ): Promise<boolean> {
    for (const f of requiredFieldNames) {
      const v = await this.get(connector, f, configName);
      if (v === undefined || v === "") {
        return false;
      }
    }
    return true;
  }

  async deleteAll(connector: string, fieldNames: string[], configName = "default"): Promise<void> {
    for (const f of fieldNames) {
      await this.delete(connector, f, configName);
    }
  }
}
