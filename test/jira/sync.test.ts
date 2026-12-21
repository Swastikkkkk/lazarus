import { describe, expect, it, vi } from "vitest";
import { createJiraSync, parseAgentAccounts } from "../../src/jira/sync.js";
import type { JiraClient, JiraIssueSummary } from "../../src/jira/client.js";
import type { LogEvent } from "../../src/log/jsonl-logger.js";

const NIGHT = "night-50683476196";
const LABEL_J01 = `lz-${NIGHT}-j01`;
const LABEL_J02 = `lz-${NIGHT}-j02`;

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
      `transition LAZ-1 Gate`,
      `transition LAZ-1 Done`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      `comment LAZ-1 "Merged: abc1234"`,
      `transition LAZ-2 In Progress`,
      `labels LAZ-2 lazarus,agent-tirion,${LABEL_J02}`,
      `comment LAZ-2 "Attempt rejected at tests: npm test exited 1 for src/night.ts"`,
      `transition LAZ-2 In Progress`,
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
      `transition LAZ-1 Gate`,
      `transition LAZ-1 Done`,
      `labels LAZ-1 lazarus,agent-omega,${LABEL_J01}`,
      `comment LAZ-1 "Merged: abc1234"`,
      `transition LAZ-9 In Progress`,
      `labels LAZ-9 lazarus,agent-tirion,${LABEL_J02}`,
      `comment LAZ-9 "Attempt rejected at tests: npm test exited 1 for src/night.ts"`,
      `transition LAZ-9 In Progress`,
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

  it("cuts comments to their first line and 300 characters, with paths shortened", async () => {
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
    expect(text.length).toBeLessThanOrEqual(300);
  });

  it("warns instead of throwing when the client fails, and the job chain keeps working", async () => {
    const { client, calls } = fakeClient({
      failOn: (method) => (method === "create" ? new Error("Jira API POST /rest/api/3/issue failed with status 500") : undefined),
    });
    const { sync, warns } = makeSync(client);
    await sync.onEvent({ agent: "night", event: "night.started", detail: { runId: NIGHT } });
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Fix build" } });
    expect(warns).toEqual(["Jira API POST /rest/api/3/issue failed with status 500"]);
    expect(calls).toEqual([`find ${LABEL_J01}`, `create Fix a flagged issue (J01)`]);
    // A later event on the same job still runs: the failed call did not poison the chain.
    await sync.onEvent({ agent: "night", event: "job.started", job: "J01", detail: { title: "Fix build" } });
    expect(calls).toEqual([
      `find ${LABEL_J01}`,
      `create Fix a flagged issue (J01)`,
      `find ${LABEL_J01}`,
      `create Fix a flagged issue (J01)`,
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
    expect(calls).toEqual([`find ${LABEL_J01}`, `create Fix a flagged issue (J01)`, `transition LAZ-1 In Progress`]);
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
      "transition LAZ-1 Gate",
      "transition LAZ-1 Done",
      "transition LAZ-2 In Progress",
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
