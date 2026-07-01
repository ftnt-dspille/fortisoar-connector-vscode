// Standard error-modal helpers. Every failure path that has useful detail in
// the FortiSOAR output channel should use `showErrorWithOutput` so users get
// a one-click "Show Output" button — the alternative is a generic toast that
// leaves them hunting for the channel manually.

import * as vscode from "vscode";

const SHOW_OUTPUT = "Show Output";

export async function showErrorWithOutput(
  message: string,
  output: vscode.OutputChannel,
): Promise<void> {
  const choice = await vscode.window.showErrorMessage(message, SHOW_OUTPUT);
  if (choice === SHOW_OUTPUT) {
    output.show(true);
  }
}

export async function showWarningWithOutput(
  message: string,
  output: vscode.OutputChannel,
): Promise<void> {
  const choice = await vscode.window.showWarningMessage(message, SHOW_OUTPUT);
  if (choice === SHOW_OUTPUT) {
    output.show(true);
  }
}
