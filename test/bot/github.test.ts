import { describe, expect, it, vi } from "vitest";
import { createGithubClient } from "../../src/bot/github.js";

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

const ENV: NodeJS.ProcessEnv = { LAZARUS_REPO: "acme/patient", LAZARUS_GITHUB_TOKEN: "ghp_secret_token" };

const RUNS_PATH = "/repos/acme/patient/actions/workflows/night.yml/runs?per_page=1";

describe("createGithubClient latestNightRun", () => {
  it("reads the latest run and maps its fields", async () => {
    const { fetch, requests } = fakeFetch([
      {
        body: {
          workflow_runs: [
            {
              id: 111,
              status: "completed",
              conclusion: "success",
              run_started_at: "2026-12-20T02:00:00Z",
              html_url: "https://github.com/acme/patient/actions/runs/111",
            },
          ],
        },
      },
    ]);
    const client = createGithubClient({ fetch, env: ENV });

    const run = await client.latestNightRun();

    expect(run).toEqual({
      id: 111,
      status: "completed",
      conclusion: "success",
      startedAt: "2026-12-20T02:00:00Z",
      htmlUrl: "https://github.com/acme/patient/actions/runs/111",
    });
    expect(requests[0]?.url).toBe(`https://api.github.com${RUNS_PATH}`);
    expect(requests[0]?.method).toBe("GET");
  });

  it("returns null when night.yml never ran", async () => {
    const { fetch } = fakeFetch([{ body: { workflow_runs: [] } }]);
    const client = createGithubClient({ fetch, env: ENV });

    await expect(client.latestNightRun()).resolves.toBeNull();
  });

  it("uses the default repo when LAZARUS_REPO is unset", async () => {
    const { fetch, requests } = fakeFetch([{ body: { workflow_runs: [] } }]);
    const client = createGithubClient({ fetch, env: {} });

    await client.latestNightRun();

    expect(requests[0]?.url).toBe(
      "https://api.github.com/repos/Swastikkkkk/lazarus/actions/workflows/night.yml/runs?per_page=1",
    );
  });
});

describe("createGithubClient dispatchNight and cancelRun", () => {
  it("dispatches night.yml on main with the given inputs", async () => {
    const { fetch, requests } = fakeFetch([{ status: 204, body: null }]);
    const client = createGithubClient({ fetch, env: ENV });

    await client.dispatchNight({ minutes: "330", legs_left: "1" });

    expect(requests[0]?.url).toBe(
      "https://api.github.com/repos/acme/patient/actions/workflows/night.yml/dispatches",
    );
    expect(requests[0]?.method).toBe("POST");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      ref: "main",
      inputs: { minutes: "330", legs_left: "1" },
    });
  });

  it("cancels a run by id", async () => {
    const { fetch, requests } = fakeFetch([{ status: 202, body: null }]);
    const client = createGithubClient({ fetch, env: ENV });

    await client.cancelRun(222);

    expect(requests[0]?.url).toBe("https://api.github.com/repos/acme/patient/actions/runs/222/cancel");
    expect(requests[0]?.method).toBe("POST");
  });
});

describe("createGithubClient latestReportText", () => {
  it("reads the newest morning report from the highest numbered folder", async () => {
    const { fetch, requests } = fakeFetch([
      {
        body: [
          { name: "50128744963", type: "dir" },
          { name: "50583692403", type: "dir" },
          { name: "state", type: "dir" },
        ],
      },
      {
        body: [
          { name: "morning-2026-12-18.txt", type: "file" },
          { name: "morning-2026-12-19.txt", type: "file" },
          { name: "morning-2026-12-19.md", type: "file" },
          { name: "patient-master-commits.txt", type: "file" },
        ],
      },
      {
        body: {
          name: "morning-2026-12-19.txt",
          type: "file",
          encoding: "base64",
          content: b64("Good morning.\nAll clear."),
        },
      },
    ]);
    const client = createGithubClient({ fetch, env: ENV });

    const text = await client.latestReportText();

    expect(text).toBe("Good morning.\nAll clear.");
    expect(requests.map((request) => request.url)).toEqual([
      "https://api.github.com/repos/acme/patient/contents/reports",
      "https://api.github.com/repos/acme/patient/contents/reports/50583692403",
      "https://api.github.com/repos/acme/patient/contents/reports/50583692403/morning-2026-12-19.txt",
    ]);
  });

  it("returns null when there are no report folders", async () => {
    const { fetch, requests } = fakeFetch([{ body: [{ name: "README.md", type: "file" }] }]);
    const client = createGithubClient({ fetch, env: ENV });

    await expect(client.latestReportText()).resolves.toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("returns null when the newest folder has no morning txt", async () => {
    const { fetch, requests } = fakeFetch([
      { body: [{ name: "50128744963", type: "dir" }] },
      { body: [{ name: "morning-2026-12-17.md", type: "file" }, { name: "patient-master-commits.txt", type: "file" }] },
    ]);
    const client = createGithubClient({ fetch, env: ENV });

    await expect(client.latestReportText()).resolves.toBeNull();
    expect(requests).toHaveLength(2);
  });
});

describe("createGithubClient token and errors", () => {
  it("sends the token as a Bearer header and never leaks it in errors", async () => {
    const { fetch, requests } = fakeFetch([
      { status: 404, body: { message: "Not Found", detail: "ghp_secret_token" } },
    ]);
    const client = createGithubClient({ fetch, env: ENV });

    const error = await client.latestNightRun().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("404");
    expect(message).toContain(RUNS_PATH);
    expect(message).not.toContain("Not Found");
    expect(message).not.toContain("ghp_secret_token");
    expect(requests[0]?.headers["Authorization"]).toBe("Bearer ghp_secret_token");
  });

  it("sends no Authorization header when the token is unset", async () => {
    const { fetch, requests } = fakeFetch([{ body: { workflow_runs: [] } }]);
    const client = createGithubClient({ fetch, env: {} });

    await client.latestNightRun();

    expect(requests[0]?.headers["Authorization"]).toBeUndefined();
  });

  it("throws with status and path only on any non-2xx answer", async () => {
    const { fetch } = fakeFetch([{ status: 500, body: "boom" }]);
    const client = createGithubClient({ fetch, env: ENV });

    const error = await client.cancelRun(1).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "GitHub API returned 500 for /repos/acme/patient/actions/runs/1/cancel",
    );
  });
});
