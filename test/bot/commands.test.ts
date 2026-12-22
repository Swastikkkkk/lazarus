import { describe, expect, it, vi } from "vitest";
import { createGithubClient } from "../../src/bot/github.js";
import { runCommand, type CommandContext } from "../../src/bot/commands.js";

const NOW = new Date("2026-12-21T08:00:00.000Z");
const TOKEN = "ghp_super_secret_token";
const OWNER = "owner-1";
const STRANGER = "stranger-9";
const RUN_URL = "https://github.com/acme/lazarus/actions/runs/111";

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

interface FakeAnswer {
  status?: number;
  /** A JSON body, a raw string, or null for an empty answer (204/202). */
  body?: unknown;
}

/** A fetch fake that answers from a queue and records every request. */
function fakeFetch(answers: FakeAnswer[]): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const queue = [...answers];
  const fetchImpl = vi.fn(async (url: unknown, init: RequestInit | undefined) => {
    requests.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const answer = queue.shift() ?? { status: 200, body: {} };
    const status = answer.status ?? 200;
    if (answer.body === null || answer.body === undefined) {
      if (status === 204 || status === 205 || status === 304) return new Response(null, { status });
      return new Response("", { status });
    }
    const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
    return new Response(text, { status, headers: { "Content-Type": "application/json" } });
  });
  return { fetch: fetchImpl as unknown as typeof fetch, requests };
}

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

function runsAnswer(runs: Array<Record<string, unknown>>): FakeAnswer {
  return { body: { workflow_runs: runs } };
}

function runningRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 111,
    status: "in_progress",
    conclusion: null,
    run_started_at: "2026-12-21T07:55:00.000Z",
    html_url: RUN_URL,
    ...overrides,
  };
}

function makeCtx(answers: FakeAnswer[], userId: string = OWNER): { ctx: CommandContext; requests: CapturedRequest[] } {
  const { fetch, requests } = fakeFetch(answers);
  const github = createGithubClient({
    fetch,
    env: { LAZARUS_REPO: "acme/lazarus", LAZARUS_GITHUB_TOKEN: TOKEN },
  });
  return {
    ctx: { userId, allowedUserIds: new Set([OWNER]), github, now: () => NOW },
    requests,
  };
}

describe("runCommand status", () => {
  it("reports a running night with its age and link", async () => {
    const { ctx } = makeCtx([runsAnswer([runningRun()])]);

    const result = await runCommand("status", [], ctx);

    expect(result.text).toBe(`🌙 Night shift on: started 5 min ago\n${RUN_URL}`);
  });

  it("reports the last night with its outcome and age", async () => {
    const { ctx } = makeCtx([
      runsAnswer([
        runningRun({
          status: "completed",
          conclusion: "success",
          run_started_at: "2026-12-21T05:00:00.000Z",
        }),
      ]),
    ]);

    const result = await runCommand("status", [], ctx);

    expect(result.text).toBe(`☀️ Last night: done 3 h ago\n${RUN_URL}`);
  });

  it("names cancelled stopped, failure failed and keeps any other conclusion", async () => {
    const cases: Array<[string, string]> = [
      ["cancelled", "stopped"],
      ["failure", "failed"],
      ["timed_out", "timed_out"],
    ];
    for (const [conclusion, outcome] of cases) {
      const { ctx } = makeCtx([
        runsAnswer([
          runningRun({
            status: "completed",
            conclusion,
            run_started_at: "2026-12-21T06:00:00.000Z",
          }),
        ]),
      ]);

      const result = await runCommand("status", [], ctx);

      expect(result.text).toBe(`☀️ Last night: ${outcome} 2 h ago\n${RUN_URL}`);
    }
  });

  it("answers when no night has run yet", async () => {
    const { ctx } = makeCtx([runsAnswer([])]);

    const result = await runCommand("status", [], ctx);

    expect(result.text).toBe("No night has run yet.");
  });

  it("is open to everyone", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([])], STRANGER);

    const result = await runCommand("status", [], ctx);

    expect(result.text).toBe("No night has run yet.");
    expect(requests).toHaveLength(1);
  });
});

describe("runCommand report", () => {
  const foldersAnswer: FakeAnswer = {
    body: [
      { name: "50128744963", type: "dir" },
      { name: "50583692403", type: "dir" },
    ],
  };
  const filesAnswer: FakeAnswer = {
    body: [
      { name: "morning-2026-12-18.txt", type: "file" },
      { name: "morning-2026-12-19.txt", type: "file" },
    ],
  };

  it("returns the newest morning report text", async () => {
    const { ctx } = makeCtx([
      foldersAnswer,
      filesAnswer,
      { body: { name: "morning-2026-12-19.txt", type: "file", encoding: "base64", content: b64("All merged. Sleep well.") } },
    ]);

    const result = await runCommand("report", [], ctx);

    expect(result.text).toBe("All merged. Sleep well.");
  });

  it("cuts a long report to 1900 characters with an ellipsis", async () => {
    const long = "x".repeat(2500);
    const { ctx } = makeCtx([
      foldersAnswer,
      filesAnswer,
      { body: { name: "morning-2026-12-19.txt", type: "file", encoding: "base64", content: b64(long) } },
    ]);

    const result = await runCommand("report", [], ctx);

    expect(result.text.length).toBe(1900);
    expect(result.text.endsWith("...")).toBe(true);
    expect(result.text.slice(0, 1897)).toBe("x".repeat(1897));
  });

  it("answers when there is no morning report yet", async () => {
    const { ctx } = makeCtx([{ body: [] }]);

    const result = await runCommand("report", [], ctx);

    expect(result.text).toBe("No morning report yet.");
  });

  it("is open to everyone", async () => {
    const { ctx } = makeCtx([{ body: [] }], STRANGER);

    const result = await runCommand("report", [], ctx);

    expect(result.text).toBe("No morning report yet.");
  });
});

describe("runCommand goodnight", () => {
  it("starts a default 7-hour night with the exact inputs", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([]), { status: 204, body: null }]);

    const result = await runCommand("goodnight", [], ctx);

    expect(result.text).toBe("🌙 Good night. 7 h shift starting.");
    expect(requests[1]?.url).toBe("https://api.github.com/repos/acme/lazarus/actions/workflows/night.yml/dispatches");
    expect(requests[1]?.method).toBe("POST");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      ref: "main",
      inputs: {
        target_repo_url: "https://github.com/Swastikkkkk/request.git",
        target_branch: "master",
        sonar_project_key: "Swastikkkkk_request",
        push_patient: "false",
        runner: "ubuntu-latest",
        max_jobs: "60",
        surgeon_minutes: "20",
        fresh: "true",
        plan_concerns: "tests,security,deps,smells,bugs,coverage",
        sonar_sources: "index.js,request.js,lib",
        sonar_tests: "tests",
        nvidia_key: "1",
        surgeon_first: "nvidia",
        minutes: "330",
        legs_left: "1",
        night_hours: "7.75",
      },
    });
  });

  it("starts a 6-hour night with the exact inputs and a topped-up night_hours", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([]), { status: 204, body: null }]);

    const result = await runCommand("goodnight", ["6"], ctx);

    expect(result.text).toBe("🌙 Good night. 6 h shift starting.");
    expect(requests[1]?.url).toBe("https://api.github.com/repos/acme/lazarus/actions/workflows/night.yml/dispatches");
    expect(requests[1]?.method).toBe("POST");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      ref: "main",
      inputs: {
        target_repo_url: "https://github.com/Swastikkkkk/request.git",
        target_branch: "master",
        sonar_project_key: "Swastikkkkk_request",
        push_patient: "false",
        runner: "ubuntu-latest",
        max_jobs: "60",
        surgeon_minutes: "20",
        fresh: "true",
        plan_concerns: "tests,security,deps,smells,bugs,coverage",
        sonar_sources: "index.js,request.js,lib",
        sonar_tests: "tests",
        nvidia_key: "1",
        surgeon_first: "nvidia",
        minutes: "330",
        legs_left: "1",
        night_hours: "6.75",
      },
    });
  });

  it("starts a 3-hour night as one short leg with the exact inputs", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([]), { status: 204, body: null }]);

    const result = await runCommand("goodnight", ["3"], ctx);

    expect(result.text).toBe("🌙 Good night. 3 h shift starting.");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      ref: "main",
      inputs: {
        target_repo_url: "https://github.com/Swastikkkkk/request.git",
        target_branch: "master",
        sonar_project_key: "Swastikkkkk_request",
        push_patient: "false",
        runner: "ubuntu-latest",
        max_jobs: "60",
        surgeon_minutes: "20",
        fresh: "true",
        plan_concerns: "tests,security,deps,smells,bugs,coverage",
        sonar_sources: "index.js,request.js,lib",
        sonar_tests: "tests",
        nvidia_key: "1",
        surgeon_first: "nvidia",
        minutes: "192",
        legs_left: "0",
        night_hours: "",
      },
    });
  });

  it("refuses hours outside 1 to 7 without calling GitHub", async () => {
    for (const arg of ["0", "8", "abc", "7.5"]) {
      const { ctx, requests } = makeCtx([]);

      const result = await runCommand("goodnight", [arg], ctx);

      expect(result.text).toBe("Pick 1 to 7 hours.");
      expect(requests).toHaveLength(0);
    }
  });

  it("does not start a second night while one is running", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([runningRun()])]);

    const result = await runCommand("goodnight", [], ctx);

    expect(result.text).toBe("🌙 A night is already on.");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain("/runs");
  });

  it("refuses a stranger without calling GitHub", async () => {
    const { ctx, requests } = makeCtx([], STRANGER);

    const result = await runCommand("goodnight", [], ctx);

    expect(result.text).toBe("🔒 Only the night's owner can start or stop a night.");
    expect(requests).toHaveLength(0);
  });
});

describe("runCommand wakeup", () => {
  it("cancels the running night and says its logs still get saved", async () => {
    const { ctx, requests } = makeCtx([runsAnswer([runningRun()]), { status: 202, body: null }]);

    const result = await runCommand("wakeup", [], ctx);

    expect(result.text).toBe("☀️ Waking the crew. Logs and report still get saved.");
    expect(requests[1]?.url).toBe("https://api.github.com/repos/acme/lazarus/actions/runs/111/cancel");
    expect(requests[1]?.method).toBe("POST");
  });

  it("answers when nothing is running", async () => {
    const { ctx } = makeCtx([runsAnswer([])]);

    const result = await runCommand("wakeup", [], ctx);

    expect(result.text).toBe("No night is running.");
  });

  it("answers when the latest night already ended", async () => {
    const { ctx } = makeCtx([runsAnswer([runningRun({ status: "completed", conclusion: "success" })])]);

    const result = await runCommand("wakeup", [], ctx);

    expect(result.text).toBe("No night is running.");
  });

  it("refuses a stranger without calling GitHub", async () => {
    const { ctx, requests } = makeCtx([], STRANGER);

    const result = await runCommand("wakeup", [], ctx);

    expect(result.text).toBe("🔒 Only the night's owner can start or stop a night.");
    expect(requests).toHaveLength(0);
  });
});

describe("runCommand unknown and failures", () => {
  it("lists the commands for an unknown name", async () => {
    const { ctx, requests } = makeCtx([]);

    const result = await runCommand("teleport", [], ctx);

    expect(result.text).toBe("Commands: status, report, goodnight [1-7], wakeup");
    expect(requests).toHaveLength(0);
  });

  it("answers a GitHub failure without leaking details or the token", async () => {
    const { ctx } = makeCtx([{ status: 500, body: { message: `internal error ${TOKEN}` } }]);

    const result = await runCommand("status", [], ctx);

    expect(result.text).toBe("⚠️ GitHub didn't answer. Try again in a minute.");
    expect(result.text).not.toContain(TOKEN);
    expect(result.text).not.toContain("internal error");
  });

  it("answers a GitHub failure on goodnight the same way", async () => {
    const { ctx } = makeCtx([{ status: 503, body: "unavailable" }]);

    const result = await runCommand("goodnight", [], ctx);

    expect(result.text).toBe("⚠️ GitHub didn't answer. Try again in a minute.");
  });

  it("never puts the token in any returned text while sending it as the header", async () => {
    const { ctx, requests } = makeCtx([
      runsAnswer([runningRun()]),
      runsAnswer([]),
      { status: 204, body: null },
      runsAnswer([runningRun()]),
      { status: 202, body: null },
    ]);

    const status = await runCommand("status", [], ctx);
    const goodnight = await runCommand("goodnight", [], ctx);
    const wakeup = await runCommand("wakeup", [], ctx);

    for (const result of [status, goodnight, wakeup]) {
      expect(result.text).not.toContain(TOKEN);
    }
    expect(requests.every((request) => request.headers["Authorization"] === `Bearer ${TOKEN}`)).toBe(true);
  });
});

describe("runCommand keeps the run id out of replies", () => {
  const RUN_ID = 424242;
  const ID_TEXT = String(RUN_ID);

  it("never puts the run id in a reply except report", async () => {
    const running = runningRun({ id: RUN_ID });
    const ended = runningRun({ id: RUN_ID, status: "completed", conclusion: "success" });
    const cases: Array<{ name: string; args: string[]; answers: FakeAnswer[]; userId?: string }> = [
      { name: "status", args: [], answers: [runsAnswer([running])] },
      { name: "status", args: [], answers: [runsAnswer([ended])] },
      { name: "status", args: [], answers: [runsAnswer([])] },
      { name: "goodnight", args: [], answers: [runsAnswer([]), { status: 204, body: null }] },
      { name: "goodnight", args: [], answers: [runsAnswer([running])] },
      { name: "goodnight", args: ["9"], answers: [] },
      { name: "wakeup", args: [], answers: [runsAnswer([running]), { status: 202, body: null }] },
      { name: "wakeup", args: [], answers: [runsAnswer([])] },
      { name: "goodnight", args: [], answers: [], userId: STRANGER },
      { name: "teleport", args: [], answers: [] },
      { name: "status", args: [], answers: [{ status: 500, body: { message: "boom" } }] },
    ];

    for (const testCase of cases) {
      const { ctx } = makeCtx(testCase.answers, testCase.userId ?? OWNER);

      const result = await runCommand(testCase.name, testCase.args, ctx);

      expect(result.text).not.toContain(ID_TEXT);
    }

    // report is the one exception: its text comes from the report file as it is.
    const { ctx } = makeCtx([
      { body: [{ name: "50128744963", type: "dir" }] },
      { body: [{ name: "morning-2026-12-19.txt", type: "file" }] },
      {
        body: {
          name: "morning-2026-12-19.txt",
          type: "file",
          encoding: "base64",
          content: b64(`Run ${ID_TEXT} merged everything. Sleep well.`),
        },
      },
    ]);
    const report = await runCommand("report", [], ctx);
    expect(report.text).toContain(ID_TEXT);
  });
});
