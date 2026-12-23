import { describe, expect, it, vi } from "vitest";
import { createJiraSync, parseAgentAccounts } from "../../src/jira/sync.js";
import type { JiraClient, JiraIssueSummary } from "../../src/jira/client.js";
import type { IssueTracker, TrackedIssue } from "../../src/jira/issues.js";
import { createJiraNotifier } from "../../src/jira/notify.js";
import type { JiraNotifier } from "../../src/jira/notify.js";
import type { LogEvent } from "../../src/log/jsonl-logger.js";

const NIGHT = "night-50683476196";
const DISCORD_URL = "https://discord.example/webhooks/discord-secret-token";
const SLACK_URL = "https://slack.example/webhooks/slack-secret-token";
const LABEL_J01 = `lz-${NIGHT}-j01`;
const LABEL_J02 = `lz-${NIGHT}-j02`;
const LABEL_J03 = `lz-${NIGHT}-j03`;

/** A fake JiraClient that records every call and answers from simple settings. */
function fakeClient(settings: {
  found?: Record<string, JiraIssueSummary>;
  transitions?: Record<string, boolean>;
  failOn?: (method: string, arg: string) => Error | undefined;
}) {
  const calls: string[] = [];
  const createdIssues: Array<{ summary: string; description: string }> = [];
  let created = 0;
  const client: JiraClient = {
    findIssueByLabel: vi.fn(async (label: string) => {
      calls.push(`find ${label}`);
      const failure = settings.failOn?.("find", label);
      if (failure) throw failure;
      return settings.found?.[label] ?? null;
    }),
    createIssue: vi.fn(async (input: { summary: string; description: string }) => {
      calls.push(`create ${input.summary}`);
      const failure = settings.failOn?.("create", input.summary);
      if (failure) throw failure;
      createdIssues.push({ summary: input.summary, description: input.description });
      created += 1;
      return `LAZ-${created}`;
    }),
    transitionTo: vi.fn(async (key: string, statusName: string) => {
      calls.push(`transition ${key} ${statusName}`);
      const failure = settings.failOn?.("transition", `${key} ${statusName}`);
      if (failure) throw failure;
      return settings.transitions?.[statusName] ?? true;
    }),
    setLabels: vi.fn(async (key: string, labels: string[]) => {
      calls.push(`labels ${key} ${labels.join(",")}`);
      const failure = settings.failOn?.("labels", key);
      if (failure) throw failure;
    }),
    addComment: vi.fn(async (key: string, text: string) => {
      calls.push(`comment ${key} ${JSON.stringify(text)}`);
      const failure = settings.failOn?.("comment", key);
      if (failure) throw failure;
    }),
    remoteLink: vi.fn(async (key: string, url: string, title: string) => {
      calls.push(`remotelink ${key} ${url} ${title}`);
      const failure = settings.failOn?.("remotelink", key);
      if (failure) throw failure;
    }),
    assign: vi.fn(async (key: string, accountId: string) => {
      calls.push(`assign ${key} ${accountId}`);
      const failure = settings.failOn?.("assign", key);
      if (failure) throw failure;
    }),
  };
  return { client, calls, createdIssues };
}

function makeSync(client: JiraClient, agentAccounts?: Record<string, string>) {
  const warns: string[] = [];
  const sync = createJiraSync(client, {
    warn: vi.fn((message: string) => warns.push(message)),
    agentAccounts,
  });
  return { sync, warns };
}

function planEvent(jobs: unknown): LogEvent {
  return { agent: "planner", event: "planner.plan", detail: { jobs } };
}

const J01 = { id: "J01", title: "Fix build", concern: "build", doneCondition: "npm run build exits 0" };
const J02 = { id: "J02", title: "Patch deps", concern: "deps", doneCondition: "npm audit reports 0" };

/** Feeds one whole small night, the way the logger would write it. */
async function runSmallNight(sync: { onEvent(event: LogEvent): Promise<void> }): Promise<void> {
  await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
  await sync.onEvent(planEvent([J01, J02]));
  await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
  await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
  await sync.onEvent({ agent: "gate", event: "gate.result", job: "J01", detail: {} });
  await sync.onEvent({ agent: "merge", event: "job.merged", job: "J01", detail: { commitSha: "abc1234def5678" } });
  await sync.onEvent({ agent: "night", event: "job.started", job: "J02", detail: { title: J02.title } });
  await sync.onEvent({ agent: "verifier", event: "job.rejected", job: "J02", detail: { stage: "tests", reasons: ["npm test exited 1 for /home/runner/work/patient/src/night.ts"] } });
  await sync.onEvent({ agent: "night", event: "job.started", job: "J02", detail: { title: J02.title } });
  await sync.onEvent({ agent: "night", event: "job.needs_human", job: "J02", detail: { reasons: ["gate failed twice\ndetail line"] } });
}

describe("createJiraSync", () => {
  it("runs one small night into exact create, transition, label and comment calls", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await runSmallNight(sync);
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `find ${LABEL_J02}`,
      `create Make the build pass again (J01)`,
      `create Upgrade an outdated package (J02)`,
      `transition LAZ-1 In Progress`,
      `labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`,
      `transition LAZ-1 Gate`,
      `labels LAZ-1 lazarus,agent-sonarqube,${LABEL_J01}`,
      `transition LAZ-1 Done`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      `comment LAZ-1 "Merged: abc1234"`,
      `transition LAZ-2 In Progress`,
      `labels LAZ-2 lazarus,agent-tirion,${LABEL_J02}`,
      `comment LAZ-2 "Attempt rejected at tests: npm test exited 1 for src/night.ts"`,
      `transition LAZ-2 Needs a person`,
      `labels LAZ-2 lazarus,agent-human,${LABEL_J02}`,
      `comment LAZ-2 "gate failed twice"`,
    ]);
  });

  it("replays the same night after a restart, finding every ticket and creating none", async () => {
    const { client, calls } = fakeClient({
      found: {
        [LABEL_J01]: { key: "LAZ-1", status: "Done", labels: ["lazarus", "agent-omega", LABEL_J01] },
        [LABEL_J02]: { key: "LAZ-9", status: "Needs a person", labels: ["lazarus", "agent-human", LABEL_J02] },
      },
    });
    const { sync } = makeSync(client);
    await runSmallNight(sync);
    expect(calls.filter((call) => call.startsWith("create"))).toEqual([]);
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `find ${LABEL_J02}`,
      `transition LAZ-1 In Progress`,
      `labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`,
      `transition LAZ-1 Gate`,
      `labels LAZ-1 lazarus,agent-sonarqube,${LABEL_J01}`,
      `transition LAZ-1 Done`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      `comment LAZ-1 "Merged: abc1234"`,
      `transition LAZ-9 In Progress`,
      `labels LAZ-9 lazarus,agent-tirion,${LABEL_J02}`,
      `comment LAZ-9 "Attempt rejected at tests: npm test exited 1 for src/night.ts"`,
      `transition LAZ-9 Needs a person`,
      `labels LAZ-9 lazarus,agent-human,${LABEL_J02}`,
      `comment LAZ-9 "gate failed twice"`,
    ]);
  });

  it("comments instead of moving when the board lacks the status, warning once per status", async () => {
    const { client, calls } = fakeClient({ transitions: { Gate: false } });
    const { sync, warns } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
    await sync.onEvent({ agent: "gate", event: "gate.result", job: "J01", detail: {} });
    expect(warns).toEqual([`Jira board has no status "Gate"`]);
    expect(calls.filter((call) => call.startsWith("comment"))).toEqual([
      `comment LAZ-1 "Status: Gate"`,
      `comment LAZ-1 "Status: Gate"`,
    ]);
    // The agent label is set once; the second event changes nothing.
    expect(calls.filter((call) => call.startsWith("labels"))).toEqual([
      `labels LAZ-1 lazarus,agent-sonarqube,${LABEL_J01}`,
    ]);
  });

  it("cuts comments to their first line and 140 characters, with paths shortened", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    const long = `x/${"y".repeat(400)}`;
    await sync.onEvent({
      agent: "night",
      event: "job.no_safe_fix",
      job: "J01",
      detail: { reason: `Unsafe: /very/long/path/that/keeps/going/src/night.ts\nsecond line\n${long}` },
    });
    const comment = calls.find((call) => call.startsWith("comment")) ?? "";
    const text = JSON.parse(comment.slice(comment.indexOf("\""))) as string;
    expect(text).toBe("Unsafe: src/night.ts");
    expect(text.length).toBeLessThanOrEqual(140);
  });

  it("cuts a 500-character reason to a comment of at most 140 characters", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    const reason = "r".repeat(500);
    await sync.onEvent({ agent: "night", event: "job.no_safe_fix", job: "J01", detail: { reason } });
    const comment = calls.find((call) => call.startsWith("comment")) ?? "";
    const text = JSON.parse(comment.slice(comment.indexOf("\""))) as string;
    expect(text).toBe(reason.slice(0, 140));
    expect(text.length).toBeLessThanOrEqual(140);
  });

  it("warns instead of throwing when the client fails, and the job chain keeps working", async () => {
    const { client, calls } = fakeClient({
      failOn: (method) => (method === "create" ? new Error("Jira API POST /rest/api/3/issue failed with status 500") : undefined),
    });
    const { sync, warns } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Fix build" } });
    expect(warns).toEqual(["Jira API POST /rest/api/3/issue failed with status 500"]);
    expect(calls).toEqual([`find ${LABEL_J01}`, `create Make the build pass again (J01)`]);
    // A later event on the same job still runs: the failed call did not poison the chain.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Fix build" } });
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
    ]);
  });

  it("files a late job ticket with the plan's concern when the plan's own create failed", async () => {
    let createAttempts = 0;
    const { client, calls, createdIssues } = fakeClient({
      failOn: (method) => {
        if (method !== "create") return undefined;
        createAttempts += 1;
        return createAttempts === 1
          ? new Error("Jira API POST /rest/api/3/issue failed with status 500")
          : undefined;
      },
    });
    const { sync, warns } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    // The plan's own create failed once; the job event retried it and took
    // the concern, title and done condition from the remembered plan job.
    expect(warns).toEqual(["Jira API POST /rest/api/3/issue failed with status 500"]);
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
      `transition LAZ-1 In Progress`,
    ]);
    // The failed create is never recorded; this is the one ticket Jira holds.
    expect(createdIssues[0].description).toBe(
      [
        `What: ${J01.title}`,
        `Done when: ${J01.doneCondition}`,
        "Who does what:",
        "- Omega plans the job and merges it",
        "- Tirion writes the fix",
        "- SonarQube checks it at the quality gate",
        "- A person steps in only if the crew gets stuck",
        "",
        `Night: ${NIGHT}`,
      ].join("\n"),
    );
  });

  it("ignores jira.* events and everything before night.started", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Too early" } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "sync", event: "jira.comment.added", job: "J01", detail: {} });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "sync", event: "jira.sync.done", detail: {} });
    expect(calls).toEqual([]);
    // And the night id only counts from night.started onwards.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Fix build" } });
    expect(calls).toEqual([`find ${LABEL_J01}`, `create Make the build pass again (J01)`, `transition LAZ-1 In Progress`]);
  });

  it("takes the night id from night.resumed and keeps moving tickets after a restart", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    // A restarted leg opens its stream with night.resumed, not night.started.
    await sync.onEvent({ agent: "night", event: "night.resumed", detail: { runId: NIGHT, sinceLastEventSeconds: 63 } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
      `transition LAZ-1 In Progress`,
      `labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`,
    ]);
  });

  const ACCOUNTS = {
    omega: "acct-omega",
    tirion: "acct-tirion",
    sonarqube: "acct-sonarqube",
    human: "acct-human",
  };

  it("assigns each agent's account when the sync gives a ticket its agent label", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client, ACCOUNTS);
    await runSmallNight(sync);
    // omega on create (the plan files both tickets), then every label change:
    // tirion on job.started, sonarqube on the first Gate event (tests.result,
    // gate.result changes no label), omega on merge, tirion on J02's
    // job.started and human on needs_human.
    expect(calls.filter((call) => call.startsWith("assign"))).toEqual([
      "assign LAZ-1 acct-omega",
      "assign LAZ-2 acct-omega",
      "assign LAZ-1 acct-tirion",
      "assign LAZ-1 acct-sonarqube",
      "assign LAZ-1 acct-omega",
      "assign LAZ-2 acct-tirion",
      "assign LAZ-2 acct-human",
    ]);
  });

  it("never calls assign when the night carries no agent accounts", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await runSmallNight(sync);
    expect(calls.filter((call) => call.startsWith("assign"))).toEqual([]);
  });

  it("warns once per agent when assign fails, and labels and moves still happen", async () => {
    const { client, calls } = fakeClient({
      failOn: (method) =>
        method === "assign"
          ? new Error("Jira API PUT /rest/api/3/issue/LAZ-1/assignee failed with status 403")
          : undefined,
    });
    const { sync, warns } = makeSync(client, ACCOUNTS);
    await runSmallNight(sync);
    // omega fails on create and again on merge, but is warned about once.
    expect(warns).toEqual([
      "Jira assign for agent omega failed: Jira API PUT /rest/api/3/issue/LAZ-1/assignee failed with status 403",
      "Jira assign for agent tirion failed: Jira API PUT /rest/api/3/issue/LAZ-1/assignee failed with status 403",
      "Jira assign for agent sonarqube failed: Jira API PUT /rest/api/3/issue/LAZ-1/assignee failed with status 403",
      "Jira assign for agent human failed: Jira API PUT /rest/api/3/issue/LAZ-1/assignee failed with status 403",
    ]);
    // The moves and labels of the night all still happened.
    expect(calls.filter((call) => call.startsWith("transition"))).toEqual([
      "transition LAZ-1 In Progress",
      "transition LAZ-1 Gate",
      "transition LAZ-1 Done",
      "transition LAZ-2 In Progress",
      "transition LAZ-2 Needs a person",
    ]);
    expect(calls.filter((call) => call.startsWith("labels"))).toEqual([
      `labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`,
      `labels LAZ-1 lazarus,agent-sonarqube,${LABEL_J01}`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      `labels LAZ-2 lazarus,agent-tirion,${LABEL_J02}`,
      `labels LAZ-2 lazarus,agent-human,${LABEL_J02}`,
    ]);
    // Every label change still tried to assign, including the failed ones.
    expect(calls.filter((call) => call.startsWith("assign"))).toHaveLength(7);
  });

  it("a repeat of the same status skips the transition but relabels, reassigns and comments", async () => {
    const { client, calls } = fakeClient({
      found: {
        [LABEL_J01]: { key: "LAZ-1", status: "Done", labels: ["lazarus", "agent-tirion", LABEL_J01] },
      },
    });
    const { sync } = makeSync(client, ACCOUNTS);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "merge", event: "job.merged", job: "J01", detail: { commitSha: "abc1234def5678" } });
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      "assign LAZ-1 acct-omega",
      `comment LAZ-1 "Merged: abc1234"`,
    ]);
  });

  it("counts a different-case status as the same and skips the transition", async () => {
    const { client, calls } = fakeClient({
      found: {
        [LABEL_J01]: { key: "LAZ-1", status: "IN PROGRESS", labels: ["lazarus", "agent-omega", LABEL_J01] },
      },
    });
    const { sync } = makeSync(client, ACCOUNTS);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`,
      "assign LAZ-1 acct-tirion",
    ]);
  });

  it("moves a ticket back to an earlier status as a real move", async () => {
    const { client, calls } = fakeClient({});
    const { sync } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
    // A second attempt starts again: Gate back to In Progress is a real move.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(calls.filter((call) => call.startsWith("transition"))).toEqual([
      "transition LAZ-1 In Progress",
      "transition LAZ-1 Gate",
      "transition LAZ-1 In Progress",
    ]);
  });

  it("creates at most maxTickets tickets; events for the other jobs make no calls", async () => {
    const { client, calls, createdIssues } = fakeClient({});
    const warns: string[] = [];
    const sync = createJiraSync(client, {
      warn: vi.fn((message: string) => warns.push(message)),
      maxTickets: 3,
    });
    const eight = Array.from({ length: 8 }, (_, index) => ({
      id: `J${String(index + 1).padStart(2, "0")}`,
      title: `Fix J${String(index + 1).padStart(2, "0")}`,
      concern: "build",
      doneCondition: "npm run build exits 0",
    }));
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent(eight));
    expect(createdIssues.map((issue) => issue.summary)).toEqual([
      "Make the build pass again (J01)",
      "Make the build pass again (J02)",
      "Make the build pass again (J03)",
    ]);
    const callsAfterPlan = [...calls];
    await sync.onEvent({ agent: "night", event: "job.started", job: "J04", detail: { title: "Fix J04" } });
    await sync.onEvent({ agent: "merge", event: "job.merged", job: "J05", detail: { commitSha: "abc1234def5678" } });
    await sync.onEvent({ agent: "night", event: "job.needs_human", job: "J08", detail: { reasons: ["gate failed twice"] } });
    expect(calls).toEqual(callsAfterPlan);
    expect(warns).toEqual([]);
  });

  it("files at most the default 4 tickets when no maxTickets option is given", async () => {
    const { client, createdIssues } = fakeClient({});
    const { sync } = makeSync(client);
    const five = Array.from({ length: 5 }, (_, index) => ({
      id: `J${String(index + 1).padStart(2, "0")}`,
      title: `Fix J${String(index + 1).padStart(2, "0")}`,
      concern: "build",
      doneCondition: "npm run build exits 0",
    }));
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent(five));
    expect(createdIssues).toHaveLength(4);
  });

  it("a resumed night that finds maxTickets existing tickets creates none and moves only those", async () => {
    const { client, calls, createdIssues } = fakeClient({
      found: {
        [LABEL_J01]: { key: "LAZ-1", status: "Done", labels: ["lazarus", "agent-omega", LABEL_J01] },
        [LABEL_J02]: { key: "LAZ-2", status: "To Do", labels: ["lazarus", "agent-omega", LABEL_J02] },
        [LABEL_J03]: { key: "LAZ-3", status: "To Do", labels: ["lazarus", "agent-omega", LABEL_J03] },
      },
    });
    const sync = createJiraSync(client, {
      warn: vi.fn(() => {}),
      maxTickets: 3,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([
      J01,
      J02,
      { id: "J03", title: "Fix J03", concern: "build", doneCondition: "npm run build exits 0" },
      { id: "J04", title: "Fix J04", concern: "build", doneCondition: "npm run build exits 0" },
    ]));
    expect(createdIssues).toEqual([]);
    // The tickets the night found again keep moving as before.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J02", detail: { title: J02.title } });
    expect(calls).toContain("transition LAZ-2 In Progress");
    // A job without a ticket is ignored: no find, no create, no warn.
    const callsBefore = [...calls];
    await sync.onEvent({ agent: "night", event: "job.started", job: "J04", detail: { title: "Fix J04" } });
    expect(calls).toEqual(callsBefore);
  });
});

describe("createJiraSync with chat and GitHub issue wiring", () => {
  const JIRA_BASE = "https://jira.example.com";
  const PATIENT_REPO = "https://github.com/lazarus/patient";

  /** A chat notifier fake that records every posted line, or throws or fails. */
  function fakeNotifier(settings: { fail?: boolean; failTexts?: string[] } = {}) {
    const lines: string[] = [];
    const notifier: JiraNotifier = {
      notify: vi.fn(async (line: string) => {
        if (settings.fail) throw new Error("webhook down");
        lines.push(line);
        return settings.failTexts === undefined;
      }),
      lastFailures: vi.fn(() => settings.failTexts ?? []),
    };
    return { notifier, lines };
  }

  /** An issue tracker fake that records every call, finds nothing unless told. */
  function fakeTracker(
    settings: { existing?: TrackedIssue | null; failOnOpen?: boolean; failOpenOnce?: boolean } = {},
  ) {
    const calls: string[] = [];
    const opened: Array<{ title: string; body: string; labels: string[] }> = [];
    let number = 0;
    let openAttempts = 0;
    const tracker: IssueTracker = {
      findIssueByMarker: vi.fn(async (marker: string) => {
        calls.push(`findmarker ${marker}`);
        return settings.existing ?? null;
      }),
      openIssue: vi.fn(async (input: { title: string; body: string; labels: string[] }) => {
        calls.push(`open ${input.title}`);
        openAttempts += 1;
        if (settings.failOnOpen || (settings.failOpenOnce === true && openAttempts === 1)) {
          throw new Error("GitHub API POST /repos/lazarus/repo/issues failed with status 500");
        }
        opened.push(input);
        number += 1;
        return { number, url: `https://github.com/lazarus/repo/issues/${number}` };
      }),
      comment: vi.fn(async (issue: number, text: string) => {
        calls.push(`ghcomment #${issue} ${JSON.stringify(text)}`);
      }),
      close: vi.fn(async (issue: number, text: string) => {
        calls.push(`ghclose #${issue} ${JSON.stringify(text)}`);
      }),
      label: vi.fn(async (issue: number, name: string) => {
        calls.push(`ghlabel #${issue} ${name}`);
      }),
    };
    return { tracker, calls, opened };
  }

  function makeWiredSync(
    client: JiraClient,
    options: {
      notifier?: JiraNotifier | null;
      issues?: IssueTracker | null;
      jiraBaseUrl?: string;
      patientRepoUrl?: string;
    } = {},
  ) {
    const warns: string[] = [];
    const sync = createJiraSync(client, {
      warn: vi.fn((message: string) => warns.push(message)),
      notifier: options.notifier ?? null,
      issues: options.issues ?? null,
      jiraBaseUrl: options.jiraBaseUrl,
      patientRepoUrl: options.patientRepoUrl,
    });
    return { sync, warns };
  }

  it("runs one ticket's whole life: one chat line per real move, one linked issue, comments in order and a close", async () => {
    const { client, calls } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync, warns } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
    await sync.onEvent({ agent: "gate", event: "gate.result", job: "J01", detail: {} });
    await sync.onEvent({ agent: "merge", event: "job.merged", job: "J01", detail: { commitSha: "abc1234def5678" } });
    expect(warns).toEqual([]);
    expect(chat.lines).toEqual([
      "🆕 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
      "🔧 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Tirion is on it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
      "🔍 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · SonarQube is checking · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
      "✅ [Make the build pass again](https://github.com/lazarus/repo/issues/1) · merged · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
    expect(tracker.calls).toEqual([
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `ghcomment #1 ${JSON.stringify("In Progress · Tirion")}`,
      `ghcomment #1 ${JSON.stringify("Gate · SonarQube")}`,
      `ghclose #1 ${JSON.stringify("Done · Omega\nMerged: abc1234")}`,
    ]);
    expect(tracker.opened[0]?.labels).toEqual(["night-job"]);
    expect(tracker.opened[0]?.body).toBe(
      [
        `What: ${J01.title}`,
        `Done when: ${J01.doneCondition}`,
        "Who does what:",
        "- Omega plans the job and merges it",
        "- Tirion writes the fix",
        "- SonarQube checks it at the quality gate",
        "- A person steps in only if the crew gets stuck",
        "",
        `Night: ${NIGHT}`,
        "",
        `${JIRA_BASE}/browse/LAZ-1`,
        "",
        LABEL_J01,
      ].join("\n"),
    );
    expect(calls).toContain("remotelink LAZ-1 https://github.com/lazarus/repo/issues/1 GitHub issue #1");
    expect(calls).toContain('comment LAZ-1 "GitHub issue: https://github.com/lazarus/repo/issues/1"');
  });

  it("posts a new ticket's line after its issue exists, carrying both links", async () => {
    const { client } = fakeClient({});
    const order: string[] = [];
    const tracker = fakeTracker();
    vi.mocked(tracker.tracker.openIssue).mockImplementation(async () => {
      order.push("open");
      return { number: 1, url: "https://github.com/lazarus/repo/issues/1" };
    });
    const lines: string[] = [];
    const notifier: JiraNotifier = {
      notify: vi.fn(async (line: string) => {
        order.push("chat");
        lines.push(line);
        return true;
      }),
      lastFailures: vi.fn(() => []),
    };
    const { sync } = makeWiredSync(client, {
      notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    // The issue exists before the line is built, so the line carries both links.
    expect(order).toEqual(["open", "chat"]);
    expect(lines).toEqual([
      "🆕 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
  });

  it("still posts a new ticket's line once, with the Jira link, when the issue cannot be opened", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker({ failOnOpen: true });
    const { sync, warns } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    expect(chat.lines).toEqual([
      "🆕 [Make the build pass again](https://jira.example.com/browse/LAZ-1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
    expect(warns).toEqual(["GitHub API POST /repos/lazarus/repo/issues failed with status 500"]);
    // A later event retries the link but never posts the created line again.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(chat.lines.filter((line) => line.startsWith("🆕"))).toHaveLength(1);
    expect(chat.lines).toHaveLength(2);
  });

  it("gives a move line both the issue and the ticket links", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(chat.lines.at(-1)).toBe(
      "🔧 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Tirion is on it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
  });

  it("reads already fixed on the Done line when the job.already_done event arrives", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const { sync } = makeWiredSync(client, { notifier: chat.notifier, jiraBaseUrl: JIRA_BASE });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({
      agent: "night",
      event: "job.already_done",
      job: "J01",
      detail: { condition: "npm run build exits 0" },
    });
    expect(chat.lines.at(-1)).toBe(
      "✅ [Make the build pass again](https://jira.example.com/browse/LAZ-1) · already fixed · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
  });

  it("links the merged words to the commit when the merge was pushed and the patient repo url is known", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      jiraBaseUrl: JIRA_BASE,
      patientRepoUrl: PATIENT_REPO,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({
      agent: "merge",
      event: "job.merged",
      job: "J01",
      detail: { commitSha: "abc1234def5678", pushed: true },
    });
    expect(chat.lines.at(-1)).toBe(
      "✅ [Make the build pass again](https://jira.example.com/browse/LAZ-1) · [merged](https://github.com/lazarus/patient/commit/abc1234def5678) · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
  });

  it("leaves the merged words unlinked when the merge was not pushed", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      jiraBaseUrl: JIRA_BASE,
      patientRepoUrl: PATIENT_REPO,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({
      agent: "merge",
      event: "job.merged",
      job: "J01",
      detail: { commitSha: "abc1234def5678", pushed: false },
    });
    expect(chat.lines.at(-1)).toBe(
      "✅ [Make the build pass again](https://jira.example.com/browse/LAZ-1) · merged · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
  });

  it("leaves the merged words unlinked when the patient repo url is unknown", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const { sync } = makeWiredSync(client, { notifier: chat.notifier, jiraBaseUrl: JIRA_BASE });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({
      agent: "merge",
      event: "job.merged",
      job: "J01",
      detail: { commitSha: "abc1234def5678", pushed: true },
    });
    expect(chat.lines.at(-1)).toBe(
      "✅ [Make the build pass again](https://jira.example.com/browse/LAZ-1) · merged · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
  });

  it("posts nothing for a repeat of the same status", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    const linesAfterFirst = [...chat.lines];
    const trackerCallsAfterFirst = [...tracker.calls];
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(chat.lines).toEqual(linesAfterFirst);
    expect(tracker.calls).toEqual(trackerCallsAfterFirst);
    expect(linesAfterFirst).toEqual([
      "🆕 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
      "🔧 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Tirion is on it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
  });

  it("labels the issue needs-a-person and leaves it open on Needs a person", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({ agent: "night", event: "job.needs_human", job: "J01", detail: { reasons: ["gate failed twice"] } });
    expect(chat.lines[2]).toBe(
      "🙋 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · needs you · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    );
    expect(tracker.calls).toEqual([
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `ghcomment #1 ${JSON.stringify("In Progress · Tirion")}`,
      `ghcomment #1 ${JSON.stringify("Needs a person · a person\ngate failed twice")}`,
      "ghlabel #1 needs-a-person",
    ]);
    expect(tracker.calls.filter((call) => call.startsWith("ghclose"))).toEqual([]);
  });

  it("restarts, finds the existing issue and opens none", async () => {
    const { client, calls } = fakeClient({
      found: {
        [LABEL_J01]: { key: "LAZ-1", status: "To Do", labels: ["lazarus", "agent-omega", LABEL_J01] },
      },
    });
    const chat = fakeNotifier();
    const tracker = fakeTracker({ existing: { number: 41, url: "https://github.com/lazarus/repo/issues/41" } });
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    expect(tracker.calls.filter((call) => call.startsWith("open"))).toEqual([]);
    expect(calls.filter((call) => call.startsWith("remotelink"))).toEqual([]);
    expect(calls.filter((call) => call.startsWith(`comment LAZ-1 "GitHub issue:`))).toEqual([]);
    expect(chat.lines).toEqual([
      "🔧 [Make the build pass again](https://github.com/lazarus/repo/issues/41) · Tirion is on it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
    expect(tracker.calls).toContain(`ghcomment #41 ${JSON.stringify("In Progress · Tirion")}`);
  });

  it("only warns when the notifier or the tracker fails, and the night moves on", async () => {
    const { client, calls } = fakeClient({});
    const chat = fakeNotifier({ fail: true });
    const tracker = fakeTracker({ failOnOpen: true });
    const { sync, warns } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    // The issue link runs before the created line, so its failure warns first.
    expect(warns).toEqual([
      "GitHub API POST /repos/lazarus/repo/issues failed with status 500",
      "webhook down",
      "webhook down",
    ]);
    expect(calls).toContain("transition LAZ-1 In Progress");
    expect(calls).toContain(`labels LAZ-1 lazarus,agent-tirion,${LABEL_J01}`);
    // No token or webhook URL ever shows up in a warning.
    expect(warns.every((message) => !message.includes("https://"))).toBe(true);
  });

  it("warns once per distinct notify failure text and the night moves on", async () => {
    const { client, calls } = fakeClient({});
    const chat = fakeNotifier({
      failTexts: ["Discord post failed with status 500 after 3 tries"],
    });
    const { sync, warns } = makeWiredSync(client, { notifier: chat.notifier });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
    // Every notify resolved false with the same text; the text warns once.
    expect(warns).toEqual(["Discord post failed with status 500 after 3 tries"]);
    // The failed chat lines never stopped the ticket's own work.
    expect(calls).toContain("transition LAZ-1 In Progress");
    expect(calls).toContain("transition LAZ-1 Gate");
  });

  it("stays quiet when a false notify hands out no failure text", async () => {
    const { client } = fakeClient({});
    const chat = fakeNotifier({ failTexts: [] });
    const { sync, warns } = makeWiredSync(client, { notifier: chat.notifier });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    expect(warns).toEqual([]);
  });

  it("warns once for the down webhook while the healthy one keeps its line", async () => {
    const discordLines: string[] = [];
    const fetchImpl = vi.fn(async (url: unknown, init: RequestInit | undefined) => {
      if (String(url) === DISCORD_URL) {
        discordLines.push(String(JSON.parse(init?.body ?? "{}").content));
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 500 });
    });
    const notifier = createJiraNotifier({
      env: {
        JIRA_CHAT_UPDATES: "1",
        DISCORD_WEBHOOK_URL: DISCORD_URL,
        SLACK_WEBHOOK_URL: SLACK_URL,
      },
      fetch: fetchImpl as unknown as typeof fetch,
      sleep: async () => {},
    });
    const { client, calls } = fakeClient({});
    const { sync, warns } = makeWiredSync(client, { notifier });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    // Discord got both lines even though Slack never answers.
    expect(discordLines).toEqual([
      "🆕 Make the build pass again · Omega planned it · LAZ-1",
      "🔧 Make the build pass again · Tirion is on it · LAZ-1",
    ]);
    // Slack's 500 fails three tries per line and warns once; no URL rides along.
    expect(warns).toEqual(["Slack post failed with status 500 after 3 tries"]);
    expect(
      warns.every((message) => !message.includes("https://") && !message.includes("token")),
    ).toBe(true);
    // The ticket's own work went on.
    expect(calls).toContain("transition LAZ-1 In Progress");
  });

  it("retries the failed issue link on the next event, giving one issue, one link and one comment", async () => {
    const { client, calls } = fakeClient({});
    const tracker = fakeTracker({ failOpenOnce: true });
    const { sync, warns } = makeWiredSync(client, {
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    // The plan's own link failed once and warned with method, path and status.
    expect(warns).toEqual(["GitHub API POST /repos/lazarus/repo/issues failed with status 500"]);
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    // The next event linked the issue: one issue, one remote link, one comment.
    expect(tracker.opened).toHaveLength(1);
    expect(tracker.opened[0]?.title).toBe("Make the build pass again (J01)");
    expect(tracker.opened[0]?.body).toContain(LABEL_J01);
    expect(calls.filter((call) => call.startsWith("remotelink"))).toEqual([
      "remotelink LAZ-1 https://github.com/lazarus/repo/issues/1 GitHub issue #1",
    ]);
    expect(calls.filter((call) => call.startsWith(`comment LAZ-1 "GitHub issue:`))).toEqual([
      `comment LAZ-1 "GitHub issue: https://github.com/lazarus/repo/issues/1"`,
    ]);
    // The retry found by the ticket's own marker, and the move of the event
    // that linked the issue mirrors to the issue as usual.
    expect(tracker.calls).toEqual([
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `ghcomment #1 ${JSON.stringify("In Progress · Tirion")}`,
    ]);
    // The one failure warned once, with method, path and status, never a token.
    expect(warns[0]).toContain("POST");
    expect(warns[0]).toContain("/repos/lazarus/repo/issues");
    expect(warns[0]).toContain("status 500");
    expect(warns).toHaveLength(1);
    expect(warns.every((message) => !message.includes("token"))).toBe(true);
  });

  it("stops the link tries after three failures and warns once", async () => {
    const { client, calls } = fakeClient({});
    const tracker = fakeTracker({ failOnOpen: true });
    const { sync, warns } = makeWiredSync(client, {
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: J01.title } });
    await sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} });
    // Three tries in total: the plan's own plus one retry on each later event.
    expect(tracker.calls.filter((call) => call.startsWith("open "))).toHaveLength(3);
    const trackerCallsAfterThree = [...tracker.calls];
    await sync.onEvent({ agent: "gate", event: "gate.result", job: "J01", detail: {} });
    await sync.onEvent({ agent: "merge", event: "job.merged", job: "J01", detail: { commitSha: "abc1234def5678" } });
    // The budget is spent: later events make no further link tries.
    expect(tracker.calls).toEqual(trackerCallsAfterThree);
    // The ticket still moves on Jira even without its issue.
    expect(calls).toContain("transition LAZ-1 Done");
    // The failure warned once, with method, path and status, never a token.
    expect(warns).toEqual(["GitHub API POST /repos/lazarus/repo/issues failed with status 500"]);
    expect(warns.every((message) => !message.includes("token"))).toBe(true);
  });

  it("opens issues one at a time when two jobs are planned together", async () => {
    const { client } = fakeClient({});
    let inFlight = 0;
    let maxInFlight = 0;
    const opened: string[] = [];
    const tracker: IssueTracker = {
      findIssueByMarker: vi.fn(async () => null),
      openIssue: vi.fn(async (input: { title: string; body: string; labels: string[] }) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        opened.push(input.title);
        return { number: opened.length, url: `https://github.com/lazarus/repo/issues/${opened.length}` };
      }),
      comment: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      label: vi.fn(async () => {}),
    };
    const { sync } = makeWiredSync(client, { issues: tracker });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01, J02]));
    // The two job chains ran in parallel but never opened an issue at once.
    expect(maxInFlight).toBe(1);
    expect(opened).toHaveLength(2);
    expect(opened).toContain("Make the build pass again (J01)");
    expect(opened).toContain("Upgrade an outdated package (J02)");
  });

  it("never overlaps GitHub issue writes when two jobs move at once", async () => {
    const { client } = fakeClient({});
    let inFlight = 0;
    let maxInFlight = 0;
    async function tracked(): Promise<void> {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
    }
    let number = 0;
    const tracker: IssueTracker = {
      findIssueByMarker: vi.fn(async () => null),
      openIssue: vi.fn(async (input: { title: string; body: string; labels: string[] }) => {
        await tracked();
        number += 1;
        return { number, url: `https://github.com/lazarus/repo/issues/${number}` };
      }),
      comment: vi.fn(async () => {
        await tracked();
      }),
      close: vi.fn(async () => {
        await tracked();
      }),
      label: vi.fn(async () => {
        await tracked();
      }),
    };
    const { sync } = makeWiredSync(client, { issues: tracker });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01, J02]));
    // Both jobs move at the same moment; their issue mirrors never overlap.
    await Promise.all([
      sync.onEvent({ agent: "verifier", event: "tests.result", job: "J01", detail: {} }),
      sync.onEvent({ agent: "verifier", event: "tests.result", job: "J02", detail: {} }),
    ]);
    expect(maxInFlight).toBe(1);
  });

  it("comments a partly fixed job on the ticket and its issue without moving, relabelling or posting to chat", async () => {
    const { client, calls } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync, warns } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } });
    expect(warns).toEqual([]);
    // The ticket only got its create, its issue link and the partial note:
    // no transition, no label change and no assign for the partial event.
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `create Make the build pass again (J01)`,
      `remotelink LAZ-1 https://github.com/lazarus/repo/issues/1 GitHub issue #1`,
      `comment LAZ-1 "GitHub issue: https://github.com/lazarus/repo/issues/1"`,
      `comment LAZ-1 "Partly fixed: fixed 8 of 10 target tests; 2 still fail"`,
    ]);
    expect(chat.lines).toEqual([
      "🆕 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
    expect(tracker.calls).toEqual([
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `ghcomment #1 ${JSON.stringify("Partly fixed: fixed 8 of 10 target tests; 2 still fail")}`,
    ]);
  });

  it("cuts a long partial note to 140 characters on the ticket and on the issue", async () => {
    const { client, calls } = fakeClient({});
    const tracker = fakeTracker();
    const { sync } = makeWiredSync(client, { issues: tracker.tracker });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    const note = `fixed 8 of 10 target tests; 2 still fail: ${"x".repeat(300)}`;
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note } });
    const expected = `Partly fixed: ${note}`.slice(0, 140);
    expect(expected).toHaveLength(140);
    const comment = calls.find((call) => call.startsWith(`comment LAZ-1 "Partly`)) ?? "";
    expect(JSON.parse(comment.slice(comment.indexOf("\"")))).toBe(expected);
    expect(tracker.calls).toContain(`ghcomment #1 ${JSON.stringify(expected)}`);
  });

  it("comments on the closed GitHub issue of a merged ticket when the job.partial arrives", async () => {
    const { client, calls } = fakeClient({});
    const chat = fakeNotifier();
    const tracker = fakeTracker();
    const { sync } = makeWiredSync(client, {
      notifier: chat.notifier,
      issues: tracker.tracker,
      jiraBaseUrl: JIRA_BASE,
    });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "merge", event: "job.merged", job: "J01", detail: { commitSha: "abc1234def5678" } });
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } });
    // The merge closed the issue; the partial note still comments on it.
    expect(tracker.calls).toEqual([
      `findmarker ${LABEL_J01}`,
      "open Make the build pass again (J01)",
      `ghclose #1 ${JSON.stringify("Done · Omega\nMerged: abc1234")}`,
      `ghcomment #1 ${JSON.stringify("Partly fixed: fixed 8 of 10 target tests; 2 still fail")}`,
    ]);
    // The partial event posted nothing new to chat and moved nothing.
    expect(chat.lines).toEqual([
      "🆕 [Make the build pass again](https://github.com/lazarus/repo/issues/1) · Omega planned it · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
      "✅ [Make the build pass again](https://github.com/lazarus/repo/issues/1) · merged · [LAZ-1](https://jira.example.com/browse/LAZ-1)",
    ]);
    expect(calls).toContain(`comment LAZ-1 "Partly fixed: fixed 8 of 10 target tests; 2 still fail"`);
  });

  it("comments a partly fixed job on the ticket alone when no issue tracker is wired", async () => {
    const { client, calls } = fakeClient({});
    const { sync, warns } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } });
    expect(warns).toEqual([]);
    expect(calls.filter((call) => call.startsWith("comment"))).toEqual([
      `comment LAZ-1 "Partly fixed: fixed 8 of 10 target tests; 2 still fail"`,
    ]);
  });

  it("comments on the ticket alone when the partial event's issue link could not open", async () => {
    const { client, calls } = fakeClient({});
    const tracker = fakeTracker({ failOnOpen: true });
    const { sync, warns } = makeWiredSync(client, { issues: tracker.tracker });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } });
    // The link failed once and warned; the partial note went to the ticket only.
    expect(warns).toEqual(["GitHub API POST /repos/lazarus/repo/issues failed with status 500"]);
    expect(tracker.calls.filter((call) => call.startsWith("ghcomment"))).toEqual([]);
    expect(calls).toContain(`comment LAZ-1 "Partly fixed: fixed 8 of 10 target tests; 2 still fail"`);
  });

  it("warns when the partial note's issue comment fails and the night moves on", async () => {
    const { client, calls } = fakeClient({});
    const tracker: IssueTracker = {
      findIssueByMarker: vi.fn(async () => ({ number: 7, url: "https://github.com/lazarus/repo/issues/7" })),
      openIssue: vi.fn(async () => ({ number: 7, url: "https://github.com/lazarus/repo/issues/7" })),
      comment: vi.fn(async () => {
        throw new Error("GitHub API POST /repos/lazarus/repo/issues/7/comments failed with status 500");
      }),
      close: vi.fn(async () => {}),
      label: vi.fn(async () => {}),
    };
    const { sync, warns } = makeWiredSync(client, { issues: tracker });
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent(planEvent([J01]));
    await sync.onEvent({ agent: "night", event: "job.partial", job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } });
    // The Jira comment landed; the failed issue comment only warned.
    expect(calls).toContain(`comment LAZ-1 "Partly fixed: fixed 8 of 10 target tests; 2 still fail"`);
    expect(warns).toEqual(["GitHub API POST /repos/lazarus/repo/issues/7/comments failed with status 500"]);
  });
});

describe("parseAgentAccounts", () => {
  it("reads the four crew accounts from a normal string", () => {
    expect(
      parseAgentAccounts("omega=acct-omega,tirion=acct-tirion,sonarqube=acct-sonarqube,human=acct-human"),
    ).toEqual({
      omega: "acct-omega",
      tirion: "acct-tirion",
      sonarqube: "acct-sonarqube",
      human: "acct-human",
    });
  });

  it("ignores spaces around names and ids", () => {
    expect(parseAgentAccounts("  omega = acct-omega , tirion=acct-tirion  ")).toEqual({
      omega: "acct-omega",
      tirion: "acct-tirion",
    });
  });

  it("drops unknown names, entries without an id and empty ids", () => {
    expect(parseAgentAccounts("omega=acct-omega,planner=acct-planner,nonsense,tirion=")).toEqual({
      omega: "acct-omega",
    });
  });

  it("returns an empty map for an empty string", () => {
    expect(parseAgentAccounts("")).toEqual({});
  });
});
