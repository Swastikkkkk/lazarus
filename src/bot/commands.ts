/**
 * The chat bot's commands, with no Discord or Slack code in sight.
 *
 * runCommand turns one command name and its arguments into a plain-text reply
 * (at most 1900 characters). "goodnight" and "wakeup" are reserved for the
 * night's owner; "status" and "report" are open to everyone. A GitHub failure
 * never leaks its text or the token: the reply is always the same gentle line.
 * Replies are short and easy to scan, and never carry the raw run id; the
 * report text passes through unchanged, as the one exception.
 */

import type { GithubClient, NightRun } from "./github.js";

/** Everything runCommand needs beyond the command itself. */
export interface CommandContext {
  /** The id of the user who sent the command. */
  userId: string;
  /** The user ids allowed to start or stop a night. */
  allowedUserIds: Set<string>;
  /** The GitHub client the commands talk through. */
  github: GithubClient;
  /** The clock: when "now" is, for the age of a run. */
  now: () => Date;
}

/** The reply of runCommand: plain text, at most 1900 characters. */
export interface CommandResult {
  text: string;
}

const MAX_TEXT = 1900;
const DEFAULT_HOURS = 7;
const MIN_HOURS = 1;
const MAX_HOURS = 7;
/** Above this the night runs in legs: one 330-minute leg, then more. */
const LONG_NIGHT_THRESHOLD = 5.5;

const OWNER_MESSAGE = "🔒 Only the night's owner can start or stop a night.";
const GITHUB_MESSAGE = "⚠️ GitHub didn't answer. Try again in a minute.";
const UNKNOWN_MESSAGE = "Commands: status, report, goodnight [1-7], wakeup";
const NO_RUN_MESSAGE = "No night has run yet.";
const NO_REPORT_MESSAGE = "No morning report yet.";
const BAD_HOURS_MESSAGE = "Pick 1 to 7 hours.";
const NOTHING_RUNNING_MESSAGE = "No night is running.";

/** Statuses that mean a night is queued or running right now. */
const ACTIVE_STATUSES = new Set(["queued", "in_progress", "waiting", "requested"]);

/** Runs one chat command and returns its plain-text reply. */
export async function runCommand(
  name: string,
  args: string[],
  ctx: CommandContext,
): Promise<CommandResult> {
  const command = name.trim().toLowerCase();
  try {
    switch (command) {
      case "status":
        return { text: clip(await statusText(ctx)) };
      case "report":
        return { text: clip(await reportText(ctx)) };
      case "goodnight":
        if (!isOwner(ctx)) return { text: OWNER_MESSAGE };
        return { text: clip(await goodnightText(ctx, args)) };
      case "wakeup":
        if (!isOwner(ctx)) return { text: OWNER_MESSAGE };
        return { text: clip(await wakeupText(ctx)) };
      default:
        return { text: UNKNOWN_MESSAGE };
    }
  } catch {
    // A GitHub failure (or anything else) never leaks its text or the token.
    return { text: GITHUB_MESSAGE };
  }
}

function isOwner(ctx: CommandContext): boolean {
  return ctx.allowedUserIds.has(ctx.userId);
}

/** Keeps a reply at most 1900 characters, marked with "..." when cut. */
function clip(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  return `${text.slice(0, MAX_TEXT - 3)}...`;
}

function isActive(run: { status: string }): boolean {
  return ACTIVE_STATUSES.has(run.status);
}

function ageInMinutes(startedAt: string, now: Date): number {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.round((now.getTime() - started) / 60_000));
}

function ageInHours(startedAt: string, now: Date): number {
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.round((now.getTime() - started) / 3_600_000));
}

async function statusText(ctx: CommandContext): Promise<string> {
  const run = await ctx.github.latestNightRun();
  if (!run) return NO_RUN_MESSAGE;
  if (isActive(run)) {
    const minutes = ageInMinutes(run.startedAt, ctx.now());
    return `🌙 Night shift on: started ${minutes} min ago\n${run.htmlUrl}`;
  }
  const hours = ageInHours(run.startedAt, ctx.now());
  return `☀️ Last night: ${outcomeWord(run)} ${hours} h ago\n${run.htmlUrl}`;
}

/** A finished run's outcome in one short word: done, stopped, failed or the conclusion. */
function outcomeWord(run: NightRun): string {
  const value = run.conclusion ?? run.status;
  switch (value) {
    case "success":
      return "done";
    case "cancelled":
      return "stopped";
    case "failure":
      return "failed";
    default:
      return value;
  }
}

async function reportText(ctx: CommandContext): Promise<string> {
  const text = await ctx.github.latestReportText();
  if (text === null) return NO_REPORT_MESSAGE;
  return text;
}

/** Parses the optional hours argument; null means "pick 1 to 7 hours.". */
function parseHours(arg: string | undefined): number | null {
  if (arg === undefined) return DEFAULT_HOURS;
  const value = Number(arg);
  if (!Number.isFinite(value) || value < MIN_HOURS || value > MAX_HOURS) return null;
  return value;
}

/** The exact inputs night.yml gets for a requested night length. */
function dispatchInputs(hours: number): Record<string, string> {
  const inputs: Record<string, string> = {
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
  };
  if (hours > LONG_NIGHT_THRESHOLD) {
    // A long night runs in legs: this leg stops at 330 minutes and the next
    // one continues with the whole night's budget. The night stops starting
    // jobs about 35 minutes before its deadline, so night_hours gets a
    // 45-minute top-up to still deliver the hours that were asked for.
    inputs.minutes = "330";
    inputs.legs_left = "1";
    inputs.night_hours = String(hours + 0.75);
  } else {
    inputs.minutes = String(Math.round(hours * 60 + 12));
    inputs.legs_left = "0";
    inputs.night_hours = "";
  }
  return inputs;
}

async function goodnightText(ctx: CommandContext, args: string[]): Promise<string> {
  const hours = parseHours(args[0]);
  if (hours === null) return BAD_HOURS_MESSAGE;
  const run = await ctx.github.latestNightRun();
  if (run && isActive(run)) {
    return "🌙 A night is already on.";
  }
  await ctx.github.dispatchNight(dispatchInputs(hours));
  return `🌙 Good night. ${hours} h shift starting.`;
}

async function wakeupText(ctx: CommandContext): Promise<string> {
  const run = await ctx.github.latestNightRun();
  if (!run || !isActive(run)) return NOTHING_RUNNING_MESSAGE;
  await ctx.github.cancelRun(run.id);
  return "☀️ Waking the crew. Logs and report still get saved.";
}
