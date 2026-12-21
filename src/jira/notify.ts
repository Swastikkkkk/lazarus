/**
 * Posts one short line about every Jira ticket move to Slack and Discord.
 *
 * createJiraNotifier reads JIRA_CHAT_UPDATES, DISCORD_WEBHOOK_URL and
 * SLACK_WEBHOOK_URL from the environment: it returns null unless chat updates
 * are switched on with JIRA_CHAT_UPDATES="1" and at least one webhook URL is
 * set, so callers can skip posting entirely. notify posts one line to each
 * configured webhook — Discord wants { content }, Slack wants { text } — with
 * a 10-second timeout per request. It never throws: a failing or timing-out
 * webhook simply makes notify answer false. Webhook URLs are secrets: they
 * never appear in a returned value, a thrown error or a log line; fetch is
 * injected (defaulting to the global fetch) so tests can run without any
 * network.
 */

/** Options for {@link createJiraNotifier}. */
export interface JiraNotifierOptions {
  /** Environment to read the chat settings from. */
  env?: NodeJS.ProcessEnv;
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** The chat notifier the night crew talks through. */
export interface JiraNotifier {
  /**
   * Posts one line to every configured webhook. True when every webhook
   * answered with a success status; false when any failed or timed out.
   * Never throws.
   */
  notify(line: string): Promise<boolean>;
}

/** Per-request timeout: a webhook that does not answer in time is aborted. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The longest line a chat post may carry, in code points. */
const MAX_LINE_LENGTH = 200;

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
  /** The crew role behind the line; only used for "moved" lines. */
  agent: JiraLineAgent;
}

/** The display name each crew role is posted under. */
const AGENT_DISPLAY_NAMES: Record<JiraLineAgent, string> = {
  omega: "Omega",
  tirion: "Tirion",
  sonarqube: "SonarQube",
  human: "a person",
};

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

  /**
   * Posts one body to one webhook; any failure, timeout included, is false.
   * The URL, the error text and the body stay private to this call, so no
   * secret of the webhook can leak through a returned value or a log line.
   */
  async function post(url: string, body: unknown): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async notify(line: string): Promise<boolean> {
      const posts: Promise<boolean>[] = [];
      if (discordUrl) posts.push(post(discordUrl, { content: line }));
      if (slackUrl) posts.push(post(slackUrl, { text: line }));
      const results = await Promise.all(posts);
      return results.every((ok) => ok);
    },
  };
}

/** Collapses every whitespace run to a single space, so a line stays one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Cuts to the chat limit by code points, so no emoji is cut in half. */
function cutToLimit(line: string): string {
  const chars = Array.from(line);
  return chars.length <= MAX_LINE_LENGTH
    ? line
    : chars.slice(0, MAX_LINE_LENGTH).join("");
}

/**
 * Formats the one short line posted for a ticket event.
 *
 * A moved ticket: "🎫 LAZ-7 Fix the login → In Progress · Tirion". A new
 * ticket: "🆕 LAZ-7 Fix the login · planned by Omega" — its wording is fixed
 * and ignores status and agent. The line is always one line and never longer
 * than 200 characters; a moved line without a status leaves out the arrow.
 */
export function formatLine(
  kind: "created" | "moved",
  input: JiraLineInput,
): string {
  const key = oneLine(input.key);
  const summary = oneLine(input.summary);
  if (kind === "created") {
    return cutToLimit(`🆕 ${key} ${summary} · planned by Omega`);
  }
  const status = oneLine(input.status ?? "");
  const statusPart = status === "" ? "" : ` → ${status}`;
  const agent = AGENT_DISPLAY_NAMES[input.agent] ?? input.agent;
  return cutToLimit(`🎫 ${key} ${summary}${statusPart} · ${agent}`);
}
