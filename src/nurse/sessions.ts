/**
 * The Tirion session bookkeeping.
 *
 * The Surgeon records every headless Tirion run in Omega's
 * FileSubagentSessionStore (runs/state/tirion-sessions.json, a JSON array of
 * session records whose metadata carries lazarusJobId). The nurse reads that
 * file only: parsing is pure, so fixtures stand in for the store in tests.
 */

/** The one session fact the treatment log shows: which Tirion session did the job. */
export function sessionIdsByJob(raw: string): Map<string, string> {
  const byJob = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return byJob;
  }
  if (!Array.isArray(parsed)) {
    return byJob;
  }
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = record.id;
    if (typeof id !== "string" || id === "") {
      continue;
    }
    const metadata = record.metadata;
    if (typeof metadata !== "object" || metadata === null) {
      continue;
    }
    const jobId = (metadata as Record<string, unknown>).lazarusJobId;
    if (typeof jobId !== "string" || jobId === "") {
      continue;
    }
    // A job may have several sessions across attempts; the last one wins.
    byJob.set(jobId, id);
  }
  return byJob;
}
