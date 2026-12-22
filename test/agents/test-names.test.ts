import { describe, expect, it } from "vitest";
import { canonicalTestName } from "../../src/agents/test-names.js";

describe("canonicalTestName", () => {
  it("rewrites every assertion tape 5 renamed, exactly", () => {
    expect(canonicalTestName("should be strictly equal")).toBe("should be equal");
    expect(canonicalTestName("should not be strictly equal")).toBe("should not be equal");
    expect(canonicalTestName("should be deeply equivalent")).toBe("should be equivalent");
    expect(canonicalTestName("should be loosely deeply equivalent")).toBe("should be equivalent");
    expect(canonicalTestName("should not be deeply equivalent")).toBe("should not be equivalent");
    expect(canonicalTestName("should not be loosely deeply equivalent")).toBe("should not be equivalent");
    expect(canonicalTestName("should be loosely equal")).toBe("should be equal");
    expect(canonicalTestName("should not be loosely equal")).toBe("should not be equal");
  });

  it("rewrites the assertion after a header and keeps the header", () => {
    expect(canonicalTestName("tape suite > should be strictly equal")).toBe("tape suite > should be equal");
    expect(canonicalTestName("test file 3 > should not be loosely equal")).toBe("test file 3 > should not be equal");
  });

  it("rewrites only the assertion after the last separator", () => {
    expect(canonicalTestName("outer > inner > should be deeply equivalent")).toBe("outer > inner > should be equivalent");
    expect(canonicalTestName("should be equal > should be strictly equal")).toBe("should be equal > should be equal");
  });

  it("rewrites the message after an .end() already called prefix", () => {
    expect(canonicalTestName(".end() already called: should be strictly equal")).toBe(".end() already called: should be equal");
    expect(canonicalTestName("tape suite > .end() already called: should not be deeply equivalent")).toBe(
      "tape suite > .end() already called: should not be equivalent",
    );
  });

  it("leaves names that are not renamed messages untouched", () => {
    expect(canonicalTestName("should work")).toBe("should work");
    expect(canonicalTestName("tape suite > should work")).toBe("tape suite > should work");
    expect(canonicalTestName("Should be strictly equal")).toBe("Should be strictly equal");
    expect(canonicalTestName("should be strictly equal!")).toBe("should be strictly equal!");
    expect(canonicalTestName("")).toBe("");
    expect(canonicalTestName(" > should be strictly equal")).toBe("should be equal");
  });

  it("leaves an .end() prefix on an unknown message untouched", () => {
    expect(canonicalTestName(".end() already called: something else")).toBe(".end() already called: something else");
  });
});
