// Docs contract (integration).
//
// docs-contract.json is the surface the workshop documentation is allowed to
// reference: command ids, the on-screen labels they render with, settings keys,
// view ids, and walkthrough step ids. Two things can rot it:
//
//   1. Someone edits `contributes` in package.json and forgets to regenerate.
//      -> caught by the "in sync with package.json" test.
//   2. The manifest declares something the running extension host never
//      actually registers (typo'd activation, command registered under a
//      different id).
//      -> caught by the "registered in a live host" tests.
//
// Together they mean: if this suite is green, every id and label the workshop
// docs cite is real and reachable in a real VSCode.
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

// out-test/test/integration -> repo root. `scripts/` is deliberately outside
// the TS program (plain CJS, no build step), so require it at runtime.
const repoRoot = path.resolve(__dirname, "..", "..", "..");
const contractPath = path.join(repoRoot, "docs-contract.json");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { buildContract } = require(path.join(repoRoot, "scripts", "emit-contract.js")) as {
  buildContract: (pkg: unknown) => unknown;
};

interface Contract {
  extensionId: string;
  commands: Record<string, { title: string; label: string }>;
  settings: string[];
  views: Array<{ container: string; id: string; name: string }>;
  menus: Record<string, Array<{ command: string; when: string | null; group: string | null }>>;
  walkthroughs: Array<{ id: string; title: string; steps: Array<{ id: string; title: string }> }>;
}

function readContract(): Contract {
  expect(fs.existsSync(contractPath), `docs-contract.json missing -- run \`npm run contract\``).to.equal(true);
  return JSON.parse(fs.readFileSync(contractPath, "utf8")) as Contract;
}

describe("Docs contract (integration)", function () {
  this.timeout(60000);

  let contract: Contract;
  let manifest: { contributes: Record<string, unknown>; publisher: string; name: string };

  before(async () => {
    contract = readContract();
    const ext = vscode.extensions.getExtension(contract.extensionId);
    expect(ext, `extension ${contract.extensionId} not loaded`).to.exist;
    if (!ext!.isActive) {
      await ext!.activate();
    }
    manifest = ext!.packageJSON;
  });

  it("is in sync with package.json contributes", () => {
    const regenerated = buildContract(manifest);
    // Compare the semantic payload, not formatting.
    expect(regenerated).to.deep.equal(
      JSON.parse(JSON.stringify(contract)),
      "docs-contract.json is stale -- run `npm run contract` and commit it, then " +
        "refresh the workshop's vendored copy (scripts/lint-docs-contract.py --refresh)",
    );
  });

  it("every contract command id is registered in a live extension host", async () => {
    const registered = await vscode.commands.getCommands(true);
    const missing = Object.keys(contract.commands).filter((id) => !registered.includes(id));
    expect(missing, `declared in the contract but never registered: ${missing.join(", ")}`).to.deep.equal([]);
  });

  it("every menu entry points at a command the contract knows", () => {
    const known = new Set(Object.keys(contract.commands));
    const orphans: string[] = [];
    for (const [where, items] of Object.entries(contract.menus)) {
      for (const item of items) {
        if (!known.has(item.command)) {
          orphans.push(`${where}: ${item.command}`);
        }
      }
    }
    expect(orphans, `menu entries with no matching command: ${orphans.join(", ")}`).to.deep.equal([]);
  });

  it("every contract settings key is a real configuration property", () => {
    const cfg = vscode.workspace.getConfiguration();
    const missing = contract.settings.filter((key) => cfg.inspect(key) === undefined);
    expect(missing, `settings in the contract with no configuration schema: ${missing.join(", ")}`).to.deep.equal([]);
  });

  it("every contract view id is contributed", () => {
    const contributed = new Set<string>();
    const views = (manifest.contributes as { views?: Record<string, Array<{ id: string }>> }).views ?? {};
    for (const items of Object.values(views)) {
      for (const v of items) {
        contributed.add(v.id);
      }
    }
    for (const v of contract.views) {
      expect(contributed.has(v.id), `view ${v.id} not contributed`).to.equal(true);
    }
  });

  // The workshop's "Install the VSCode Extension" page documents the walkthrough
  // as a table of steps. If a step is renamed, reordered, or dropped, that table
  // silently lies. Pin the ids and their order here; the docs linter checks the
  // titles against this same contract.
  it("the getStarted walkthrough has the documented steps, in order", () => {
    const wt = contract.walkthroughs.find((w) => w.id === "getStarted");
    expect(wt, "walkthrough `getStarted` missing").to.exist;
    expect(wt!.steps.map((s) => s.id)).to.deep.equal([
      "openFolder",
      "setupPython",
      "getConnector",
      "configure",
      "run",
      "debug",
      "tests",
      "export",
    ]);
  });

  // A walkthrough button labelled with *another* command's label is a
  // documentation bug shipped inside the extension -- the reader is told to
  // click one thing and gets another. Abbreviating is fine ("Install Sample"
  // for "Install Sample Connector"); wearing a different command's name is not.
  it("walkthrough buttons are not labelled with a different command's label", () => {
    const labels = new Map<string, string>(); // lowercased label -> command id
    for (const [id, c] of Object.entries(contract.commands)) {
      labels.set(c.label.toLowerCase(), id);
    }
    const contributed = (manifest.contributes as {
      walkthroughs?: Array<{ id: string; steps: Array<{ id: string; description: string }> }>;
    }).walkthroughs ?? [];

    const problems: string[] = [];
    for (const w of contributed) {
      for (const step of w.steps) {
        // `[Label](command:some.id)` -- the rendered button. Its text must match
        // the command's own label.
        const linkRe = /\[([^\]]+)\]\(command:([\w.]+)\)/g;
        let m: RegExpExecArray | null;
        while ((m = linkRe.exec(step.description)) !== null) {
          const [, text, cmdId] = m;
          const known = contract.commands[cmdId];
          if (!known) {
            continue; // built-in commands like vscode.openFolder
          }
          const owner = labels.get(text.toLowerCase());
          if (owner && owner !== cmdId) {
            problems.push(
              `${w.id}/${step.id}: button "${text}" invokes ${cmdId} ` +
                `("${known.label}") but "${text}" is ${owner}'s label`,
            );
          }
        }
      }
    }
    expect(problems, `walkthrough buttons disagree with command labels:\n  ${problems.join("\n  ")}`).to.deep.equal(
      [],
    );
  });
});
