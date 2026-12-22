/**
 * A tiny GitHub issue tracker for the Jira sync.
 *
 * Every Jira ticket the night crew owns gets a GitHub issue that explains the
 * job, and this module is the only place that talks to GitHub's issues API.
 * It speaks to exactly one repository: the repo name (owner/name) comes from
 * the LAZARUS_ISSUES_REPO env var. The token comes from GITHUB_TOKEN and is
 * only ever sent as a Bearer header; it is never logged, returned in any
 * value, or included in an error message. When either setting is missing the
 * factory returns null, so callers can skip the linking entirely.
 *
 * fetch is injected (defaulting to the global fetch) so tests can run without
 * any network.
 *
 * Every label an issue call needs is made sure to exist in the repository
 * first: GitHub creates a label on first use, and two requests doing that at
 * once can fail. One promise per label name is remembered, so calls at the
 * same time share one request; a failed request is forgotten, so the next
 * call tries again.
 */

/** A GitHub issue the night crew linked to a Jira ticket. */
export interface TrackedIssue {
  /** The issue number within the repository. */
  number: number;
  /** The human-facing URL of the issue on GitHub. */
  url: string;
}

/** Input for {@link IssueTracker.openIssue}. */
export interface OpenIssueInput {
  title: string;
  body: string;
  labels: string[];
}

/** The GitHub issue operations the Jira sync needs. */
export interface IssueTracker {
  /** Files a new issue and returns its number and url. */
  openIssue(input: OpenIssueInput): Promise<TrackedIssue>;
  /** Adds a plain-text comment to the issue. */
  comment(number: number, text: string): Promise<void>;
  /** Comments on the issue, then closes it as completed. */
  close(number: number, text: string): Promise<void>;
  /** Adds one label to the issue. */
  label(number: number, name: string): Promise<void>;
  /** The night-job issue carrying the marker in its title or body, or null. */
  findIssueByMarker(marker: string): Promise<TrackedIssue | null>;
}

/** Options for {@link createIssueTracker}. */
export interface IssueTrackerOptions {
  /** Environment to read LAZARUS_ISSUES_REPO and GITHUB_TOKEN from. */
  env?: NodeJS.ProcessEnv;
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
}

const API_BASE = "https://api.github.com";

/**
 * The color GitHub gives a label the crew creates. GitHub's label API takes
 * the six hex digits without the leading "#"; with it the API answers 422.
 */
const LABEL_COLOR = "0e8a16";

/** The shape of one issue as the issues endpoints return it. */
interface IssueResponse {
  number?: number;
  html_url?: string;
  title?: unknown;
  body?: unknown;
}

/**
 * True when a 422 label answer says the label already exists: the JSON body
 * holds an errors entry with the code "already_exists". A body that does not
 * parse, or one without that entry, is not "already exists".
 */
async function labelAlreadyExists(response: Response): Promise<boolean> {
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return false;
  }
  const errors = (data as { errors?: unknown } | null | undefined)?.errors;
  if (!Array.isArray(errors)) return false;
  return errors.some(
    (entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as { code?: unknown }).code === "already_exists",
  );
}

/** Maps a GitHub issue answer onto the crew's view of it. */
function toTrackedIssue(data: IssueResponse): TrackedIssue {
  return {
    number: typeof data.number === "number" ? data.number : 0,
    url: typeof data.html_url === "string" ? data.html_url : "",
  };
}

/**
 * Builds the GitHub issue tracker the Jira sync talks through, or null when
 * the environment does not carry the settings to reach GitHub issues at all.
 */
export function createIssueTracker(
  options: IssueTrackerOptions = {},
): IssueTracker | null {
  const env = options.env ?? process.env;
  const repo = env.LAZARUS_ISSUES_REPO?.trim() ?? "";
  const token = env.GITHUB_TOKEN?.trim() ?? "";
  if (!repo || !token) return null;
  const fetchImpl = options.fetch ?? fetch;

  /**
   * Performs one request; every non-2xx answer becomes a status+method+path
   * error, unless the answer's status is in tolerate.
   */
  async function request(
    path: string,
    method: "GET" | "POST" | "PATCH",
    body?: unknown,
    tolerate: number[] = [],
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await fetchImpl(`${API_BASE}${path}`, {
      method,
      headers,
      body: payload,
    });
    if (!response.ok && !tolerate.includes(response.status)) {
      // Method, path and status only: the response body can carry anything,
      // and the token must never surface in an error message.
      throw new Error(
        `GitHub API ${method} ${path} failed with status ${response.status}`,
      );
    }
    return response;
  }

  /** One label-creation promise per label name, shared by concurrent callers. */
  const preparingLabels = new Map<string, Promise<void>>();

  /**
   * Makes sure the repository has a label before an issue call needs it:
   * GitHub creates a label on first use, and two requests doing that at once
   * can fail. One promise per name is remembered, so calls at the same time
   * share one request. A 422 means the label already exists only when its
   * answer says so; any other answer is a failure like a 500: the promise is
   * forgotten, so the next call tries again, and the caller goes on with its
   * own call either way.
   */
  function ensureLabel(name: string): Promise<void> {
    const preparing = preparingLabels.get(name);
    if (preparing !== undefined) return preparing;
    const started = request(`/repos/${repo}/labels`, "POST", { name, color: LABEL_COLOR }, [422])
      .then(async (response) => {
        if (response.status === 422 && !(await labelAlreadyExists(response))) {
          // A 422 that does not say "already exists" is a failure like any
          // other: the catch below forgets it. The body stays out of it.
          throw new Error(
            `GitHub API POST /repos/${repo}/labels failed with status 422`,
          );
        }
      })
      .catch(() => {
        // A failed request is forgotten: the next call tries again. The
        // failure only means the label could not be prepared, so the caller
        // goes on with its own issue call.
        preparingLabels.delete(name);
      });
    preparingLabels.set(name, started);
    return started;
  }

  /** Posts one plain-text comment; shared by comment() and close(). */
  async function postComment(number: number, text: string): Promise<void> {
    await request(`/repos/${repo}/issues/${number}/comments`, "POST", {
      body: text,
    });
  }

  return {
    async openIssue(input: OpenIssueInput): Promise<TrackedIssue> {
      await Promise.all(input.labels.map((name) => ensureLabel(name)));
      const response = await request(`/repos/${repo}/issues`, "POST", {
        title: input.title,
        body: input.body,
        labels: input.labels,
      });
      const data = (await response.json()) as IssueResponse;
      return toTrackedIssue(data);
    },

    async comment(number: number, text: string): Promise<void> {
      await postComment(number, text);
    },

    async close(number: number, text: string): Promise<void> {
      await postComment(number, text);
      await request(`/repos/${repo}/issues/${number}`, "PATCH", {
        state: "closed",
        state_reason: "completed",
      });
    },

    async label(number: number, name: string): Promise<void> {
      await ensureLabel(name);
      await request(`/repos/${repo}/issues/${number}/labels`, "POST", {
        labels: [name],
      });
    },

    async findIssueByMarker(marker: string): Promise<TrackedIssue | null> {
      const response = await request(
        `/repos/${repo}/issues?labels=night-job&state=all&per_page=100`,
        "GET",
      );
      const data = (await response.json()) as IssueResponse[];
      const issues = Array.isArray(data) ? data : [];
      for (const issue of issues) {
        const title = typeof issue.title === "string" ? issue.title : "";
        const body = typeof issue.body === "string" ? issue.body : "";
        if (title.includes(marker) || body.includes(marker)) {
          return toTrackedIssue(issue);
        }
      }
      return null;
    },
  };
}