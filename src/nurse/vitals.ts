/**
 * The vitals before and after the night, side by side.
 *
 * Triage records a full vitals object with each triage.vitals event. The
 * nurse takes the first one as "before" and the last one recorded after the
 * last merge as "after" (a night that never re-measured has no "after": the
 * chart says so instead of inventing numbers).
 *
 * Pure functions over the JSONL detail objects, tolerant of missing or
 * malformed fields: an unreadable number is "unknown", never a crash.
 */

/** One comparable vital, ready for the chart's before/after table. */
export interface VitalsRow {
  label: string;
  before: string | null;
  after: string | null;
  /** up / down / flat once both sides are known; unknown when there is no "after". */
  arrow: "up" | "down" | "flat" | "unknown";
  /** Which proof this number links to (a URL or a local file path), or null. */
  proofUrl: string | null;
}

/**
 * The numbers the chart tracks, coerced out of a triage.vitals detail:
 * build, tests passing, line coverage, Sonar bugs, vulnerabilities, security
 * hotspots, code smells, npm audit findings and outdated dependencies.
 */
export interface VitalsSnapshot {
  buildOk: boolean | null;
  testsPassed: number | null;
  coverage: number | null;
  bugs: number | null;
  vulnerabilities: number | null;
  securityHotspots: number | null;
  codeSmells: number | null;
  auditTotal: number | null;
  outdatedCount: number | null;
}

const ZERO_AUDIT = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } as const;

/** Reads a number out of an object field, or null. */
function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Reads a boolean out of an object field, or null. */
function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Coerces a triage.vitals detail into the comparable snapshot. Undefined for
 * anything that is not an object, so a torn or foreign line is skipped.
 */
export function toVitalsSnapshot(detail: unknown): VitalsSnapshot | undefined {
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const vitals = detail as Record<string, unknown>;
  const build = asRecord(vitals.build);
  const tests = asRecord(vitals.tests);
  const audit = asRecord(vitals.audit);
  const outdated = asRecord(vitals.outdated);
  const sonar = asRecord(vitals.sonar);
  const metrics = sonar === undefined ? undefined : asRecord(sonar.metrics);
  // An object with no vitals section at all is not a vitals record.
  if (build === undefined && tests === undefined && audit === undefined && outdated === undefined && sonar === undefined) {
    return undefined;
  }

  const auditCounts = audit === undefined ? ZERO_AUDIT : readAuditCounts(audit.counts);
  return {
    buildOk: build === undefined ? null : asBoolean(build.ok),
    testsPassed: tests === undefined ? null : asNumber(tests.passed),
    coverage: metrics === undefined ? null : asNumber(metrics.coverage),
    bugs: metrics === undefined ? null : asNumber(metrics.bugs),
    vulnerabilities: metrics === undefined ? null : asNumber(metrics.vulnerabilities),
    securityHotspots: metrics === undefined ? null : asNumber(metrics.securityHotspots),
    codeSmells: metrics === undefined ? null : asNumber(metrics.codeSmells),
    auditTotal:
      audit === undefined
        ? null
        : auditCounts.info +
          auditCounts.low +
          auditCounts.moderate +
          auditCounts.high +
          auditCounts.critical,
    outdatedCount: outdated === undefined ? null : asNumber(outdated.count),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readAuditCounts(value: unknown): { info: number; low: number; moderate: number; high: number; critical: number } {
  const counts = asRecord(value);
  if (counts === undefined) {
    return { ...ZERO_AUDIT };
  }
  return {
    info: asNumber(counts.info) ?? 0,
    low: asNumber(counts.low) ?? 0,
    moderate: asNumber(counts.moderate) ?? 0,
    high: asNumber(counts.high) ?? 0,
    critical: asNumber(counts.critical) ?? 0,
  };
}

/**
 * The diff rows in the chart's fixed order: build, tests passing, line
 * coverage, Sonar bugs, vulnerabilities, security hotspots, code smells, npm
 * audit count, outdated dependency count. proofUrl attaches each number's
 * proof: SonarQube numbers link to the patient's Sonar dashboard, everything
 * counted from the log links to the log file.
 */
export function diffVitals(
  before: VitalsSnapshot | undefined,
  after: VitalsSnapshot | undefined,
  proof: { sonarUrl: string | null; logPath: string | null },
): VitalsRow[] {
  const rows: VitalsRow[] = [];
  const push = (
    label: string,
    read: (snapshot: VitalsSnapshot) => string | null,
    compare: (snapshot: VitalsSnapshot) => number | null,
    proofUrl: string | null,
  ) => {
    const beforeValue = before === undefined ? null : read(before);
    const afterValue = after === undefined ? null : read(after);
    rows.push({
      label,
      before: beforeValue,
      after: afterValue,
      arrow: arrowFor(
        before === undefined ? null : compare(before),
        after === undefined ? null : compare(after),
      ),
      proofUrl,
    });
  };

  push(
    "Build",
    (snapshot) => (snapshot.buildOk === null ? null : snapshot.buildOk ? "passing" : "failing"),
    (snapshot) => (snapshot.buildOk === null ? null : snapshot.buildOk ? 1 : 0),
    proof.logPath,
  );
  push(
    "Tests passing",
    (snapshot) => (snapshot.testsPassed === null ? null : String(snapshot.testsPassed)),
    (snapshot) => snapshot.testsPassed,
    proof.logPath,
  );
  push(
    "Line coverage",
    (snapshot) => (snapshot.coverage === null ? null : `${snapshot.coverage}%`),
    (snapshot) => snapshot.coverage,
    proof.sonarUrl,
  );
  push(
    "Sonar bugs",
    (snapshot) => (snapshot.bugs === null ? null : String(snapshot.bugs)),
    (snapshot) => snapshot.bugs,
    proof.sonarUrl,
  );
  push(
    "Vulnerabilities",
    (snapshot) => (snapshot.vulnerabilities === null ? null : String(snapshot.vulnerabilities)),
    (snapshot) => snapshot.vulnerabilities,
    proof.sonarUrl,
  );
  push(
    "Security hotspots",
    (snapshot) => (snapshot.securityHotspots === null ? null : String(snapshot.securityHotspots)),
    (snapshot) => snapshot.securityHotspots,
    proof.sonarUrl,
  );
  push(
    "Code smells",
    (snapshot) => (snapshot.codeSmells === null ? null : String(snapshot.codeSmells)),
    (snapshot) => snapshot.codeSmells,
    proof.sonarUrl,
  );
  push(
    "npm audit findings",
    (snapshot) => (snapshot.auditTotal === null ? null : String(snapshot.auditTotal)),
    (snapshot) => snapshot.auditTotal,
    proof.logPath,
  );
  push(
    "Outdated dependencies",
    (snapshot) => (snapshot.outdatedCount === null ? null : String(snapshot.outdatedCount)),
    (snapshot) => snapshot.outdatedCount,
    proof.logPath,
  );
  return rows;
}

/** The arrow for a before/after number pair; unknown without both sides. */
function arrowFor(before: number | null, after: number | null): VitalsRow["arrow"] {
  if (before === null || after === null) {
    return "unknown";
  }
  if (after > before) {
    return "up";
  }
  if (after < before) {
    return "down";
  }
  return "flat";
}
