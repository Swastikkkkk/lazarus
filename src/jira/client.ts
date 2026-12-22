/**
 * A small Jira Cloud client for the night crew.
 *
 * It speaks to exactly one Jira Cloud site: the base URL, the account email
 * and the API token come from the JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN
 * env vars, and the project key from JIRA_PROJECT_KEY (default "LAZ"). When
 * any of the first three is missing or empty the factory returns null, so
 * callers can skip Jira entirely.
 *
 * Credentials are only ever sent as a Basic auth header; they never appear in
 * a returned value, a thrown error or a log line. fetch is injected
 * (defaulting to the global fetch) so tests can run without any network.
 */

import { trimTrailing } from "../text.js";

/** One Jira issue as the night crew sees it. */
export interface JiraIssueSummary {
  /** The issue key, e.g. "LAZ-7". */
  key: string;
  /** The name of the issue's current status. */
  status: string;
  /** The labels on the issue. */
  labels: string[];
}

/** Input for {@link JiraClient.createIssue}. */
export interface JiraIssueInput {
  summary: string;
  description: string;
  labels: string[];
}

/** The Jira operations the night crew needs. */
export interface JiraClient {
  /** The single issue carrying the given label, or null when there is none. */
  findIssueByLabel(label: string): Promise<JiraIssueSummary | null>;
  /** Files a new Task issue and returns its key. */
  createIssue(input: JiraIssueInput): Promise<string>;
  /** Moves the issue to the named status; false when the transition does not exist. */
  transitionTo(key: string, statusName: string): Promise<boolean>;
  /** Replaces the issue's labels. */
  setLabels(key: string, labels: string[]): Promise<void>;
  /** Assigns the issue to the given Atlassian account id. */
  assign(key: string, accountId: string): Promise<void>;
  /** Adds a plain-text comment to the issue. */
  addComment(key: string, text: string): Promise<void>;
  /** Links the issue to an external page, like its GitHub issue. */
  remoteLink(key: string, url: string, title: string): Promise<void>;
}

/** Options for {@link createJiraClient}. */
export interface JiraClientOptions {
  /** Environment to read the Jira settings from. */
  env?: NodeJS.ProcessEnv;
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Per-request timeout: a Jira call that does not answer in time is aborted. */
const REQUEST_TIMEOUT_MS = 10_000;
const SUMMARY_MAX_LENGTH = 250;
const COMMENT_MAX_LENGTH = 1000;
const DEFAULT_PROJECT_KEY = "LAZ";

/** The shape of a POST /rest/api/3/search/jql answer. */
interface SearchResponse {
  issues?: Array<{
    key?: string;
    fields?: { status?: { name?: string }; labels?: unknown };
  }>;
}

/** The shape of a GET /rest/api/3/issue/{key}/transitions answer. */
interface TransitionsResponse {
  transitions?: Array<{ id?: string; to?: { name?: string } }>;
}

/** The shape of a POST /rest/api/3/issue answer. */
interface CreateIssueResponse {
  key?: string;
}

/** One Atlassian Document Format node (only the kinds we write). */
interface AdfNode {
  type: string;
  content?: AdfNode[];
  text?: string;
}

/** An Atlassian Document Format document of plain paragraphs. */
interface AdfDocument {
  type: "doc";
  version: 1;
  content: AdfNode[];
}

/** Builds an ADF doc with one plain paragraph per line of the given text. */
function adfDocument(text: string): AdfDocument {
  return {
    type: "doc",
    version: 1,
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    })),
  };
}

/**
 * Builds the Jira client the night crew talks through, or null when the
 * environment does not carry the settings to reach Jira at all.
 */
export function createJiraClient(
  options: JiraClientOptions = {},
): JiraClient | null {
  const env = options.env ?? process.env;
  const baseUrl = trimTrailing(env.JIRA_BASE_URL?.trim() ?? "", "/");
  const email = env.JIRA_EMAIL?.trim() ?? "";
  const token = env.JIRA_API_TOKEN?.trim() ?? "";
  if (!baseUrl || !email || !token) return null;
  const projectKey = env.JIRA_PROJECT_KEY?.trim() || DEFAULT_PROJECT_KEY;
  const fetchImpl = options.fetch ?? fetch;
  // The Basic header is built once and kept private to this closure: it is
  // never returned, logged, or put into an error message.
  const authHeader = `Basic ${Buffer.from(`${email}:${token}`, "utf8").toString("base64")}`;

  /** Performs one request; every non-2xx answer becomes a status+method+path error. */
  async function request(
    path: string,
    method: "GET" | "POST" | "PUT",
    body?: unknown,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: buildHeaders(body),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        // Method, path and status only: the response body can carry anything,
        // and the credentials must never surface in an error message.
        throw new Error(
          `Jira API ${method} ${path} failed with status ${response.status}`,
        );
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildHeaders(body: unknown): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return headers;
  }

  return {
    async findIssueByLabel(label: string): Promise<JiraIssueSummary | null> {
      const response = await request("/rest/api/3/search/jql", "POST", {
        jql: `project = "${projectKey}" AND labels = "${label}"`,
        fields: ["status", "labels"],
        maxResults: 1,
      });
      const data = (await response.json()) as SearchResponse;
      const first = Array.isArray(data.issues) ? data.issues[0] : undefined;
      if (!first || typeof first.key !== "string") return null;
      const fields = first.fields ?? {};
      const status = fields.status?.name;
      const labels = fields.labels;
      return {
        key: first.key,
        status: typeof status === "string" ? status : "",
        labels: Array.isArray(labels)
          ? labels.filter((entry): entry is string => typeof entry === "string")
          : [],
      };
    },

    async createIssue(input: JiraIssueInput): Promise<string> {
      const response = await request("/rest/api/3/issue", "POST", {
        fields: {
          project: { key: projectKey },
          summary: input.summary.slice(0, SUMMARY_MAX_LENGTH),
          description: adfDocument(input.description),
          labels: input.labels,
          issuetype: { name: "Task" },
        },
      });
      const data = (await response.json()) as CreateIssueResponse;
      return typeof data.key === "string" ? data.key : "";
    },

    async transitionTo(key: string, statusName: string): Promise<boolean> {
      const path = `/rest/api/3/issue/${key}/transitions`;
      const response = await request(path, "GET");
      const data = (await response.json()) as TransitionsResponse;
      const transitions = Array.isArray(data.transitions) ? data.transitions : [];
      const wanted = statusName.toLowerCase();
      const match = transitions.find(
        (entry) => entry.to?.name?.toLowerCase() === wanted,
      );
      if (!match || typeof match.id !== "string") return false;
      await request(path, "POST", { transition: { id: match.id } });
      return true;
    },

    async setLabels(key: string, labels: string[]): Promise<void> {
      await request(`/rest/api/3/issue/${key}`, "PUT", {
        fields: { labels },
      });
    },

    async assign(key: string, accountId: string): Promise<void> {
      await request(`/rest/api/3/issue/${key}/assignee`, "PUT", { accountId });
    },

    async addComment(key: string, text: string): Promise<void> {
      await request(`/rest/api/3/issue/${key}/comment`, "POST", {
        body: adfDocument(text.slice(0, COMMENT_MAX_LENGTH)),
      });
    },

    async remoteLink(key: string, url: string, title: string): Promise<void> {
      await request(`/rest/api/3/issue/${key}/remotelink`, "POST", {
        object: { url, title },
      });
    },
  };
}