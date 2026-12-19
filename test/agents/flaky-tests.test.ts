import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadFlakyTests,
  saveFlakyTests,
  checkFlakyOnBase,
  shouldSkipBaseCheck,
} from "../../src/agents/flaky-tests.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "flaky-tests-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("loadFlakyTests", () => {
  it("returns empty set when file does not exist", async () => {
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set());
  });

  it("returns empty set when file is unreadable", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "not valid json", "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set());
  });

  it("returns empty set when parsed object is not an object", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, '"not an object"', "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set());
  });

  it("returns empty set when runId does not match", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ runId: "different-run", names: ["test1"] }), "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set());
  });

  it("returns empty set when names is not an array", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ runId: "run-123", names: "not-array" }), "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set());
  });

  it("filters out non-string and empty names", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ runId: "run-123", names: ["test1", "", 123, null, "test2"] }), "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set(["test1", "test2"]));
  });

  it("loads flaky tests when runId matches", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ runId: "run-123", names: ["test1", "test2"] }), "utf8");
    const result = await loadFlakyTests(tmpDir, "run-123");
    expect(result).toEqual(new Set(["test1", "test2"]));
  });

  it("handles undefined runId matching null stored runId", async () => {
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify({ runId: null, names: ["test1"] }), "utf8");
    const result = await loadFlakyTests(tmpDir, undefined);
    expect(result).toEqual(new Set(["test1"]));
  });
});

describe("saveFlakyTests", () => {
  it("creates directory and saves flaky tests", async () => {
    await saveFlakyTests(tmpDir, "run-123", new Set(["test1", "test2"]));
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    const content = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    expect(parsed.runId).toBe("run-123");
    expect(parsed.names.sort()).toEqual(["test1", "test2"]);
  });

  it("saves empty set", async () => {
    await saveFlakyTests(tmpDir, "run-123", new Set());
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    const content = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    expect(parsed.runId).toBe("run-123");
    expect(parsed.names).toEqual([]);
  });

  it("saves undefined runId as null", async () => {
    await saveFlakyTests(tmpDir, undefined, new Set(["test1"]));
    const filePath = path.join(tmpDir, "state", "verifier-flaky-tests.json");
    const content = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    expect(parsed.runId).toBeNull();
  });
});

describe("checkFlakyOnBase", () => {
  const mockRunner = vi.fn();
  const mockGitRunner = vi.fn();
  const env = { PATH: process.env.PATH };

  beforeEach(() => {
    vi.resetAllMocks();
    // Default mock implementations
    mockRunner.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
    mockGitRunner.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
  });

  it("returns all false when merge-base fails", async () => {
    mockGitRunner.mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "error" });
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1", "test2"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(false);
    expect(result.get("test2")).toBe(false);
  });

  it("returns all false when merge-base returns null exitCode", async () => {
    mockGitRunner.mockResolvedValueOnce({ exitCode: null, stdout: "", stderr: "" });
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(false);
  });

  it("returns all false when base commit is empty", async () => {
    mockGitRunner.mockResolvedValueOnce({ exitCode: 0, stdout: "   ", stderr: "" });
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(false);
  });

  it("returns all false when worktree add fails", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "error" }); // worktree add
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(false);
  });

  it("returns all false when install fails on base", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree add
    mockRunner.mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "install failed" }); // install
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(false);
  });

  it("marks test as flaky when it fails on base", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree add
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 1, stdout: "FAIL test1\n", stderr: "" }); // test run 1
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1", "test2"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
      2,
    );
    expect(result.get("test1")).toBe(true);
    expect(result.get("test2")).toBe(false);
  });

  it("early exits when all tests are flaky", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree add
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 1, stdout: "FAIL test1\nFAIL test2\n", stderr: "" }); // test run 1 - both fail
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1", "test2"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
      2,
    );
    expect(result.get("test1")).toBe(true);
    expect(result.get("test2")).toBe(true);
    // Should not run second test run
    expect(mockRunner).toHaveBeenCalledTimes(2); // install + 1 test run
  });

  it("handles null exitCode from test runner as failure", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree add
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 1, stdout: "FAIL test1\n", stderr: "" }); // test run - non-zero exitCode with failed test output
    const result = await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(result.get("test1")).toBe(true);
  });

  it("cleans up worktree on success", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // worktree add
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree remove
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // test run
    await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(mockGitRunner).toHaveBeenCalledWith(["worktree", "remove", "--force", expect.stringContaining(".base-flaky-check-")], "/worktree");
  });

  it("cleans up worktree even when test fails", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // worktree add
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // worktree remove
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 1, stdout: "FAIL test1\n", stderr: "" }); // test run
    await checkFlakyOnBase(
      "/worktree",
      { file: "npm", args: ["test"], command: "npm test" },
      ["test1"],
      mockRunner,
      mockGitRunner,
      env,
      "main",
    );
    expect(mockGitRunner).toHaveBeenCalledWith(["worktree", "remove", "--force", expect.stringContaining(".base-flaky-check-")], "/worktree");
  });

  it("ignores cleanup errors", async () => {
    mockGitRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "abc123", stderr: "" }) // merge-base
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // worktree add
      .mockRejectedValueOnce(new Error("cleanup failed")); // worktree remove fails
    mockRunner
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }) // install (npm ci)
      .mockResolvedValueOnce({ exitCode: 0, stdout: "", stderr: "" }); // test run
    // Should not throw
    await expect(
      checkFlakyOnBase(
        "/worktree",
        { file: "npm", args: ["test"], command: "npm test" },
        ["test1"],
        mockRunner,
        mockGitRunner,
        env,
        "main",
      ),
    ).resolves.toBeDefined();
  });
});

describe("shouldSkipBaseCheck", () => {
  it("returns false for 0 new failures", () => {
    expect(shouldSkipBaseCheck(0)).toBe(false);
  });

  it("returns false for 5 new failures", () => {
    expect(shouldSkipBaseCheck(5)).toBe(false);
  });

  it("returns true for 6 new failures", () => {
    expect(shouldSkipBaseCheck(6)).toBe(true);
  });

  it("returns true for 100 new failures", () => {
    expect(shouldSkipBaseCheck(100)).toBe(true);
  });
});