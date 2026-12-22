import { describe, expect, it } from "vitest";
import {
  guessConcern,
  ticketDescription,
  ticketSummary,
  ticketTitle,
} from "../../src/jira/titles.js";

/** The night id of night 6, the run these real titles come from. */
const NIGHT = "night-50683476196";

describe("ticketTitle", () => {
  it("names a tests job after the suite, not the count", () => {
    expect(ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "tests" })).toBe(
      "Get the test suite passing",
    );
  });

  it("names a per-file tests job after the file's base name and the count", () => {
    expect(
      ticketTitle({ id: "J03", title: "Fix the 10 failing tests in tests/test-https.js", concern: "tests" }),
    ).toBe("Fix 10 failing tests in test-https.js");
    expect(
      ticketTitle({ id: "J03", title: "Fix the 1 failing test in test/socket.test.js", concern: "tests" }),
    ).toBe("Fix 1 failing test in socket.test.js");
  });

  it("names a per-file tests job without a count by the file alone", () => {
    expect(
      ticketTitle({ id: "J03", title: "Fix the failing tests in tests/test-https.js", concern: "tests" }),
    ).toBe("Fix failing tests in test-https.js");
  });

  it("names the tests job for failures with no known file by its count", () => {
    expect(
      ticketTitle({ id: "J03", title: "Fix the 3 failing tests with no known file", concern: "tests" }),
    ).toBe("Fix 3 failing tests");
    expect(
      ticketTitle({ id: "J03", title: "Fix the 1 failing test with no known file", concern: "tests" }),
    ).toBe("Fix 1 failing test");
  });

  it("falls back for a tests job whose file name grows the name past 60 characters", () => {
    const long = `Fix the 12 failing tests in tests/${"n".repeat(60)}.js`;
    expect(ticketTitle({ id: "J03", title: long, concern: "tests" })).toBe("Fix failing tests");
  });

  it("names a build job after the build", () => {
    expect(ticketTitle({ id: "J01", title: "Make npm run build exit 0", concern: "build" })).toBe(
      "Make the build pass again",
    );
  });

  it("names a deps job after the package the title updates or upgrades", () => {
    expect(ticketTitle({ id: "J03", title: "Update tape to the latest version", concern: "deps" })).toBe(
      "Upgrade tape safely",
    );
    expect(ticketTitle({ id: "J03", title: "Upgrade tape to 2.0.0", concern: "deps" })).toBe(
      "Upgrade tape safely",
    );
  });

  it("falls back for a deps job whose title names no package", () => {
    expect(ticketTitle({ id: "J03", title: "Patch the dependency tree", concern: "deps" })).toBe(
      "Upgrade an outdated package",
    );
  });

  it("names a security job after the package the title pins or updates", () => {
    expect(
      ticketTitle({
        id: "J02",
        title:
          "Add an npm overrides entry in package.json that pins uuid to the lowest version that clears the advisories, then install",
        concern: "security",
      }),
    ).toBe("Close the uuid security advisory");
    expect(ticketTitle({ id: "J02", title: "Update uuid to the latest version", concern: "security" })).toBe(
      "Close the uuid security advisory",
    );
  });

  it("names a security job after the file when the title names one", () => {
    expect(
      ticketTitle({ id: "J05", title: "Fix 1 SonarQube vulnerability in lib/oauth.js", concern: "security" }),
    ).toBe("Close a security finding in lib/oauth.js");
  });

  it("falls back for a security job whose title names neither package nor file", () => {
    expect(
      ticketTitle({ id: "J05", title: "Clear the 3 SonarQube-reported vulnerabilities", concern: "security" }),
    ).toBe("Close a security finding");
  });

  it("names a bugs job after the file when the title names one", () => {
    expect(ticketTitle({ id: "J06", title: "Fix 1 SonarQube bug in lib/oauth.js", concern: "bugs" })).toBe(
      "Fix a bug flagged in lib/oauth.js",
    );
  });

  it("falls back for a bugs job whose title names no file", () => {
    expect(ticketTitle({ id: "J06", title: "Fix issue #3: the tunnel hangs", concern: "bugs" })).toBe(
      "Fix a flagged bug",
    );
  });

  it("names a smells job after the file when the title names one", () => {
    expect(
      ticketTitle({ id: "J16", title: "Fix 2 SonarQube code smells in request.js", concern: "smells" }),
    ).toBe("Tidy up code in request.js");
  });

  it("falls back for a smells job whose title names no file", () => {
    expect(ticketTitle({ id: "J16", title: "Clear the 12 SonarQube code smells", concern: "smells" })).toBe(
      "Tidy up flagged code",
    );
  });

  it("names a coverage job after the file the title adds tests for", () => {
    expect(
      ticketTitle({
        id: "J07",
        title: "Add tests for 12 untested lines in request.js (lines 74 to 308)",
        concern: "coverage",
      }),
    ).toBe("Add tests for request.js");
    expect(
      ticketTitle({
        id: "J07",
        title: "Add a test for 1 untested line in lib/auth.js (line 23)",
        concern: "coverage",
      }),
    ).toBe("Add tests for lib/auth.js");
  });

  it("falls back for a coverage job whose title names no file, or grows too long", () => {
    expect(ticketTitle({ id: "J07", title: "Add tests for untested code", concern: "coverage" })).toBe(
      "Add tests for untested lines",
    );
    const long = `Add tests for 12 untested lines in ${"deep/".repeat(15)}request.js (lines 1 to 12)`;
    expect(ticketTitle({ id: "J07", title: long, concern: "coverage" })).toBe("Add tests for untested lines");
  });

  it("uses a generic name for a concern it does not know", () => {
    expect(ticketTitle({ id: "J01", title: "Rename the helper", concern: "" })).toBe("Fix a flagged issue");
    expect(ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "nonsense" })).toBe(
      "Fix a flagged issue",
    );
  });

  it("guesses the concern of a job the plan never named", () => {
    expect(ticketTitle({ id: "J03", title: "Update tape to the latest version", concern: "" })).toBe(
      "Upgrade tape safely",
    );
    expect(
      ticketTitle({
        id: "J02",
        title: "Update braces to the latest version",
        concern: "",
        doneCondition: "npm audit reports no advisories for braces",
      }),
    ).toBe("Close the braces security advisory");
    expect(ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "" })).toBe(
      "Get the test suite passing",
    );
    expect(
      ticketTitle({
        id: "J07",
        title: "Add tests for 12 untested lines in request.js (lines 74 to 308)",
        concern: "",
      }),
    ).toBe("Add tests for request.js");
  });

  it("keeps the generic name for a job the plan never named whose words imply no concern", () => {
    expect(ticketTitle({ id: "J09", title: "Rename the helper", concern: "" })).toBe("Fix a flagged issue");
  });

  it("never lets a guess override a known concern", () => {
    expect(ticketTitle({ id: "J03", title: "Update tape to the latest version", concern: "smells" })).toBe(
      "Tidy up flagged code",
    );
    expect(ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "build" })).toBe(
      "Make the build pass again",
    );
  });

  it("never grows past 60 characters, even with a long package or file", () => {
    const long = "a/very/deep/path/that/keeps/going/and/going/lib/oauth.js";
    const names = [
      ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "tests" }),
      ticketTitle({ id: "J01", title: "Make npm run build exit 0", concern: "build" }),
      ticketTitle({ id: "J03", title: "Update tape to the latest version", concern: "deps" }),
      ticketTitle({
        id: "J02",
        title:
          "Add an npm overrides entry in package.json that pins uuid to the lowest version that clears the advisories, then install",
        concern: "security",
      }),
      ticketTitle({ id: "J05", title: `Fix 1 SonarQube vulnerability in ${long}`, concern: "security" }),
      ticketTitle({ id: "J06", title: "Fix 1 SonarQube bug in lib/oauth.js", concern: "bugs" }),
      ticketTitle({ id: "J16", title: `Fix 2 SonarQube code smells in ${long}`, concern: "smells" }),
      ticketTitle({ id: "J01", title: "Fix the 34 failing tests", concern: "nonsense" }),
    ];
    for (const name of names) {
      expect(name.length).toBeLessThanOrEqual(60);
    }
    // The long-file names fall back to the generic form instead of cutting mid-path.
    expect(ticketTitle({ id: "J05", title: `Fix 1 SonarQube vulnerability in ${long}`, concern: "security" })).toBe(
      "Close a security finding",
    );
    expect(ticketTitle({ id: "J16", title: `Fix 2 SonarQube code smells in ${long}`, concern: "smells" })).toBe(
      "Tidy up flagged code",
    );
  });
});

describe("ticketSummary", () => {
  it("carries the readable name with the job id in parentheses", () => {
    expect(ticketSummary({ id: "J01", title: "Fix the 34 failing tests", concern: "tests" })).toBe(
      "Get the test suite passing (J01)",
    );
    expect(ticketSummary({ id: "J02", title: "Patch deps", concern: "deps" })).toBe(
      "Upgrade an outdated package (J02)",
    );
  });

  it("carries a per-file tests name with the job id", () => {
    expect(
      ticketSummary({ id: "J02", title: "Fix the 3 failing tests in tests/test-https.js", concern: "tests" }),
    ).toBe("Fix 3 failing tests in test-https.js (J02)");
  });

  it("names a security job the plan never named after the package its title pins", () => {
    expect(
      ticketSummary({
        id: "J02",
        title:
          "Add an npm overrides entry in package.json that pins uuid to the lowest version that clears the advisories, then install",
        concern: "",
      }),
    ).toBe("Close the uuid security advisory (J02)");
  });

  it("names a job the plan never named by the concern its words imply", () => {
    expect(ticketSummary({ id: "J03", title: "Update tape to the latest version", concern: "" })).toBe(
      "Upgrade tape safely (J03)",
    );
    expect(ticketSummary({ id: "J09", title: "Rename the helper", concern: "" })).toBe(
      "Fix a flagged issue (J09)",
    );
  });
});

describe("guessConcern", () => {
  it("guesses deps from a title that opens with update or upgrade", () => {
    expect(guessConcern("Update tape to the latest version")).toBe("deps");
    expect(guessConcern("Upgrade tape to 2.0.0")).toBe("deps");
    expect(guessConcern("updated tape")).toBe("");
  });

  it("guesses deps from a done condition about npm outdated", () => {
    expect(guessConcern("Patch the dependency tree", "npm outdated exits 0")).toBe("deps");
  });

  it("guesses security from the plural advisories too", () => {
    expect(guessConcern("Clear the npm advisories")).toBe("security");
    expect(guessConcern("Pin the package", "the advisories are cleared")).toBe("security");
  });

  it("guesses security from either side mentioning audit, advisory, CVE or vulnerab", () => {
    expect(guessConcern("Clear the vulnerabilities", "")).toBe("security");
    expect(guessConcern("Bump the package", "npm audit reports no advisories for braces")).toBe("security");
    expect(guessConcern("Close CVE-2024-1234")).toBe("security");
    expect(guessConcern("Pin the package", "the advisory is cleared")).toBe("security");
  });

  it("guesses tests, build, bugs and smells from the words they carry", () => {
    expect(guessConcern("Fix the 34 failing tests")).toBe("tests");
    expect(guessConcern("Steady the night", "the test suite is green")).toBe("tests");
    expect(guessConcern("Make npm run build exit 0")).toBe("build");
    expect(guessConcern("Steady the night", "the project compiles cleanly")).toBe("build");
    expect(guessConcern("Fix issue #3: the tunnel hangs")).toBe("");
    expect(guessConcern("Fix 1 SonarQube bug in lib/oauth.js")).toBe("bugs");
    expect(guessConcern("Clear the 12 SonarQube code smells")).toBe("smells");
    expect(guessConcern("Tidy up the parser")).toBe("smells");
    expect(guessConcern("Refactor the planner")).toBe("smells");
    expect(guessConcern("Fix code in request.js")).toBe("smells");
  });

  it("guesses coverage from untested lines", () => {
    expect(guessConcern("Add tests for 12 untested lines in request.js (lines 74 to 308)")).toBe("coverage");
    expect(guessConcern("Add a test for 1 untested line in lib/auth.js (line 23)")).toBe("coverage");
    expect(
      guessConcern(
        "Add tests for request.js",
        "new tests run at least 1 of the 12 untested lines in request.js from 74 to 308",
      ),
    ).toBe("coverage");
  });

  it("guesses no concern for words that carry none", () => {
    expect(guessConcern("Rename the helper")).toBe("");
    expect(guessConcern("")).toBe("");
  });
});

describe("ticketDescription", () => {
  it("describes a planned job with what, done when and all four roles", () => {
    const description = ticketDescription(
      {
        id: "J01",
        title: "Fix the 34 failing tests",
        concern: "tests",
        doneCondition: "npm test exits 0 and reports 1476 passing and 0 failing",
      },
      NIGHT,
    );
    expect(description).toBe(
      [
        "What: Fix the 34 failing tests",
        "Done when: npm test exits 0 and reports 1476 passing and 0 failing",
        "Who does what:",
        "- Omega plans the job and merges it",
        "- Tirion writes the fix",
        "- SonarQube checks it at the quality gate",
        "- A person steps in only if the crew gets stuck",
        "",
        `Night: ${NIGHT}`,
      ].join("\n"),
    );
  });

  it("lists all four roles even for a job the plan never named", () => {
    const description = ticketDescription({ id: "J09", title: "", concern: "" }, NIGHT);
    expect(description).toBe(
      [
        "Who does what:",
        "- Omega plans the job and merges it",
        "- Tirion writes the fix",
        "- SonarQube checks it at the quality gate",
        "- A person steps in only if the crew gets stuck",
        "",
        `Night: ${NIGHT}`,
      ].join("\n"),
    );
    for (const role of ["Omega", "Tirion", "SonarQube", "A person"]) {
      expect(description).toContain(role);
    }
  });
});