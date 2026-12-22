import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildResumePrompt,
  readTirionSessionId,
  RESUME_PROMPT_INTRO,
  runGitCommand,
} from "../../src/agents/surgeon.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-surgeon-memory-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const headerLine = (sessionId: string): string =>
  JSON.stringify({ type: "stream_header", data: { session_id: sessionId } });

describe("readTirionSessionId", () => {
  it("returns the session id of the stream_header line", async () => {
    const file = path.join(tmpDir, "events.jsonl");
    await fs.writeFile(
      file,
      [
        '{"type":"text_delta","data":{"text":"working"}}',
        headerLine("sess_6e22963034f4c3cc"),
        '{"type":"done"}',
        "",
      ].join("\n"),
      "utf8",
    );
    expect(await readTirionSessionId(file)).toBe("sess_6e22963034f4c3cc");
  });

  it("returns null when the file does not exist", async () => {
    expect(await readTirionSessionId(path.join(tmpDir, "missing.jsonl"))).toBeNull();
  });

  it("returns null when no line carries a stream_header", async () => {
    const file = path.join(tmpDir, "no-header.jsonl");
    await fs.writeFile(file, '{"type":"text_delta","data":{"text":"working"}}\n{"type":"done"}\n', "utf8");
    expect(await readTirionSessionId(file)).toBeNull();
  });

  it("skips broken lines, JSON scalars and empty lines before the header", async () => {
    const file = path.join(tmpDir, "messy.jsonl");
    await fs.writeFile(
      file,
      ["", "{not json", "42", "", headerLine("sess_6e22963034f4c3cc"), ""].join("\n"),
      "utf8",
    );
    expect(await readTirionSessionId(file)).toBe("sess_6e22963034f4c3cc");
  });

  it("returns null when the session id does not fit the sess_ shape", async () => {
    const file = path.join(tmpDir, "bad-id.jsonl");
    await fs.writeFile(file, headerLine("SESS-1") + "\n", "utf8");
    expect(await readTirionSessionId(file)).toBeNull();
  });

  it("returns null when the header carries no data", async () => {
    const file = path.join(tmpDir, "no-data.jsonl");
    await fs.writeFile(file, JSON.stringify({ type: "stream_header" }) + "\n", "utf8");
    expect(await readTirionSessionId(file)).toBeNull();
  });
});

describe("buildResumePrompt", () => {
  const DONE_CONDITION = "npm test is green";
  const jobWithReasons = {
    tirionPrompt: [
      "Fix the failing test.",
      "The previous attempt failed for these reasons:",
      "- a",
      "- b",
      "The build still fails.",
    ].join("\n"),
    doneCondition: DONE_CONDITION,
  };

  it("keeps the failure reasons and ends with the done condition", () => {
    const prompt = buildResumePrompt(jobWithReasons);
    expect(prompt.startsWith(RESUME_PROMPT_INTRO)).toBe(true);
    expect(prompt).toContain("- a");
    expect(prompt).toContain("- b");
    expect(prompt).not.toContain("The build still fails.");
    expect(prompt.endsWith(`Done when: ${DONE_CONDITION}`)).toBe(true);
  });

  it("has no reasons block without the marker", () => {
    const prompt = buildResumePrompt({
      tirionPrompt: "Fix the failing test.\nDone when npm test is green.",
      doneCondition: DONE_CONDITION,
    });
    expect(prompt).toBe(`${RESUME_PROMPT_INTRO}\n\nDone when: ${DONE_CONDITION}`);
  });
});

describe("runGitCommand", () => {
  it("runs git --version for real and reports success", async () => {
    const outcome = await runGitCommand(["--version"], tmpDir);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toMatch(/git version/);
  });

  it("returns a non-zero code and stderr outside a repository", async () => {
    const outcome = await runGitCommand(["rev-parse", "HEAD"], tmpDir);
    expect(outcome.exitCode).not.toBe(0);
    expect(outcome.stderr).not.toBe("");
  });
});