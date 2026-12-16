/**
 * Environment-driven configuration for a Lazarus night.
 *
 * Nothing about the patient is ever hardcoded: the repo URL and the branch
 * the night crew works on must both come from the environment.
 */

export interface LazarusConfig {
  /** Git URL of the repo Lazarus should revive (never a hardcoded default). */
  targetRepoUrl: string;
  /** Branch on the target repo the night crew works against. */
  targetBranch: string;
}

/**
 * Read and validate the night's configuration from environment variables.
 *
 * TARGET_REPO_URL is required; a clear error says so when it is missing.
 * TARGET_BRANCH defaults to "main" when unset.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): LazarusConfig {
  const targetRepoUrl = readRequired(env, "TARGET_REPO_URL");
  const targetBranch = env.TARGET_BRANCH?.trim() || "main";
  return { targetRepoUrl, targetBranch };
}

function readRequired(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}: set it to the git URL of the repo to revive. ` +
        "Lazarus never hardcodes a repo URL.",
    );
  }
  return value;
}
