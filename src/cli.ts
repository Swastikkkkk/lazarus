import path from "node:path";
import { pathToFileURL } from "node:url";
import { JsonlLogger, type LogEvent } from "./log/jsonl-logger.js";
import { runNight, type NightOptions, type NightSummary } from "./night.js";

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
    options: { runsDir?: string; now?: () => Date },
  ) {
    super(options);
  }

  override log(event: LogEvent): Promise<void> {
    return super.log(event).then(() => {
      this.output.write(`${JSON.stringify(event)}\n`);
    });
  }
}

/** CLI entry point: normal completion (including needs-human jobs) is exit 0. */
export async function runCli(options: CliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  try {
    const logger = new StdoutLogger(stdout, { runsDir: options.runsDir, now: options.now });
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
