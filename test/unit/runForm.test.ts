import { expect } from "chai";
import { fieldKind, renderForm } from "../../src/commands/runForm";
import { resetVscodeMock } from "../helpers";

describe("runForm — fieldKind", () => {
  it("maps known type strings", () => {
    expect(fieldKind({ name: "x", type: "checkbox" })).to.equal("checkbox");
    expect(fieldKind({ name: "x", type: "boolean" })).to.equal("checkbox");
    expect(fieldKind({ name: "x", type: "integer" })).to.equal("number");
    expect(fieldKind({ name: "x", type: "number" })).to.equal("number");
    expect(fieldKind({ name: "x", type: "password" })).to.equal("password");
    expect(fieldKind({ name: "x", type: "json" })).to.equal("json");
    expect(fieldKind({ name: "x", type: "object" })).to.equal("json");
    expect(fieldKind({ name: "x", type: "array" })).to.equal("json");
  });
  it("treats options-bearing fields as select", () => {
    expect(fieldKind({ name: "x", type: "text", options: ["a", "b"] })).to.equal("select");
  });
  it("falls back to text", () => {
    expect(fieldKind({ name: "x" })).to.equal("text");
    expect(fieldKind({ name: "x", type: "weird-future-type" })).to.equal("text");
  });
});

describe("runForm — renderForm", () => {
  beforeEach(() => resetVscodeMock());

  it("renders one control per parameter with name + label", () => {
    const html = renderForm({
      title: "Op",
      params: [
        { name: "host", title: "Host", type: "text", required: true },
        { name: "port", title: "Port", type: "integer" },
        { name: "secure", title: "Secure", type: "checkbox", value: true },
      ],
      prefill: undefined,
    });
    expect(html).to.match(/data-kind="text"/);
    expect(html).to.match(/data-kind="number"/);
    expect(html).to.match(/data-kind="checkbox"/);
    expect(html).to.match(/name="host"/);
    expect(html).to.match(/name="port"/);
    expect(html).to.match(/name="secure"/);
    expect(html).to.match(/checked/); // boolean default true
    expect(html).to.match(/<title>Op<\/title>/);
  });

  it("prefills values from the prefill map", () => {
    const html = renderForm({
      title: "Op",
      params: [{ name: "host", type: "text" }],
      prefill: { host: "example.com" },
    });
    expect(html).to.match(/value="example\.com"/);
  });

  it("renders a textarea with serialized JSON for object/array prefill", () => {
    const html = renderForm({
      title: "Op",
      params: [{ name: "payload", type: "json" }],
      prefill: { payload: { a: 1 } },
    });
    expect(html).to.match(/<textarea[^>]*data-kind="json"[^>]*>[\s\S]*&quot;a&quot;: 1[\s\S]*<\/textarea>/);
  });

  it("renders select options from options[]", () => {
    const html = renderForm({
      title: "Op",
      params: [
        { name: "level", type: "text", options: [
          { value: "lo", title: "Low" },
          { value: "hi", title: "High" },
        ] as unknown[] },
      ],
      prefill: { level: "hi" },
    });
    expect(html).to.match(/<select[^>]*name="level"/);
    expect(html).to.match(/<option value="lo"[^>]*>Low<\/option>/);
    expect(html).to.match(/<option value="hi" selected>High<\/option>/);
  });

  it("escapes HTML in titles, descriptions, and prefilled values", () => {
    const html = renderForm({
      title: "<dangerous>",
      description: "<also>",
      params: [{ name: "x", type: "text", title: "<t>", tooltip: "<help>" }],
      prefill: { x: "<v>" },
    });
    expect(html).to.not.match(/<dangerous>/);
    expect(html).to.match(/&lt;dangerous&gt;/);
    expect(html).to.match(/&lt;t&gt;/);
    expect(html).to.match(/&lt;help&gt;/);
    expect(html).to.match(/value="&lt;v&gt;"/);
  });

  it("includes a CSP and nonce when provided", () => {
    const html = renderForm({
      title: "Op",
      params: [],
      prefill: undefined,
      cspSource: "vscode-resource:",
      nonce: "ABCD1234",
    });
    expect(html).to.match(/Content-Security-Policy/);
    expect(html).to.match(/'nonce-ABCD1234'/);
    expect(html).to.match(/script-src 'nonce-ABCD1234'/);
  });

  it("renders an empty-state message when there are no parameters", () => {
    const html = renderForm({ title: "Op", params: [], prefill: undefined });
    expect(html).to.match(/no parameters/i);
  });

  it("marks required fields visibly", () => {
    const html = renderForm({
      title: "Op",
      params: [{ name: "x", type: "text", required: true }, { name: "y", type: "text" }],
      prefill: undefined,
    });
    const reqStars = (html.match(/class="req"/g) ?? []).length;
    expect(reqStars).to.equal(1);
  });
});
