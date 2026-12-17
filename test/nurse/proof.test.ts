import { describe, expect, it } from "vitest";
import { commitUrl, githubRepoHtmlUrl, sonarDashboardUrl, workflowRunUrl } from "../../src/nurse/proof.js";

describe("proof links", () => {
  it("builds the commit URL on GitHub from TARGET_REPO_URL (https form)", () => {
    expect(commitUrl("https://github.com/Swastikkkkk/request.git", "5f1a2b3c4d5e6f7a8b9c")).toBe(
      "https://github.com/Swastikkkkk/request/commit/5f1a2b3c4d5e6f7a8b9c",
    );
  });

  it("builds the commit URL from an ssh remote and trims the sha only of whitespace", () => {
    expect(commitUrl("git@github.com:Swastikkkkk/request.git", "  abc123  ")).toBe(
      "https://github.com/Swastikkkkk/request/commit/abc123",
    );
    expect(commitUrl("ssh://git@github.com/Swastikkkkk/request.git", "abc123")).toBe(
      "https://github.com/Swastikkkkk/request/commit/abc123",
    );
  });

  it("refuses to invent a commit link without a repo or a sha", () => {
    expect(commitUrl("", "abc")).toBeNull();
    expect(commitUrl("https://github.com/Swastikkkkk/request", "")).toBeNull();
  });

  it("builds the SonarQube analysis URL from SONAR_PROJECT_KEY_PATIENT", () => {
    expect(sonarDashboardUrl("Swastikkkkk_request")).toBe(
      "https://sonarcloud.io/dashboard?id=Swastikkkkk_request",
    );
  });

  it("adds and encodes the branch for a per-job gate link", () => {
    expect(sonarDashboardUrl("Swastikkkkk_request", "lazarus/job-J01")).toBe(
      "https://sonarcloud.io/dashboard?id=Swastikkkkk_request&branch=lazarus%2Fjob-J01",
    );
  });

  it("returns no Sonar link without a project key", () => {
    expect(sonarDashboardUrl("")).toBeNull();
    expect(sonarDashboardUrl("   ")).toBeNull();
  });

  it("honors a SonarQube base URL override", () => {
    expect(sonarDashboardUrl("key", undefined, "https://sonar.example.test/")).toBe(
      "https://sonar.example.test/dashboard?id=key",
    );
  });

  it("links a Tirion session to the workflow run from the GitHub Actions environment", () => {
    expect(
      workflowRunUrl({
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "Swastikkkkk/lazarus",
        GITHUB_RUN_ID: "49904019088",
      }),
    ).toBe("https://github.com/Swastikkkkk/lazarus/actions/runs/49904019088");
  });

  it("links a Tirion session through TARGET_REPO_URL when only the run id is known", () => {
    expect(workflowRunUrl({ TARGET_REPO_URL: "https://github.com/Swastikkkkk/request.git", GITHUB_RUN_ID: "123" })).toBe(
      "https://github.com/Swastikkkkk/request/actions/runs/123",
    );
  });

  it("prefers an explicit workflow run URL override", () => {
    expect(workflowRunUrl({ LAZARUS_WORKFLOW_RUN_URL: "https://ci.example.test/run/9", GITHUB_RUN_ID: "123" })).toBe(
      "https://ci.example.test/run/9",
    );
  });

  it("returns no workflow link without a run id rather than guessing one", () => {
    expect(workflowRunUrl({ TARGET_REPO_URL: "https://github.com/Swastikkkkk/request.git" })).toBeNull();
    expect(workflowRunUrl({ GITHUB_RUN_ID: "not-a-number" })).toBeNull();
    expect(workflowRunUrl({ GITHUB_RUN_ID: "123" })).toBeNull();
  });
});
