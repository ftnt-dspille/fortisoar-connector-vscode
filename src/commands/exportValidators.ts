// Pure pre-export validators. Run before the tarball is written to catch the
// "shipped a broken connector" failure mode that's invisible until upload.
// Each validator is filesystem-aware but doesn't spawn any process — pip
// dry-run or schema validation against a real ajv would balloon scope; the
// validators here cover the high-value structural checks.

import * as fs from "fs";
import * as path from "path";
import { InfoJson } from "../types";
import { parseOperationsPy } from "../python/pyparse";

export type Severity = "error" | "warning";

export interface ExportIssue {
  severity: Severity;
  code: string;
  message: string;
  file?: string;
}

export function validateConnectorForExport(connectorPath: string): ExportIssue[] {
  const issues: ExportIssue[] = [];

  const infoIssues = validateInfoJson(connectorPath);
  issues.push(...infoIssues);
  const info = readInfoJsonSafely(connectorPath);
  if (!info) return issues;

  issues.push(...validateOperationsRegistration(connectorPath, info));
  issues.push(...validateIcons(connectorPath, info));
  issues.push(...validateRequirements(connectorPath));
  issues.push(...validateNoSecrets(connectorPath));
  issues.push(...validateFolderName(connectorPath, info));

  return issues;
}

export function validateInfoJson(connectorPath: string): ExportIssue[] {
  const p = path.join(connectorPath, "info.json");
  if (!fs.existsSync(p)) {
    return [{ severity: "error", code: "info.missing", message: "info.json is missing.", file: "info.json" }];
  }
  let info: InfoJson;
  try {
    info = JSON.parse(fs.readFileSync(p, "utf8")) as InfoJson;
  } catch (e) {
    return [{ severity: "error", code: "info.parse", message: `info.json is not valid JSON: ${(e as Error).message}`, file: "info.json" }];
  }
  const issues: ExportIssue[] = [];
  for (const required of ["name", "version"] as const) {
    if (!info[required] || typeof info[required] !== "string") {
      issues.push({
        severity: "error",
        code: `info.${required}`,
        message: `info.json is missing required field "${required}".`,
        file: "info.json",
      });
    }
  }
  if (info.version && !/^\d+\.\d+\.\d+/.test(String(info.version))) {
    issues.push({
      severity: "warning",
      code: "info.version.format",
      message: `version "${info.version}" doesn't follow the X.Y.Z pattern FortiSOAR expects.`,
      file: "info.json",
    });
  }
  return issues;
}

function readInfoJsonSafely(connectorPath: string): InfoJson | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(connectorPath, "info.json"), "utf8")) as InfoJson;
  } catch {
    return undefined;
  }
}

export function validateOperationsRegistration(connectorPath: string, info: InfoJson): ExportIssue[] {
  const opsPath = path.join(connectorPath, "operations.py");
  if (!fs.existsSync(opsPath)) {
    return [{ severity: "error", code: "ops.missing", message: "operations.py is missing.", file: "operations.py" }];
  }
  const parsed = parseOperationsPy(fs.readFileSync(opsPath, "utf8"));
  if (!parsed.operationMap) return [];

  const registered = new Set(parsed.operations.map((o) => o.name));
  const declared = new Set((info.operations ?? []).map((o) => o.operation));

  const issues: ExportIssue[] = [];
  for (const name of declared) {
    // check_health is dispatched directly on the connector class, not via
    // operation_map, so missing entries here are fine.
    if (name === "check_health") continue;
    if (!registered.has(name)) {
      issues.push({
        severity: "error",
        code: "ops.unregistered",
        message: `operation "${name}" is declared in info.json but not registered in operation_map.`,
        file: "operations.py",
      });
    }
  }
  for (const name of registered) {
    if (!declared.has(name)) {
      issues.push({
        severity: "warning",
        code: "ops.unused",
        message: `handler "${name}" is in operation_map but not declared in info.json (won't appear in FortiSOAR UI).`,
        file: "info.json",
      });
    }
  }
  return issues;
}

export function validateIcons(connectorPath: string, info: InfoJson): ExportIssue[] {
  const issues: ExportIssue[] = [];
  for (const key of ["icon_small_name", "icon_large_name"] as const) {
    const v = (info as unknown as Record<string, unknown>)[key];
    if (typeof v !== "string" || v === "") continue;
    const iconPath = path.join(connectorPath, v);
    if (!fs.existsSync(iconPath)) {
      issues.push({
        severity: "warning",
        code: `icons.${key}`,
        message: `info.json references ${key}="${v}" but the file doesn't exist.`,
        file: v,
      });
    }
  }
  return issues;
}

export function validateRequirements(connectorPath: string): ExportIssue[] {
  const p = path.join(connectorPath, "requirements.txt");
  if (!fs.existsSync(p)) return [];
  const content = fs.readFileSync(p, "utf8");
  const issues: ExportIssue[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("-")) continue;
    if (/^[A-Za-z0-9_.\-+\[\]]+(?:\s*[<>=!~]=?\s*[^,\s]+(?:\s*,\s*[<>=!~]=?\s*[^,\s]+)*)?$/.test(line)) continue;
    issues.push({
      severity: "warning",
      code: "requirements.parse",
      message: `requirements.txt line ${i + 1} doesn't look like a valid pip requirement: ${line}`,
      file: "requirements.txt",
    });
  }
  return issues;
}

export function validateNoSecrets(connectorPath: string): ExportIssue[] {
  const issues: ExportIssue[] = [];
  const re = /\b(password|api_key|token|secret)\s*=\s*["']([^"']{4,})["']/gi;
  for (const rel of ["operations.py", "connector.py"]) {
    const p = path.join(connectorPath, rel);
    if (!fs.existsSync(p)) continue;
    const content = fs.readFileSync(p, "utf8");
    const matches = content.matchAll(re);
    for (const m of matches) {
      const value = m[2];
      if (/^(your[_\-].*|<.*>|x{3,}|\.{3,})$/i.test(value)) continue;
      issues.push({
        severity: "warning",
        code: "secrets.literal",
        message: `${rel} appears to contain a hardcoded ${m[1].toLowerCase()} ("${maskSecret(value)}"). Move it to config.`,
        file: rel,
      });
    }
  }
  return issues;
}

function maskSecret(v: string): string {
  if (v.length <= 4) return "*".repeat(v.length);
  return v.slice(0, 2) + "*".repeat(v.length - 4) + v.slice(-2);
}

export function validateFolderName(connectorPath: string, info: InfoJson): ExportIssue[] {
  const folder = path.basename(connectorPath);
  if (!info.name || folder === info.name) return [];
  return [{
    severity: "error",
    code: "folder.mismatch",
    message: `connector folder "${folder}" must match info.json name "${info.name}" — the engine imports by folder name.`,
  }];
}

export function countBySeverity(issues: ExportIssue[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const i of issues) {
    if (i.severity === "error") errors++;
    else warnings++;
  }
  return { errors, warnings };
}
