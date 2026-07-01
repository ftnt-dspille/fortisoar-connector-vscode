import * as path from "path";
import * as fs from "fs";
import Mocha from "mocha";
import { glob } from "glob";

export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 60000 });
  const testsRoot = __dirname;
  const files = await glob("**/*.itest.js", { cwd: testsRoot });
  for (const f of files) {
    mocha.addFile(path.resolve(testsRoot, f));
  }
  return new Promise<void>((resolve, reject) => {
    try {
      mocha.run((failures) => (failures ? reject(new Error(`${failures} failing`)) : resolve()));
    } catch (e) {
      reject(e);
    }
  });
}

// Reference fs to keep typecheck happy when test files are absent.
void fs;
