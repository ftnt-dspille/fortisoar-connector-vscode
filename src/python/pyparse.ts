// Lightweight parser for connector `operations.py` files. We don't want to
// shell out to Python or pull in a full Python AST library; we only need to
// know which operations the file declares so the CodeLens provider, the
// addOperation command, and the drift diagnostics can find them.
//
// Source of truth (in order):
//   1. The top-level `operation_map = { "name": handler, ... }` dict — every
//      generated connector has one, and the FortiSOAR runtime dispatches off
//      it. If present, we extract operation names + the `def <name>(...)`
//      lines that the names resolve to.
//   2. Fallback for hand-written connectors without an operation_map: any
//      top-level `def <name>(config, params)` is treated as an operation.

export interface OperationDef {
  // Operation name as seen by FortiSOAR (the dict key, or the def name).
  name: string;
  // 1-based line number of the `def` line. -1 if the handler isn't a top-level
  // def in this file (e.g. `"foo": some_module.foo`).
  defLine: number;
}

export interface OperationMapEntry {
  // 1-based line number of the operation_map dict line, e.g.
  //     "get_item": get_item,
  // for use when injecting new entries.
  mapLine: number;
  name: string;
  handlerExpr: string;
}

export interface ParseResult {
  operations: OperationDef[];
  // The operation_map dict, if present. Used by addOperation to know where to
  // inject a new entry.
  operationMap?: {
    // 1-based line of the `operation_map = {` line.
    headerLine: number;
    // 1-based line of the closing `}` line.
    closingLine: number;
    entries: OperationMapEntry[];
  };
}

const DEF_RE = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/;
const HANDLER_DEF_RE = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*config\s*,\s*params\s*[,\)]/;
const OP_MAP_HEADER_RE = /^\s*operation_map\s*=\s*\{/;
const OP_MAP_ENTRY_RE = /^\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*:\s*([A-Za-z_][A-Za-z0-9_.]*)\s*,?\s*(?:#.*)?$/;

export function parseOperationsPy(content: string): ParseResult {
  const lines = content.split(/\r?\n/);

  const defLines = new Map<string, number>();
  const topLevelHandlerDefs: OperationDef[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s/.test(line)) continue; // top-level only
    const m = line.match(DEF_RE);
    if (m) {
      defLines.set(m[1], i + 1);
      if (HANDLER_DEF_RE.test(line)) {
        topLevelHandlerDefs.push({ name: m[1], defLine: i + 1 });
      }
    }
  }

  const opMap = parseOperationMap(lines);
  if (opMap) {
    const operations: OperationDef[] = opMap.entries.map((e) => ({
      name: e.name,
      defLine: defLines.get(simpleName(e.handlerExpr)) ?? -1,
    }));
    return { operations, operationMap: opMap };
  }

  return { operations: topLevelHandlerDefs };
}

function simpleName(expr: string): string {
  const dot = expr.indexOf(".");
  return dot < 0 ? expr : expr.slice(0, dot);
}

function parseOperationMap(lines: string[]): ParseResult["operationMap"] {
  let headerLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (OP_MAP_HEADER_RE.test(lines[i])) {
      headerLine = i + 1;
      break;
    }
  }
  if (headerLine === -1) return undefined;

  let depth = 0;
  let closingLine = -1;
  for (let i = headerLine - 1; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          closingLine = i + 1;
          break;
        }
      }
    }
    if (closingLine !== -1) break;
  }
  if (closingLine === -1) return undefined;

  const entries: OperationMapEntry[] = [];
  for (let i = headerLine; i < closingLine - 1; i++) {
    const m = lines[i].match(OP_MAP_ENTRY_RE);
    if (m) {
      entries.push({ mapLine: i + 1, name: m[1], handlerExpr: m[2] });
    }
  }
  return { headerLine, closingLine, entries };
}
