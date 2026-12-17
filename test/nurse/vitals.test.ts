import { describe, expect, it } from "vitest";
import { diffVitals, toVitalsSnapshot } from "../../src/nurse/vitals.js";
import { AFTER_VITALS, BEFORE_VITALS } from "./fixtures.js";

const PROOF = {
  sonarUrl: "https://sonarcloud.io/dashboard?id=Swastikkkkk_request",
  logPath: "runs/2026-12-19T21-04-11Z.jsonl",
};

describe("vitals before and after diff", () => {
  it("reads the nine chart vitals out of a triage.vitals detail, audit count summed by severity", () => {
    const snapshot = toVitalsSnapshot(BEFORE_VITALS);
    expect(snapshot).toEqual({
      buildOk: false,
      testsPassed: 0,
      coverage: 12,
      bugs: 3,
      vulnerabilities: 4,
      securityHotspots: 6,
      codeSmells: 48,
      auditTotal: 5,
      outdatedCount: 7,
    });
  });

  it("orders the rows build, tests, coverage, sonar findings, audit, outdated", () => {
    const rows = diffVitals(toVitalsSnapshot(BEFORE_VITALS), toVitalsSnapshot(AFTER_VITALS), PROOF);
    expect(rows.map((row) => row.label)).toEqual([
      "Build",
      "Tests passing",
      "Line coverage",
      "Sonar bugs",
      "Vulnerabilities",
      "Security hotspots",
      "Code smells",
      "npm audit findings",
      "Outdated dependencies",
    ]);
  });

  it("points each row's arrow the way the number moved", () => {
    const rows = diffVitals(toVitalsSnapshot(BEFORE_VITALS), toVitalsSnapshot(AFTER_VITALS), PROOF);
    const arrowOf = (label: string) => rows.find((row) => row.label === label)?.arrow;
    expect(arrowOf("Build")).toBe("up"); // the encoded value rose: failing (0) -> passing (1)
    expect(arrowOf("Tests passing")).toBe("up"); // 0 -> 40
    expect(arrowOf("Line coverage")).toBe("up"); // 12% -> 91%
    expect(arrowOf("Sonar bugs")).toBe("down"); // 3 -> 1
    expect(arrowOf("Vulnerabilities")).toBe("down"); // 4 -> 0
    expect(arrowOf("Security hotspots")).toBe("down"); // 6 -> 2
    expect(arrowOf("Code smells")).toBe("down"); // 48 -> 30
    expect(arrowOf("npm audit findings")).toBe("down"); // 5 -> 1
    expect(arrowOf("Outdated dependencies")).toBe("down"); // 7 -> 2
  });

  it("renders the after values, with coverage as a percentage", () => {
    const rows = diffVitals(toVitalsSnapshot(BEFORE_VITALS), toVitalsSnapshot(AFTER_VITALS), PROOF);
    const valueOf = (label: string) => rows.find((row) => row.label === label);
    expect(valueOf("Build")?.before).toBe("failing");
    expect(valueOf("Build")?.after).toBe("passing");
    expect(valueOf("Line coverage")?.before).toBe("12%");
    expect(valueOf("Line coverage")?.after).toBe("91%");
    expect(valueOf("npm audit findings")?.after).toBe("1");
  });

  it("marks every row not re-measured when the night has no after vitals", () => {
    const rows = diffVitals(toVitalsSnapshot(BEFORE_VITALS), undefined, PROOF);
    for (const row of rows) {
      expect(row.after).toBeNull();
      expect(row.arrow).toBe("unknown");
    }
    expect(rows[0]?.before).toBe("failing");
  });

  it("shows a flat arrow when before and after match", () => {
    const snapshot = toVitalsSnapshot(AFTER_VITALS);
    const rows = diffVitals(snapshot, snapshot, PROOF);
    expect(rows.every((row) => row.arrow === "flat")).toBe(true);
  });

  it("links Sonar numbers to the Sonar dashboard and log counts to the log file", () => {
    const rows = diffVitals(toVitalsSnapshot(BEFORE_VITALS), toVitalsSnapshot(AFTER_VITALS), PROOF);
    for (const row of rows) {
      const expected = ["Line coverage", "Sonar bugs", "Vulnerabilities", "Security hotspots", "Code smells"].includes(
        row.label,
      )
        ? PROOF.sonarUrl
        : PROOF.logPath;
      expect(row.proofUrl).toBe(expected);
    }
  });

  it("treats a vitals detail without Sonar measures as unknown, not zero", () => {
    const noSonar = { ...BEFORE_VITALS, sonar: { status: "error", error: "HTTP 401" } };
    const snapshot = toVitalsSnapshot(noSonar);
    expect(snapshot?.coverage).toBeNull();
    expect(snapshot?.bugs).toBeNull();
    expect(snapshot?.auditTotal).toBe(5);
  });

  it("returns undefined for a detail that is not a vitals object", () => {
    expect(toVitalsSnapshot(undefined)).toBeUndefined();
    expect(toVitalsSnapshot("vitals")).toBeUndefined();
    expect(toVitalsSnapshot([1, 2])).toBeUndefined();
    expect(toVitalsSnapshot({})).toBeUndefined();
  });
});
