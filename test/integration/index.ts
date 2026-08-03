import * as path from "path";
import * as fs from "fs";
import Mocha from "mocha";
import { glob } from "glob";

export async function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 60000 });
  // Lets a single suite run in isolation -- the golden path alone takes minutes,
  // so iterating on it shouldn't mean re-running the debug tests too.
  if (process.env.FORTISOAR_ITEST_GREP) {
    mocha.grep(process.env.FORTISOAR_ITEST_GREP);
  }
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
