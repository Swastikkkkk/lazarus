/**
 * The Night Nurse's command: `npm run report`.
 *
 * Reads the latest night under runs/ (or the run stamp given as the only
 * argument) and writes reports/morning-<date>.md and .html for it. Exit code
 * 0 on a written chart, 1 when the night cannot be charted.
 */

import path from "node:path";
import { pathToFileURL } from "node:url";
import { writeMorningReport, type MorningOptions, type MorningResult } from "./nurse/morning.js";

interface Output {
  write(text: string): unknown;
}

export interface ReportCliOptions {
  env?: NodeJS.ProcessEnv;
  /** Directory holding runs/<run-start>.jsonl. Defaults to runs. */
  runsDir?: string;
  reportsDir?: string;
  /** The run to chart; defaults to the latest run. */
  runStamp?: string;
  stdout?: Output;
  stderr?: Output;
}

/** CLI entry point: a written morning chart is exit 0, even for a rough night. */
export async function runReportCli(options: ReportCliOptions = {}, args: readonly string[] = []): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  try {
    const positional = args.find((arg) => !arg.startsWith("-"));
    const morning: MorningResult = await writeMorningReport({
      env: options.env,
      runsDir: options.runsDir,
      reportsDir: options.reportsDir,
      ...(options.runStamp !== undefined || positional !== undefined
        ? { runStamp: options.runStamp ?? positional }
        : {}),
    });
    stdout.write(`Morning report for run ${morning.runStamp} written:\n`);
    stdout.write(`  ${morning.markdownPath}\n`);
    stdout.write(`  ${morning.htmlPath}\n`);
    return 0;
  } catch (error) {
    stderr.write(`Lazarus report failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  process.exitCode = await runReportCli(undefined, process.argv.slice(2));
}
