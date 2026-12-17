/**
 * Proof links: every number in the chart links to the artifact that proves it.
 *
 * - a merged job's commit number links to the commit on GitHub,
 * - a gate result links to the SonarQube analysis of the patient project,
 * - a Tirion session links to the workflow run that hosted it,
 * - a count taken from the log links to the log file itself.
 *
 * The URLs are always built from the environment (TARGET_REPO_URL and
 * SONAR_PROJECT_KEY_PATIENT), never from a hardcoded repo or project name.
 */

/**
 * The GitHub HTML URL for a git remote URL: https, ssh (git@host:path) and
 * ssh:// forms all become https://host/owner/repo without the .git suffix.
 */
export function githubRepoHtmlUrl(gitUrl: string): string {
  const trimmed = gitUrl.trim();
  const https = /^(https?):\/\/([^/]+)\/(.+)$/.exec(trimmed);
  if (https !== null) {
    return `${https[1]}://${https[2]}/${stripGitSuffix(trimTrailingSlashes(https[3]))}`;
  }
  const scpLike = /^git@([^:/]+):(.+)$/.exec(trimmed);
  if (scpLike !== null) {
    return `https://${scpLike[1]}/${stripGitSuffix(trimTrailingSlashes(scpLike[2]))}`;
  }
  const sshUrl = /^ssh:\/\/(?:git@)?([^/]+)\/(.+)$/.exec(trimmed);
  if (sshUrl !== null) {
    return `https://${sshUrl[1]}/${stripGitSuffix(trimTrailingSlashes(sshUrl[2]))}`;
  }
  return stripGitSuffix(trimTrailingSlashes(trimmed));
}

function stripGitSuffix(path: string): string {
  return path.replace(/\.git$/i, "");
}

/** Trims trailing "/" characters in linear time, without a regex. */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(0, end);
}

/** Trims leading and trailing "/" characters in linear time, without a regex. */
function trimEdgeSlashes(value: string): string {
  let start = 0;
  while (start < value.length && value[start] === "/") {
    start += 1;
  }
  return trimTrailingSlashes(value.slice(start));
}

/** The commit URL on GitHub for a merged job's sha. */
export function commitUrl(gitUrl: string, sha: string): string | null {
  if (gitUrl.trim() === "" || sha.trim() === "") {
    return null;
  }
  return `${githubRepoHtmlUrl(gitUrl)}/commit/${sha.trim()}`;
}

/**
 * The SonarQube Cloud analysis URL for the patient project, built from
 * SONAR_PROJECT_KEY_PATIENT. A recorded analysisUrl from the gate event wins
 * when the caller has one; the built dashboard link is the fallback.
 */
export function sonarDashboardUrl(
  projectKey: string,
  branch?: string,
  baseUrl = "https://sonarcloud.io",
): string | null {
  const key = projectKey.trim();
  if (key === "") {
    return null;
  }
  const base = trimTrailingSlashes(baseUrl);
  const params = new URLSearchParams({ id: key });
  if (branch !== undefined && branch.trim() !== "") {
    params.set("branch", branch.trim());
  }
  return `${base}/dashboard?${params.toString()}`;
}

/**
 * The workflow run URL that proves a Tirion session happened, when the
 * environment knows of one: LAZARUS_WORKFLOW_RUN_URL wins, otherwise the
 * GitHub Actions environment (GITHUB_SERVER_URL / GITHUB_REPOSITORY /
 * GITHUB_RUN_ID), otherwise the patient repo from TARGET_REPO_URL plus the
 * run id. Null when there is no run id to link to — the chart then shows the
 * bare session id instead of a fake link.
 */
export function workflowRunUrl(env: NodeJS.ProcessEnv): string | null {
  const override = env.LAZARUS_WORKFLOW_RUN_URL?.trim();
  if (override !== undefined && override !== "") {
    return override;
  }
  const runId = env.GITHUB_RUN_ID?.trim();
  if (runId === undefined || runId === "" || !/^\d+$/.test(runId)) {
    return null;
  }
  const server = trimTrailingSlashes(env.GITHUB_SERVER_URL?.trim() ?? "");
  const repository = trimEdgeSlashes(env.GITHUB_REPOSITORY?.trim() ?? "");
  const base =
    server !== "" && repository !== ""
      ? `${server}/${repository}`
      : githubRepoHtmlUrl(env.TARGET_REPO_URL ?? "");
  if (base === "") {
    return null;
  }
  return `${base}/actions/runs/${runId}`;
}
