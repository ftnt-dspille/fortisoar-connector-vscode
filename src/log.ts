// Visual helpers for the FortiSOAR output channel. Combined with
// `createLogOutputChannel` (which auto-prefixes timestamps + a level badge),
// these give the user a scannable view of what the extension is doing
// without forcing every call site to learn a structured-log API.
//
// Keep glyphs ASCII-safe-on-Windows: VSCode's Output panel uses the workbench
// font, so emoji and box-drawing render fine on every platform we ship to.

import * as vscode from "vscode";

export const GLYPHS = {
  run: "▶",
  ok: "✓",
  fail: "✗",
  warn: "⚠",
  info: "ℹ",
  pkg: "📦",
  py: "🐍",
  arrow: "→",
  bullet: "•",
};

const RULE = "─".repeat(60);

// Route a line to LogOutputChannel.debug when the channel supports it (so the
// user can hide it with the panel's level filter), else fall back to a plain
// appendLine. Use for diagnostic chatter that's nice on a hot path but not
// useful 95% of the time (preflight result, venv state, full pip command).
export function logDebug(ch: vscode.OutputChannel, message: string): void {
  const log = (ch as Partial<vscode.LogOutputChannel>).debug;
  if (typeof log === "function") {
    log.call(ch, message);
  } else {
    ch.appendLine(message);
  }
}

export function logSection(ch: vscode.OutputChannel, title: string): void {
  ch.appendLine("");
  ch.appendLine(`┌── ${title} ${"─".repeat(Math.max(2, RULE.length - title.length - 4))}`);
}

export function logSectionEnd(ch: vscode.OutputChannel): void {
  ch.appendLine(`└${RULE}`);
}

export function logCommand(ch: vscode.OutputChannel, cmd: string, args: string[]): void {
  ch.appendLine(`  ${GLYPHS.arrow} ${cmd} ${args.join(" ")}`);
}

export function logStep(ch: vscode.OutputChannel, message: string): void {
  ch.appendLine(`  ${GLYPHS.bullet} ${message}`);
}

export function logResult(
  ch: vscode.OutputChannel,
  ok: boolean,
  message: string,
  elapsedMs?: number,
): void {
  const glyph = ok ? GLYPHS.ok : GLYPHS.fail;
  const t = elapsedMs !== undefined ? `  (${formatElapsed(elapsedMs)})` : "";
  ch.appendLine(`  ${glyph} ${message}${t}`);
}

export function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return `${min}m${sec}s`;
}

// Time a block and emit a result line. Returns whatever the block returned.
export async function timed<T>(
  ch: vscode.OutputChannel,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const start = Date.now();
  try {
    const r = await fn();
    logResult(ch, true, label, Date.now() - start);
    return r;
  } catch (e) {
    logResult(ch, false, label, Date.now() - start);
    throw e;
  }
}
