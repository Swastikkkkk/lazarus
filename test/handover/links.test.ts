import { describe, expect, it } from "vitest";
import { link, toSlack, toDiscord, toPlain } from "../../src/handover/links.js";

describe("link", () => {
  it("returns [label](url) for a valid http URL", () => {
    expect(link("Upgrade uuid safely", "https://jira.example.com/browse/KAN-34")).toBe(
      "[Upgrade uuid safely](https://jira.example.com/browse/KAN-34)",
    );
  });

  it("returns just the label when url is empty", () => {
    expect(link("Upgrade uuid safely", "")).toBe("Upgrade uuid safely");
  });

  it("returns just the label when url is not http/https", () => {
    expect(link("Upgrade uuid safely", "ftp://example.com")).toBe("Upgrade uuid safely");
    expect(link("Upgrade uuid safely", "mailto:test@example.com")).toBe("Upgrade uuid safely");
  });

  it("escapes [ and ] in the label to ( and )", () => {
    expect(link("[test]", "https://example.com")).toBe("([test])(https://example.com)");
  });
});

describe("toSlack", () => {
  it("converts [label](url) to <label|url>", () => {
    expect(toSlack("[Upgrade uuid safely](https://jira.example.com/browse/KAN-34)")).toBe(
      "<Upgrade uuid safely|https://jira.example.com/browse/KAN-34>",
    );
  });

  it("converts **bold** to *bold*", () => {
    expect(toSlack("**Upgrade uuid safely**")).toBe("*Upgrade uuid safely*");
  });

  it("replaces &, <, > with entities", () => {
    expect(toSlack("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d");
  });

  it("replaces | in label with /", () => {
    expect(toSlack("[label|with|pipes](url)")).toBe("<label/with/pipes|url>");
  });

  it("handles text with no links", () => {
    expect(toSlack("just plain text")).toBe("just plain text");
  });
});

describe("toDiscord", () => {
  it("converts [label](url) to [label](<url>)", () => {
    expect(
      toDiscord("[Upgrade uuid safely](https://jira.example.com/browse/KAN-34)"),
    ).toBe("[Upgrade uuid safely](<https://jira.example.com/browse/KAN-34>)");
  });

  it("keeps **bold** as **bold**", () => {
    expect(toDiscord("**Upgrade uuid safely**")).toBe("**Upgrade uuid safely**");
  });

  it("replaces &, <, > with entities", () => {
    expect(toDiscord("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d");
  });
});

describe("toPlain", () => {
  it("converts [label](url) to \"label: url\"", () => {
    expect(
      toPlain("[Upgrade uuid safely](https://jira.example.com/browse/KAN-34)"),
    ).toBe("Upgrade uuid safely: https://jira.example.com/browse/KAN-34");
  });

  it("converts **bold** to just the text inside", () => {
    expect(toPlain("**Upgrade uuid safely**")).toBe("Upgrade uuid safely");
  });

  it("replaces &, <, > with entities", () => {
    expect(toPlain("a & b < c > d")).toBe("a &amp; b &lt; c &gt; d");
  });
});