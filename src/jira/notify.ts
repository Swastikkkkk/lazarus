/**
 * Posts one short line about every Jira ticket move to Slack and Discord.
 *
 * createJiraNotifier reads JIRA_CHAT_UPDATES, DISCORD_WEBHOOK_URL and
 * SLACK_WEBHOOK_URL from the environment: it returns null unless chat updates
 * are switched on with JIRA_CHAT_UPDATES="1" and at least one webhook URL is
 * set, so callers can skip posting entirely. notify posts one line to each
 * configured webhook — Discord gets { content, flags }, Slack gets { text,
 * unfurl_links, unfurl_media } — on one promise chain per webhook: a webhook's
 * posts run one at a time, in the
 * order notify was called, while Slack and Discord never wait for each other.
 *
 * A post answered with 429 or a 5xx, or that fails or times out, is tried
 * again, at most three tries in total. A 429 waits its Retry-After in seconds,
 * capped at 10 seconds — Discord also sends retry_after in the JSON body —
 * while other retries wait 1 then 2 seconds; any other 4xx is not tried again.
 * notify never throws: a webhook that never succeeds only makes notify answer
 * false, and lastFailures hands out the short failure texts, one per webhook,
 * never a URL, a body or a token. Webhook URLs are secrets; fetch is injected
 * (defaulting to the global fetch) and the sleep between tries is injectable
 * too, so tests run without any network and without waiting.
 */

import { link, toDiscord, toSlack } from "../handover/links.js";

/** Options for {@link createJiraNotifier}. */
export interface JiraNotifierOptions {
  /** Environment to read the chat settings from. */
  env?: NodeJS.ProcessEnv;
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Waits ms milliseconds between retry tries; defaults to a timer wait. It must settle. */
  sleep?: (ms: number) => Promise<void>;
}

/** The chat notifier the night crew talks through. */
export interface JiraNotifier {
  /**
   * Posts one line to every configured webhook, one at a time per webhook and
   * in the order notify was called. True when every webhook answered with a
   * success status; false when any failed or timed out. Never throws.
   */
  notify(line: string): Promise<boolean>;
  /**
   * Hands out and clears the short failure texts of the posts that never
   * succeeded, one per webhook. Never carries a URL, a body or a token.
   */
  lastFailures(): string[];
}

/** Per-request timeout: a webhook that does not answer in time is aborted. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The longest a ticket title may grow in a chat line, "..." included. */
const TITLE_MAX_LENGTH = 60;

/** How many times one post is tried in total before it gives up. */
const MAX_POST_TRIES = 3;

/** The longest a Retry-After wait may grow, in seconds. */
const RETRY_AFTER_CAP_SECONDS = 10;

/** The waits between retry tries that carry no Retry-After, in milliseconds. */
const RETRY_BACKOFF_MS = [1_000, 2_000];

/** Waits ms milliseconds; the default sleep between retry tries. */
function timerSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** What one post try answered: a success, a status with its 429 wait, or a failure. */
type PostOutcome =
  | { kind: "ok" }
  | { kind: "status"; status: number; retryAfter: number | null }
  | { kind: "failed" };

/**
 * Reads one seconds value out of a Retry-After header or a body field: a
 * non-negative number capped at RETRY_AFTER_CAP_SECONDS, or null when the
 * value is missing, not a number or negative.
 */
function secondsValue(raw: unknown): number | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const value = Number(String(raw).trim());
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.min(value, RETRY_AFTER_CAP_SECONDS);
}

/** Reads retry_after out of a Discord 429 body; null when the body does not parse. */
function bodyRetryAfter(text: string): number | null {
  let value: unknown;
  try {
    value = (JSON.parse(text) as { retry_after?: unknown }).retry_after;
  } catch {
    return null;
  }
  return secondsValue(value);
}

/**
 * Reads the wait a 429 asks for, in seconds: the Retry-After header first,
 * then Discord's retry_after in the JSON body. null when neither carries a
 * usable value, so the retry falls back to the default backoff.
 */
async function retryAfterSeconds(response: Response): Promise<number | null> {
  const fromHeader = secondsValue(response.headers.get("retry-after"));
  if (fromHeader !== null) return fromHeader;
  return bodyRetryAfter(await response.text());
}

/** The short failure text of one webhook's post: no URL, no body, no token. */
function failureText(name: string, outcome: PostOutcome, tries: number): string {
  const statusPart = outcome.kind === "status" ? ` with status ${outcome.status}` : "";
  return `${name} post failed${statusPart} after ${tries} ${tries === 1 ? "try" : "tries"}`;
}

/** The crew roles that can act on a ticket; "human" is a person on the crew. */
export type JiraLineAgent = "omega" | "tirion" | "sonarqube" | "human";

/** What {@link formatLine} needs to build one chat line. */
export interface JiraLineInput {
  /** The issue key, e.g. "LAZ-7". */
  key: string;
  /** The summary of the issue. */
  summary: string;
  /** The status the ticket moved to; only used for "moved" lines. */
  status?: string;
  /** The crew role behind the event; the chat line no longer names it. */
  agent: JiraLineAgent;
  /** The GitHub issue of the ticket; the title links to it when set. */
  url?: string;
  /** The Jira ticket's browse url; the title and the key link to it. */
  ticketUrl?: string;
  /** The merged commit's url; the "merged" words of a Done line link to it. */
  commitUrl?: string;
  /** True when the ticket reached Done without a merge; the Done line then says "already fixed" in place of "merged". */
  alreadyDone?: boolean;
}

/**
 * Builds the Jira chat notifier, or null when chat updates are switched off
 * or no webhook URL is set at all.
 */
export function createJiraNotifier(
  options: JiraNotifierOptions = {},
): JiraNotifier | null {
  const env = options.env ?? process.env;
  if (env.JIRA_CHAT_UPDATES?.trim() !== "1") return null;
  const discordUrl = env.DISCORD_WEBHOOK_URL?.trim() ?? "";
  const slackUrl = env.SLACK_WEBHOOK_URL?.trim() ?? "";
  if (!discordUrl && !slackUrl) return null;
  const fetchImpl = options.fetch ?? fetch;
  const sleepImpl = options.sleep ?? timerSleep;

  /** The short failure texts since the last lastFailures call; it clears them. */
  const failures: string[] = [];
  /** One chain per webhook: a webhook's posts run one at a time, in order. */
  let discordChain: Promise<boolean> = Promise.resolve(true);
  let slackChain: Promise<boolean> = Promise.resolve(true);

  /**
   * Posts one body to one webhook once; any failure, timeout included, is a
   * failed try. The URL, the error text and the body stay private to this
   * call, so no secret of the webhook can leak through a returned value.
   */
  async function postOnce(url: string, body: unknown): Promise<PostOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const retryAfter = response.status === 429 ? await retryAfterSeconds(response) : null;
      return response.ok
        ? { kind: "ok" }
        : { kind: "status", status: response.status, retryAfter };
    } catch {
      return { kind: "failed" };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Posts one line with retries: at most MAX_POST_TRIES tries. A 429 waits
   * its own capped wait, every other retryable try waits the default backoff;
   * a webhook that never succeeds records one short failure text and answers
   * false. This function never throws, so the chains above never break.
   */
  async function postWithRetries(name: string, url: string, body: unknown): Promise<boolean> {
    let outcome: PostOutcome = { kind: "failed" };
    let tries = 0;
    for (let attempt = 0; attempt < MAX_POST_TRIES; attempt++) {
      tries = attempt + 1;
      outcome = await postOnce(url, body);
      if (outcome.kind === "ok") return true;
      if (outcome.kind === "status" && outcome.status !== 429 && outcome.status < 500) break;
      if (attempt === MAX_POST_TRIES - 1) break;
      const wait =
        outcome.kind === "status" && outcome.status === 429 && outcome.retryAfter !== null
          ? outcome.retryAfter * 1000
          : RETRY_BACKOFF_MS[attempt];
      await sleepImpl(wait);
    }
    failures.push(failureText(name, outcome, tries));
    return false;
  }

  return {
    async notify(line: string): Promise<boolean> {
      const results: Promise<boolean>[] = [];
      if (discordUrl) {
        const run = discordChain.then(() =>
          postWithRetries("Discord", discordUrl, { content: toDiscord(line), flags: 4 }),
        );
        discordChain = run;
        results.push(run);
      }
      if (slackUrl) {
        const run = slackChain.then(() =>
          postWithRetries("Slack", slackUrl, {
            text: toSlack(line),
            unfurl_links: false,
            unfurl_media: false,
          }),
        );
        slackChain = run;
        results.push(run);
      }
      const answers = await Promise.all(results);
      return answers.every((ok) => ok);
    },
    lastFailures(): string[] {
      return failures.splice(0, failures.length);
    },
  };
}

/** Collapses every whitespace run to a single space, so a line stays one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A trailing job id in a ticket summary, like the " (J06)" of "Fix x (J06)"; the summary is already trimmed. */
const TRAILING_JOB_ID = / \(J\d+\)$/;

/** Cuts the title to TITLE_MAX_LENGTH characters, marked with "..." when cut. */
function cutTitle(title: string): string {
  return title.length <= TITLE_MAX_LENGTH
    ? title
    : `${title.slice(0, TITLE_MAX_LENGTH - 3)}...`;
}

/** The emoji and the words one status posts with, keyed by the lowercased status. */
const STATUS_LINES: Record<string, { emoji: string; words: (input: JiraLineInput) => string }> = {
  "in progress": { emoji: "🔧", words: () => "Tirion is on it" },
  gate: { emoji: "🔍", words: () => "SonarQube is checking" },
  done: { emoji: "✅", words: (input) => link(input.alreadyDone === true ? "already fixed" : "merged", input.commitUrl) },
  "needs a person": { emoji: "🙋", words: () => "needs you" },
  "no safe fix": { emoji: "🛑", words: () => "no safe fix, left alone" },
};

/**
 * Formats the one short line posted for a ticket event:
 * "${emoji} ${title} · ${words} · ${key}".
 *
 * A created ticket always posts 🆕 "Omega planned it", whatever its status and
 * agent. A moved ticket takes emoji and words from the status table, compared
 * without case; an unknown status posts 🎫 with the status text itself, and an
 * empty status leaves the words and one " · " out. A Done line says "merged",
 * or "already fixed" when the input is alreadyDone. The title is the summary on
 * one line, without its trailing job id, cut to 60 characters with "..." when
 * longer; it links to the GitHub issue or, without one, to the Jira ticket,
 * and the key links to the Jira ticket.
 */
export function formatLine(
  kind: "created" | "moved",
  input: JiraLineInput,
): string {
  const title = cutTitle(oneLine(input.summary).replace(TRAILING_JOB_ID, ""));
  const titlePart = link(title, input.url || input.ticketUrl);
  const key = link(input.key, input.ticketUrl);
  if (kind === "created") {
    return `🆕 ${titlePart} · Omega planned it · ${key}`;
  }
  const status = oneLine(input.status ?? "");
  const style = STATUS_LINES[status.toLowerCase()];
  const words = style === undefined ? status : style.words(input);
  const wordsPart = words === "" ? "" : ` · ${words}`;
  return `${style?.emoji ?? "🎫"} ${titlePart}${wordsPart} · ${key}`;
}