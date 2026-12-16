import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("reads the target repo url and branch from the environment", () => {
    const config = loadConfig({
      TARGET_REPO_URL: "https://github.com/Swastikkkkk/request.git",
      TARGET_BRANCH: "lazarus/night",
    });
    expect(config).toEqual({
      targetRepoUrl: "https://github.com/Swastikkkkk/request.git",
      targetBranch: "lazarus/night",
    });
  });

  it("throws a clear error when TARGET_REPO_URL is missing", () => {
    expect(() => loadConfig({})).toThrowError(/TARGET_REPO_URL/);
  });

  it("throws the same clear error when TARGET_REPO_URL is blank", () => {
    expect(() => loadConfig({ TARGET_REPO_URL: "   " })).toThrowError(/TARGET_REPO_URL/);
  });

  it("defaults the branch to main when TARGET_BRANCH is unset", () => {
    const config = loadConfig({ TARGET_REPO_URL: "git@github.com:Swastikkkkk/request.git" });
    expect(config.targetBranch).toBe("main");
  });

  it("trims surrounding whitespace from both values", () => {
    const config = loadConfig({
      TARGET_REPO_URL: "  https://github.com/Swastikkkkk/request.git  ",
      TARGET_BRANCH: " main ",
    });
    expect(config.targetRepoUrl).toBe("https://github.com/Swastikkkkk/request.git");
    expect(config.targetBranch).toBe("main");
  });
});
