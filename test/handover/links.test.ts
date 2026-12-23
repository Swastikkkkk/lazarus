import { describe, expect, it } from "vitest";
import { link, toSlack, toDiscord, toPlain, trimTrailingSlashes } from "../../src/handover/links.js";

describe("link", () => {
  it("renders [label](url) for an http or https url", () => {
    expect(link("Upgrade uuid", "https://a.b/c")).toBe("[Upgrade uuid](https://a.b/c)");
    expect(link("Upgrade uuid", "http://a.b/c")).toBe("[Upgrade uuid](http://a.b/c)");
  });

  it("turns [ and ] in the label into ( and )", () => {
    expect(link("Fix [x] now", "https://a.b/c")).toBe("[Fix (x) now](https://a.b/c)");
  });

  it("returns just the label when the url is empty, missing or not http(s)", () => {
    expect(link("Upgrade uuid", "")).toBe("Upgrade uuid");
    expect(link("Upgrade uuid", undefined)).toBe("Upgrade uuid");
    expect(link("Upgrade uuid", "javascript:alert(1)")).toBe("Upgrade uuid");
    expect(link("Upgrade uuid", "ftp://a.b")).toBe("Upgrade uuid");
  });

  it("percent-encodes ) and spaces in the url so the link never ends early", () => {
    expect(link("Upgrade uuid", "https://a.b/c)")).toBe("[Upgrade uuid](https://a.b/c%29)");
    expect(link("Upgrade uuid", "https://a.b/c d")).toBe("[Upgrade uuid](https://a.b/c%20d)");
    expect(link("Upgrade uuid", "https://a.b/c) d")).toBe("[Upgrade uuid](https://a.b/c%29%20d)");
  });
});

describe("toSlack", () => {
  it("puts the url first: <url|label>", () => {
    expect(toSlack("✅ [Upgrade uuid](https://a.b/c) · merged")).toBe(
      "✅ <https://a.b/c|Upgrade uuid> · merged",
    );
  });

  it("replaces a | inside a label with /", () => {
    expect(toSlack("[a|b](https://a.b/c)")).toBe("<https://a.b/c|a/b>");
  });

  it("escapes &, < and > in the label and in the url", () => {
    expect(toSlack("[a < b & c](https://a.b/?x=1&y=2)")).toBe(
      "<https://a.b/?x=1&amp;y=2|a &lt; b &amp; c>",
    );
  });

  it("escapes plain text but keeps a | outside a label", () => {
    expect(toSlack("1 < 2 & 3 > 2 | ok")).toBe("1 &lt; 2 &amp; 3 &gt; 2 | ok");
  });

  it("turns **bold** into *bold*", () => {
    expect(toSlack("**4 fixes** merged")).toBe("*4 fixes* merged");
  });

  it("turns two links in one text", () => {
    expect(toSlack("a [one](https://a.b/1) b [two](https://a.b/2) c")).toBe(
      "a <https://a.b/1|one> b <https://a.b/2|two> c",
    );
  });

  it("keeps ) inside the label: the url ends at the first ) after ](", () => {
    expect(toSlack("✅ [Add a test (line 23)](https://a.b/c) · ok")).toBe(
      "✅ <https://a.b/c|Add a test (line 23)> · ok",
    );
  });

  it("keeps [not a link] and non-http links as they are", () => {
    expect(toSlack("[not a link]")).toBe("[not a link]");
    expect(toSlack("[x](ftp://a.b)")).toBe("[x](ftp://a.b)");
  });

  it("still escapes text that is not a link", () => {
    expect(toSlack("[x](ftp://a.b/?q=1&2)")).toBe("[x](ftp://a.b/?q=1&amp;2)");
  });

  it("keeps an empty string empty", () => {
    expect(toSlack("")).toBe("");
  });
});

describe("toDiscord", () => {
  it("wraps the url in angle brackets and escapes nothing", () => {
    expect(toDiscord("✅ [Upgrade uuid](https://a.b/c) · merged")).toBe(
      "✅ [Upgrade uuid](<https://a.b/c>) · merged",
    );
  });

  it("keeps <, &, | and ** as they are", () => {
    expect(toDiscord("1 < 2 & 3")).toBe("1 < 2 & 3");
    expect(toDiscord("**4 fixes** merged")).toBe("**4 fixes** merged");
  });

  it("turns two links in one text", () => {
    expect(toDiscord("a [one](https://a.b/1) b [two](https://a.b/2) c")).toBe(
      "a [one](<https://a.b/1>) b [two](<https://a.b/2>) c",
    );
  });

  it("keeps ) inside the label: the url ends at the first ) after ](", () => {
    expect(toDiscord("✅ [Add a test (line 23)](https://a.b/c) · ok")).toBe(
      "✅ [Add a test (line 23)](<https://a.b/c>) · ok",
    );
    expect(toDiscord("(see [a](https://a.b/c)) and [b (x)](https://a.b/d)")).toBe(
      "(see [a](<https://a.b/c>)) and [b (x)](<https://a.b/d>)",
    );
  });

  it("keeps [not a link] and non-http links as they are", () => {
    expect(toDiscord("[not a link]")).toBe("[not a link]");
    expect(toDiscord("[x](ftp://a.b)")).toBe("[x](ftp://a.b)");
  });

  it("keeps an empty string empty", () => {
    expect(toDiscord("")).toBe("");
  });
});

describe("toPlain", () => {
  it("renders label: url", () => {
    expect(toPlain("✅ [Upgrade uuid](https://a.b/c) · merged")).toBe(
      "✅ Upgrade uuid: https://a.b/c · merged",
    );
  });

  it("drops the ** bold markers and keeps < and & as they are", () => {
    expect(toPlain("**4 fixes** merged")).toBe("4 fixes merged");
    expect(toPlain("1 < 2 & 3")).toBe("1 < 2 & 3");
  });

  it("turns two links in one text", () => {
    expect(toPlain("a [one](https://a.b/1) b [two](https://a.b/2) c")).toBe(
      "a one: https://a.b/1 b two: https://a.b/2 c",
    );
  });

  it("keeps ) inside the label: the url ends at the first ) after ](", () => {
    expect(toPlain("✅ [Add a test (line 23)](https://a.b/c) · ok")).toBe(
      "✅ Add a test (line 23): https://a.b/c · ok",
    );
  });

  it("keeps [not a link] and non-http links as they are", () => {
    expect(toPlain("[not a link]")).toBe("[not a link]");
    expect(toPlain("[x](ftp://a.b)")).toBe("[x](ftp://a.b)");
  });

  it("keeps an empty string empty", () => {
    expect(toPlain("")).toBe("");
  });
});

describe("malformed link syntax stays as it is", () => {
  it("keeps unclosed brackets and parens as text", () => {
    expect(toSlack("[unclosed label")).toBe("[unclosed label");
    expect(toDiscord("[a]x(b)")).toBe("[a]x(b)");
    expect(toPlain("[a](unclosed")).toBe("[a](unclosed");
  });
});

describe("trimTrailingSlashes", () => {
  it("keeps a url without trailing slashes as it is", () => {
    expect(trimTrailingSlashes("https://a.b")).toBe("https://a.b");
  });

  it("drops every trailing slash", () => {
    expect(trimTrailingSlashes("https://a.b/")).toBe("https://a.b");
    expect(trimTrailingSlashes("https://a.b///")).toBe("https://a.b");
  });

  it("keeps an empty string empty", () => {
    expect(trimTrailingSlashes("")).toBe("");
  });

  it("reduces a slash-only url to an empty string", () => {
    expect(trimTrailingSlashes("///")).toBe("");
  });
});