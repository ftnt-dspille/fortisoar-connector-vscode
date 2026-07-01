/**
 * Drift guards on package.json contributions. These catch silent regressions
 * (someone moves the view back to explorer, deletes the icon, renames the
 * container) that wouldn't otherwise show up in unit tests.
 */
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";

const PKG = require("../../../package.json") as {
  contributes: {
    viewsContainers?: { activitybar?: Array<{ id: string; title: string; icon: string }> };
    views?: Record<string, Array<{ id: string; name: string }>>;
  };
};
const ROOT = path.resolve(__dirname, "..", "..", "..");

describe("package.json — activity bar contribution", () => {
  it("declares a 'fortisoar' activity bar container", () => {
    const containers = PKG.contributes.viewsContainers?.activitybar ?? [];
    const c = containers.find((x) => x.id === "fortisoar");
    expect(c, "fortisoar activity bar container missing").to.exist;
    expect(c?.title).to.equal("FortiSOAR");
  });

  it("the activity bar icon file ships with the extension", () => {
    const containers = PKG.contributes.viewsContainers?.activitybar ?? [];
    const c = containers.find((x) => x.id === "fortisoar");
    expect(c?.icon).to.match(/\.svg$/);
    expect(fs.existsSync(path.join(ROOT, c!.icon))).to.equal(true);
  });

  it("hosts the connectors view in the activity bar container, not Explorer", () => {
    const inFortisoar = (PKG.contributes.views?.fortisoar ?? []).map((v) => v.id);
    const inExplorer = (PKG.contributes.views?.explorer ?? []).map((v) => v.id);
    expect(inFortisoar).to.include("fortisoarConnectors");
    expect(inExplorer).to.not.include("fortisoarConnectors");
  });
});

describe("package.json — walkthrough entry points (non-command-palette)", () => {
  // Most users won't know the command palette. Make sure there's always a
  // visible, clickable way back into the walkthrough — both as a title-bar
  // button on the FortiSOAR view, and as a link in each welcome view.
  const PKG2 = require("../../../package.json") as {
    contributes: {
      menus?: { "view/title"?: Array<{ command: string; when?: string; group?: string }> };
      viewsWelcome?: Array<{ view: string; contents: string; when?: string }>;
    };
  };

  it("exposes a view/title button for fortisoar.openWalkthrough on the connectors view", () => {
    const items = PKG2.contributes.menus?.["view/title"] ?? [];
    const found = items.find(
      (m) => m.command === "fortisoar.openWalkthrough" &&
             (m.when ?? "").includes("view == fortisoarConnectors"),
    );
    expect(found, "title-bar entry for openWalkthrough missing").to.exist;
  });

  it("every fortisoarConnectors welcome view links to the walkthrough", () => {
    const welcomes = (PKG2.contributes.viewsWelcome ?? []).filter(
      (w) => w.view === "fortisoarConnectors",
    );
    expect(welcomes.length, "expected at least one welcome view").to.be.greaterThan(0);
    for (const w of welcomes) {
      expect(w.contents, w.when).to.include("command:fortisoar.openWalkthrough");
    }
  });
});
