import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isRunStamp, JsonlLogger, type JsonlLoggerOptions, type LogEvent } from "./log/jsonl-logger.js";
import { NIGHT_AGENT, runNight, type NightOptions, type NightSummary } from "./night.js";
import { CheckpointStore, type CheckpointRecord } from "./state/checkpoint-store.js";

interface Output {
  write(text: string): unknown;
}

export interface CliOptions {
  env?: NodeJS.ProcessEnv;
  runsDir?: string;
  now?: () => Date;
  stdout?: Output;
  stderr?: Output;
  run?: (options: NightOptions) => Promise<NightSummary>;
}

class StdoutLogger extends JsonlLogger {
  constructor(
    private readonly output: Output,
    options: JsonlLoggerOptions,
  ) {
    super(options);
  }

  override log(event: LogEvent): Promise<void> {
    return super.log(event).then(() => {
      this.output.write(`${JSON.stringify(event)}\n`);
    });
  }
}

/** The runStamp of a "started" record's detail when it carries a string one. */
function startedRunStamp(record: CheckpointRecord | undefined): string | undefined {
  const detail = record?.detail;
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const value = (detail as { runStamp?: unknown }).runStamp;
  return typeof value === "string" ? value : undefined;
}

/**
 * The stamp of a night this process continues: the saved state belongs to
 * LAZARUS_RUN_ID, that night has not finished, its "started" record carries a
 * runStamp and runs/<stamp>.jsonl exists. Every other case answers undefined,
 * so the logger makes a fresh stamp as before. A state file that is missing,
 * broken or encrypted never stops the night: the store reads it through its
 * own API and any trouble answers undefined here.
 */
async function continuedRunStamp(options: {
  env: NodeJS.ProcessEnv;
  runsDir: string;
  now: () => Date;
}): Promise<string | undefined> {
  const runId = options.env.LAZARUS_RUN_ID?.trim();
  if (runId === undefined || runId === "") {
    return undefined;
  }
  try {
    // The store reads only this run id: records at all mean the state belongs to this night.
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(options.runsDir, "state", "night.json"),
      runId,
      now: options.now,
      onRecoveryIssue: () => {},
    });
    const records = await checkpoints.load();
    if (records.length === 0) {
      return undefined;
    }
    if (records.some((record) => record.jobId === NIGHT_AGENT && record.step === "finished")) {
      return undefined;
    }
    const runStamp = startedRunStamp(
      records.find((record) => record.jobId === NIGHT_AGENT && record.step === "started"),
    );
    if (runStamp === undefined || !isRunStamp(runStamp)) {
      return undefined;
    }
    // A missing or unreadable log file lands in the catch: no continuation.
    await fs.access(path.join(options.runsDir, `${runStamp}.jsonl`));
    return runStamp;
  } catch {
    return undefined;
  }
}

/** CLI entry point: normal completion (including needs-human jobs) is exit 0. */
export async function runCli(options: CliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  try {
    const runsDir = options.runsDir ?? "runs";
    const now = options.now ?? (() => new Date());
    const runStamp = await continuedRunStamp({ env: options.env ?? process.env, runsDir, now });
    const logger = new StdoutLogger(stdout, { runsDir: options.runsDir, now: options.now, runStamp });
    const run = options.run ?? runNight;
    await run({
      env: options.env,
      runsDir: options.runsDir,
      now: options.now,
      logger,
    });
    return 0;
  } catch (error) {
    stderr.write(`Lazarus night crashed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  process.exitCode = await runCli();
}
