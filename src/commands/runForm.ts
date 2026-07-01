import * as vscode from "vscode";
import { InfoJsonParam } from "../types";
import { ResolvedTarget } from "./run";

export type FieldKind = "checkbox" | "number" | "password" | "select" | "json" | "text";

export function fieldKind(p: InfoJsonParam): FieldKind {
  const t = (p.type ?? "").toLowerCase();
  if (t === "checkbox" || t === "boolean") return "checkbox";
  if (t === "integer" || t === "number") return "number";
  if (t === "password") return "password";
  if (t === "json" || t === "object" || t === "array") return "json";
  if (Array.isArray(p.options) && p.options.length > 0) return "select";
  return "text";
}

interface OptionEntry {
  value: string;
  title: string;
}

function normalizeOptions(opts: unknown[] | undefined): OptionEntry[] {
  if (!Array.isArray(opts)) return [];
  return opts.map((o) => {
    if (typeof o === "string") return { value: o, title: o };
    if (o && typeof o === "object") {
      const obj = o as Record<string, unknown>;
      const v = String(obj.value ?? obj.name ?? "");
      return { value: v, title: String(obj.title ?? obj.label ?? v) };
    }
    return { value: String(o), title: String(o) };
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function prefillValue(p: InfoJsonParam, prefill: Record<string, unknown> | undefined): unknown {
  if (prefill && Object.prototype.hasOwnProperty.call(prefill, p.name)) {
    return prefill[p.name];
  }
  return p.value;
}

function valueToInputString(v: unknown, kind: FieldKind): string {
  if (v === undefined || v === null) return "";
  if (kind === "json") {
    return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  }
  if (kind === "checkbox") {
    return v === true || v === "true" || v === 1 || v === "1" ? "true" : "false";
  }
  return typeof v === "string" ? v : String(v);
}

export interface RenderInput {
  title: string;
  description?: string;
  params: InfoJsonParam[];
  prefill: Record<string, unknown> | undefined;
  cspSource?: string;
  nonce?: string;
  mode?: "run" | "config";
  // Names of password fields that already have a value stored in SecretStorage.
  // Form renders an empty input with a "(saved – leave blank to keep)" placeholder
  // for these, and the submit handler treats blank-on-submit as "don't overwrite".
  savedSecretFields?: string[];
  // Show a "Test Connection" button (config mode only). The host runs the
  // connector's check_health against the unsaved form values and posts back
  // { type: 'testResult', ok, reason } to update the inline banner.
  supportsTestConnection?: boolean;
}

export function renderForm(input: RenderInput): string {
  const { title, description, params, prefill, cspSource, nonce, mode, savedSecretFields, supportsTestConnection } = input;
  const savedSecrets = new Set(savedSecretFields ?? []);
  const isConfig = mode === "config";
  const intent = isConfig ? "Configure" : "Launch";
  const csp =
    cspSource && nonce
      ? `default-src 'none'; img-src ${cspSource}; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`
      : "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';";

  function renderField(p: InfoJsonParam): string {
    const kind = fieldKind(p);
    const id = `f_${p.name}`;
    const label = escapeHtml(p.title ?? p.name);
    const required = p.required ? " <span class=\"req\">*</span>" : "";
    const help = p.tooltip || p.description ? `<div class="help">${escapeHtml(String(p.tooltip ?? p.description))}</div>` : "";
    const meta = `<label for="${id}">${label}${required} <span class="meta">${escapeHtml(p.name)}${p.type ? ` · ${escapeHtml(p.type)}` : ""}</span></label>`;
    const raw = prefillValue(p, prefill);
    const v = valueToInputString(raw, kind);

    let control: string;
    switch (kind) {
      case "checkbox":
        control = `<input type="checkbox" id="${id}" name="${escapeHtml(p.name)}" data-kind="checkbox" ${p.required ? `data-required="1"` : ""} ${v === "true" ? "checked" : ""} />`;
        break;
      case "number":
        control = `<input type="number" id="${id}" name="${escapeHtml(p.name)}" data-kind="number" value="${escapeHtml(v)}" ${p.required ? `required data-required="1"` : ""} />`;
        break;
      case "password": {
        const hasSaved = savedSecrets.has(p.name);
        const placeholder = hasSaved ? "(saved – leave blank to keep)" : "";
        const pwValue = hasSaved ? "" : escapeHtml(v);
        const dataSaved = hasSaved ? ` data-saved="1"` : "";
        control = `<input type="password" id="${id}" name="${escapeHtml(p.name)}" data-kind="password"${dataSaved} value="${pwValue}" placeholder="${escapeHtml(placeholder)}" autocomplete="new-password" ${p.required && !hasSaved ? "required" : ""} ${p.required ? `data-required="1"` : ""} />`;
        break;
      }
      case "select": {
        const opts = normalizeOptions(p.options);
        const selOpts = opts
          .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === v ? "selected" : ""}>${escapeHtml(o.title)}</option>`)
          .join("");
        control = `<select id="${id}" name="${escapeHtml(p.name)}" data-kind="select" ${p.required ? `data-required="1"` : ""}>${p.required ? "" : '<option value=""></option>'}${selOpts}</select>`;
        break;
      }
      case "json":
        control = `<textarea id="${id}" name="${escapeHtml(p.name)}" data-kind="json" rows="6" placeholder="JSON object or array" ${p.required ? `required data-required="1"` : ""}>${escapeHtml(v)}</textarea>`;
        break;
      default:
        control = `<input type="text" id="${id}" name="${escapeHtml(p.name)}" data-kind="text" value="${escapeHtml(v)}" ${p.required ? `required data-required="1"` : ""} />`;
    }

    // Render any conditional groups: each key in `onchange` maps to a list of
    // sub-fields shown only when this field's value equals that key. Groups
    // can themselves contain fields with their own onchange — recurse.
    let conditionalGroups = "";
    if (p.onchange) {
      for (const [whenValue, subFields] of Object.entries(p.onchange)) {
        const groupBody = subFields.map(renderField).join("\n");
        conditionalGroups += `<div class="onchange-group" data-parent="${escapeHtml(p.name)}" data-when="${escapeHtml(whenValue)}">${groupBody}</div>`;
      }
    }

    return `<div class="field">${meta}${control}${help}</div>${conditionalGroups}`;
  }

  const fields = params.map(renderField).join("\n");

  const noParams = params.length === 0
    ? '<p class="empty">This operation takes no parameters.</p>'
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 1rem 1.25rem; max-width: 720px; margin: 0 auto; }
  h1 { font-size: 1.1rem; margin: 0 0 0.25rem; }
  .desc { color: var(--vscode-descriptionForeground); margin: 0 0 1rem; }
  .field { margin-bottom: 0.9rem; }
  label { display: block; font-weight: 600; margin-bottom: 0.25rem; }
  .meta { font-weight: normal; color: var(--vscode-descriptionForeground); font-size: 0.85em; }
  .req { color: var(--vscode-errorForeground); }
  .help { color: var(--vscode-descriptionForeground); font-size: 0.85em; margin-top: 0.2rem; }
  .onchange-group { display: none; padding-left: 0.85rem; border-left: 2px solid var(--vscode-input-border, var(--vscode-panel-border)); margin: 0 0 0.5rem; }
  .onchange-group.active { display: block; }
  input[type="text"], input[type="number"], input[type="password"], select, textarea {
    width: 100%; box-sizing: border-box; padding: 0.35rem 0.5rem;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, transparent); border-radius: 2px;
    font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
  }
  textarea { font-family: var(--vscode-editor-font-family); }
  input:focus, select:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .actions { display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 1.25rem; padding-top: 0.75rem; border-top: 1px solid var(--vscode-panel-border); }
  button { padding: 0.4rem 1rem; border: none; cursor: pointer; border-radius: 2px; font-size: 0.95em; }
  .primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .primary:hover { background: var(--vscode-button-hoverBackground); }
  .secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .error { color: var(--vscode-errorForeground); margin-top: 0.5rem; min-height: 1.2em; }
  .empty { color: var(--vscode-descriptionForeground); font-style: italic; }
  .debug-banner { background: var(--vscode-inputValidation-warningBackground, rgba(255,170,0,0.15)); border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(255,170,0,0.5)); color: var(--vscode-foreground); padding: 0.4rem 0.6rem; border-radius: 2px; margin: 0 0 1rem; font-size: 0.9em; }
  /* Banners use a subtle tint with a colored left bar — VSCode doesn't ship
   * dedicated success-background tokens, so we layer rgba on the editor
   * background and pull the accent from the icon-foreground tokens. Keeps
   * legibility consistent across light / dark / high-contrast themes. */
  .test-banner { display: none; padding: 0.5rem 0.75rem 0.5rem 0.85rem; border-radius: 2px; margin: 0 0 1rem; font-size: 0.9em; color: var(--vscode-foreground); background: var(--vscode-editorWidget-background, rgba(127,127,127,0.08)); border-left: 3px solid transparent; }
  .test-banner.pending { display: block; border-left-color: var(--vscode-editorInfo-foreground, #408cd0); }
  .test-banner.ok { display: block; border-left-color: var(--vscode-testing-iconPassed, var(--vscode-debugIcon-startForeground, #5dca5d)); }
  .test-banner.fail { display: block; border-left-color: var(--vscode-editorError-foreground, var(--vscode-errorForeground, #d04040)); }
</style>
</head>
<body>
  <h1>${escapeHtml(intent)}: ${escapeHtml(title)}</h1>
  ${description ? `<p class="desc">${escapeHtml(description)}</p>` : ""}
  ${isConfig ? '<p class="desc">Saved values are written to <code>.fortisoar/local_data.json</code> in the workspace and used as the connector\'s “default” config when running operations.</p>' : ""}
  <form id="form">
    ${fields}
    ${noParams}
    <div class="error" id="error"></div>
    <div class="test-banner" id="test-banner"></div>
    <div class="actions">
      <button type="button" class="secondary" id="cancel">Cancel</button>
      ${isConfig && supportsTestConnection
        ? '<button type="button" class="secondary" id="test" title="Run check_health against the values currently in the form (without saving)">Test Connection</button>'
        : ""}
      ${isConfig
        ? '<button type="submit" class="primary" id="save">Save</button>'
        : `<button type="button" class="secondary" id="debug" title="Run with debugger attached (debugpy)">Debug</button>
      <button type="submit" class="primary" id="run">Run</button>`}
    </div>
  </form>
<script ${nonce ? `nonce="${nonce}"` : ""}>
  const vscode = acquireVsCodeApi();
  const form = document.getElementById('form');
  const errEl = document.getElementById('error');
  document.getElementById('cancel').addEventListener('click', () => {
    vscode.postMessage({ type: 'cancel' });
  });
  // Show only the onchange groups whose parent field's current value matches
  // their data-when. Re-run on every input change so nested groups settle.
  function updateConditionalVisibility() {
    for (const group of form.querySelectorAll('.onchange-group')) {
      const parent = form.querySelector('[name="' + group.dataset.parent + '"]');
      const parentVal = parent ? (parent.dataset.kind === 'checkbox' ? String(parent.checked) : parent.value) : '';
      group.classList.toggle('active', parentVal === group.dataset.when);
    }
    // Sync the disabled attribute so the browser's native required-validation
    // ignores fields nested in inactive groups — otherwise Save is blocked
    // because the hidden 'required' input is invalid from the browser's POV.
    for (const el of form.querySelectorAll('[data-kind]')) {
      el.disabled = !isVisible(el);
    }
  }
  function isVisible(el) {
    let n = el;
    while (n && n !== form) {
      if (n.classList && n.classList.contains('onchange-group') && !n.classList.contains('active')) return false;
      n = n.parentElement;
    }
    return true;
  }
  form.addEventListener('input', updateConditionalVisibility);
  form.addEventListener('change', updateConditionalVisibility);
  updateConditionalVisibility();
  function collect() {
    errEl.textContent = '';
    const out = {};
    const missing = [];
    for (const el of form.querySelectorAll('[data-kind]')) {
      // Skip fields nested under an inactive onchange group — they're hidden,
      // not user-editable, and shouldn't be submitted or required-validated.
      if (!isVisible(el)) continue;
      const name = el.name;
      const kind = el.dataset.kind;
      const required = el.dataset.required === '1';
      const savedSecret = el.dataset.saved === '1';
      let v;
      let provided = true;
      if (kind === 'checkbox') {
        v = el.checked;
        // For required checkboxes, "must be checked" matches HTML5 semantics.
        provided = !required || el.checked === true;
      } else if (kind === 'number') {
        if (el.value === '') { provided = false; }
        else {
          const n = Number(el.value);
          if (!Number.isFinite(n)) { errEl.textContent = name + ': not a number'; return null; }
          v = n;
        }
      } else if (kind === 'json') {
        if (el.value.trim() === '') { provided = false; }
        else {
          try { v = JSON.parse(el.value); }
          catch (e) { errEl.textContent = name + ': invalid JSON — ' + e.message; return null; }
        }
      } else if (kind === 'password') {
        // Empty + already-saved means "keep existing secret" — counts as provided
        // for required-field purposes but doesn't emit a value.
        if (el.value === '') {
          provided = savedSecret;
        } else {
          v = el.value;
        }
      } else {
        if (el.value === '') { provided = false; }
        else { v = el.value; }
      }
      if (required && !provided) {
        missing.push(name);
        continue;
      }
      if (v !== undefined) {
        out[name] = v;
      }
    }
    if (missing.length > 0) {
      errEl.textContent = 'Required field' + (missing.length === 1 ? '' : 's') + ' missing: ' + missing.join(', ');
      return null;
    }
    return out;
  }
  const debugBtn = document.getElementById('debug');
  if (debugBtn) {
    debugBtn.addEventListener('click', () => {
      const params = collect();
      if (params !== null) vscode.postMessage({ type: 'submit', params, debug: true });
    });
  }
  const testBtn = document.getElementById('test');
  const testBanner = document.getElementById('test-banner');
  function setTestBanner(cls, text) {
    testBanner.className = 'test-banner ' + cls;
    testBanner.textContent = text;
  }
  if (testBtn) {
    testBtn.addEventListener('click', () => {
      const params = collect();
      if (params === null) return;
      testBtn.disabled = true;
      setTestBanner('pending', 'Testing connection…');
      vscode.postMessage({ type: 'test', params });
    });
  }
  const saveBtn = document.getElementById('save');
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg) return;
    if (msg.type === 'testResult') {
      if (testBtn) testBtn.disabled = false;
      if (msg.ok) {
        setTestBanner('ok', 'Connection OK.');
      } else {
        setTestBanner('fail', 'Connection failed: ' + (msg.reason || 'unknown error'));
      }
    } else if (msg.type === 'saveResult') {
      if (saveBtn) saveBtn.disabled = false;
      if (msg.ok) {
        setTestBanner('ok', msg.reason ? 'Saved. Connection OK.' : 'Saved successfully.');
      } else {
        setTestBanner('fail', 'Saved. Connection failed: ' + (msg.reason || 'unknown error'));
      }
    }
  });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const params = collect();
    if (params !== null) {
      if (saveBtn) saveBtn.disabled = true;
      setTestBanner('pending', 'Saving and checking connection…');
      vscode.postMessage({ type: 'submit', params, debug: false });
    }
  });
</script>
</body>
</html>`;
}

function nonceStr(): string {
  let s = "";
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

export interface WebviewSubmission {
  params: Record<string, unknown>;
  debug: boolean;
}

export async function collectParamsViaWebview(
  target: ResolvedTarget,
  prefill: Record<string, unknown> | undefined,
): Promise<WebviewSubmission | undefined> {
  const panel = vscode.window.createWebviewPanel(
    "fortisoar.runForm",
    `Launch: ${target.info.name} · ${target.operation.title ?? target.operation.operation}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  const nonce = nonceStr();
  panel.webview.html = renderForm({
    title: `${target.operation.title ?? target.operation.operation}`,
    description: target.operation.description,
    params: target.operation.parameters ?? [],
    prefill,
    cspSource: panel.webview.cspSource,
    nonce,
  });

  return new Promise<WebviewSubmission | undefined>((resolve) => {
    let resolved = false;
    const finish = (v: WebviewSubmission | undefined) => {
      if (resolved) return;
      resolved = true;
      resolve(v);
      panel.dispose();
    };
    panel.webview.onDidReceiveMessage(
      (msg: { type?: string; params?: Record<string, unknown>; debug?: boolean }) => {
        if (msg?.type === "submit") finish({ params: msg.params ?? {}, debug: msg.debug === true });
        else if (msg?.type === "cancel") finish(undefined);
      },
    );
    panel.onDidDispose(() => finish(undefined));
  });
}
