import { describe, expect, it } from "vitest";
import { trimTrailing } from "../src/text.js";

describe("trimTrailing", () => {
  it("returns the text unchanged when no trailing character is in the set", () => {
    expect(trimTrailing("https://jira.example.test", "/")).toBe("https://jira.example.test");
    expect(trimTrailing("lib/oauth.js", ".,;:")).toBe("lib/oauth.js");
    expect(trimTrailing("abc", "")).toBe("abc");
  });

  it("removes the trailing characters of the set and stops at the first that is not", () => {
    expect(trimTrailing("https://jira.example.test/", "/")).toBe("https://jira.example.test");
    expect(trimTrailing("https://jira.example.test///", "/")).toBe("https://jira.example.test");
    expect(trimTrailing("abc/def/", "/")).toBe("abc/def");
    expect(trimTrailing("tape...", ".,;:")).toBe("tape");
    expect(trimTrailing("uuid:;", ".,;:")).toBe("uuid");
  });

  it("removes every character when the whole text is in the set", () => {
    expect(trimTrailing("///", "/")).toBe("");
    expect(trimTrailing(".,;:", ".,;:")).toBe("");
  });

  it("returns an empty string unchanged", () => {
    expect(trimTrailing("", "/")).toBe("");
    expect(trimTrailing("", "")).toBe("");
  });
});
