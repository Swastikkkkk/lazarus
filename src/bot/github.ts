/**
 * A tiny GitHub REST client for the chat bot.
 *
 * It speaks to exactly one repository: the repo name (owner/name) comes from
 * the LAZARUS_REPO env var and defaults to "Swastikkkkk/lazarus". The token
 * comes from LAZARUS_GITHUB_TOKEN and is only ever sent as a Bearer header;
 * it is never logged, returned in any message, or included in an error.
 *
 * fetch is injected (defaulting to the global fetch) so tests can run without
 * any network.
 */

/** One GitHub Actions run of night.yml, as the bot sees it. */
export interface NightRun {
  /** The run id, the number the bot calls a "night". */
  id: number;
  /** GitHub's run status: queued, in_progress, waiting, requested or completed. */
  status: string;
  /** The conclusion of a finished run: success, failure, cancelled, ... */
  conclusion: string | null;
  /** ISO timestamp of when the run started. */
  startedAt: string;
  /** The human-facing URL of the run on GitHub. */
  htmlUrl: string;
}

/** The GitHub operations the chat bot needs. */
export interface GithubClient {
  /** The latest night.yml run, or null when night.yml never ran. */
  latestNightRun(): Promise<NightRun | null>;
  /** Queue a new night on the main branch with the given inputs. */
  dispatchNight(inputs: Record<string, string>): Promise<void>;
  /** Ask GitHub to cancel a running or queued run. */
  cancelRun(runId: number): Promise<void>;
  /** The text of the newest morning-*.txt report, or null when there is none. */
  latestReportText(): Promise<string | null>;
}

/** Options for {@link createGithubClient}. */
export interface GithubClientOptions {
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Environment to read LAZARUS_REPO and LAZARUS_GITHUB_TOKEN from. */
  env?: NodeJS.ProcessEnv;
}

const API_BASE = "https://api.github.com";
const DEFAULT_REPO = "Swastikkkkk/lazarus";
const WORKFLOW_PATH = "actions/workflows/night.yml";

/** One entry of a GET /contents response (a file or a folder). */
interface ContentEntry {
  name?: string;
  type?: string;
  content?: string;
  encoding?: string;
}

/** One entry of the workflow runs list response. */
interface RunEntry {
  id?: number;
  status?: string;
  conclusion?: string | null;
  run_started_at?: string | null;
  created_at?: string;
  html_url?: string;
}

/** Builds the GitHub client the chat bot talks through. */
export function createGithubClient(options: GithubClientOptions = {}): GithubClient {
  const fetchImpl = options.fetch ?? fetch;
  const env = options.env ?? process.env;
  const repo = env.LAZARUS_REPO?.trim() || DEFAULT_REPO;
  const token = env.LAZARUS_GITHUB_TOKEN?.trim() ?? "";

  /** Performs one request; every non-2xx answer becomes a status+path error. */
  async function request(path: string, method: "GET" | "POST", body?: string): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const response = await fetchImpl(`${API_BASE}${path}`, { method, headers, body });
    if (!response.ok) {
      // Status and path only: the response body can carry anything, and the
      // token must never surface in an error message.
      throw new Error(`GitHub API returned ${response.status} for ${path}`);
    }
    return response;
  }

  async function getJson<T>(path: string): Promise<T> {
    const response = await request(path, "GET");
    return (await response.json()) as T;
  }

  return {
    async latestNightRun(): Promise<NightRun | null> {
      const data = await getJson<{ workflow_runs?: RunEntry[] }>(
        `/repos/${repo}/${WORKFLOW_PATH}/runs?per_page=1`,
      );
      const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
      const first = runs[0];
      if (!first || typeof first.id !== "number") return null;
      return {
        id: first.id,
        status: first.status ?? "",
        conclusion: first.conclusion ?? null,
        startedAt: first.run_started_at ?? first.created_at ?? "",
        htmlUrl: first.html_url ?? "",
      };
    },

    async dispatchNight(inputs: Record<string, string>): Promise<void> {
      await request(
        `/repos/${repo}/${WORKFLOW_PATH}/dispatches`,
        "POST",
        JSON.stringify({ ref: "main", inputs }),
      );
    },

    async cancelRun(runId: number): Promise<void> {
      await request(`/repos/${repo}/actions/runs/${runId}/cancel`, "POST");
    },

    async latestReportText(): Promise<string | null> {
      const entries = await getJson<ContentEntry[]>(`/repos/${repo}/contents/reports`);
      const folderNames = entries
        .flatMap((entry) =>
          entry.type === "dir" && entry.name && /^\d+$/.test(entry.name) ? [entry.name] : [],
        );
      if (folderNames.length === 0) return null;
      const folder = folderNames.reduce((best, name) => (Number(name) > Number(best) ? name : best), folderNames[0]);

      const files = await getJson<ContentEntry[]>(`/repos/${repo}/contents/reports/${folder}`);
      const reportNames = files
        .flatMap((entry) =>
          entry.type === "file" && entry.name && /^morning-.*\.txt$/.test(entry.name) ? [entry.name] : [],
        )
        .sort((a, b) => b.localeCompare(a));
      if (reportNames.length === 0) return null;

      const file = await getJson<ContentEntry>(
        `/repos/${repo}/contents/reports/${folder}/${reportNames[0]}`,
      );
      if (typeof file.content !== "string") return null;
      if (file.encoding === "base64") {
        return Buffer.from(file.content, "base64").toString("utf8");
      }
      return file.content;
    },
  };
}
