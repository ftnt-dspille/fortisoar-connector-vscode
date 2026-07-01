import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export function makeTmpDir(prefix = "fortisoar-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmrf(p: string): void {
  if (fs.existsSync(p)) {
    fs.rmSync(p, { recursive: true, force: true });
  }
}

export function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function writeJson(file: string, data: unknown): void {
  writeFile(file, JSON.stringify(data, null, 2));
}

export function readJson<T = unknown>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function setWorkspaceRoot(root: string): void {
  // Defer require so the mock is loaded by setup.ts first.
  const vscode = require("vscode") as typeof import("../test/mocks/vscode");
  (vscode.workspace as unknown as { workspaceFolders: unknown }).workspaceFolders = [
    { uri: { fsPath: root }, name: path.basename(root), index: 0 },
  ];
}

export function fixtureDir(): string {
  // Sibling PyCharm repo fixture — copied at test setup if needed.
  return path.resolve(__dirname, "..", "..", "..", "connector-pycharm-plugin-release.3.0.0", "src", "test", "resources", "fixtures", "connectors");
}

export function helloWorldTgz(): string {
  return path.join(fixtureDir(), "hello-world-1.0.1.tgz");
}

export function makeConnectorDir(root: string, info: object, extraFiles: Record<string, string> = {}): string {
  const dir = path.join(root, (info as { name: string }).name);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, "info.json"), info);
  for (const [rel, content] of Object.entries(extraFiles)) {
    writeFile(path.join(dir, rel), content);
  }
  return dir;
}

export function resetVscodeMock(): void {
  const vscode = require("vscode") as typeof import("../test/mocks/vscode");
  vscode._resetMocks();
}
