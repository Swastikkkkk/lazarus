/**
 * The Night Nurse's command: `npm run report`.
 *
 * Reads the latest night under runs/ (or the run stamp given as the only
 * argument) and writes reports/morning-<date>.md and .html for it. Exit code
 * 0 on a written chart, 1 when the night cannot be charted.
 */

import path from "node:path";
import { pathToFileURL } from "node:url";
import { promises as fs } from "node:fs";
import { writeMorningReport, type MorningOptions, type MorningResult } from "./nurse/morning.js";
import { buildCardButtons, buildChatCard, slackCard } from "./handover/card.js";
import { cardDiscordMessage, postDiscordMessage } from "./handover/discord.js";
import { toPlain, trimTrailingSlashes } from "./handover/links.js";
import {
  buildEvalCases,
  createFutureAgiEvaluator,
  runLocalChecks,
  summarize,
  type CloudCheckResult,
  type EvalSummary,
  type LocalCheckResult,
} from "./eval/futureagi.js";
import { evalSectionHtml, evalSectionMarkdown, insertEvalSection } from "./eval/report-section.js";

interface Output {
  write(text: string): unknown;
}

/** Reads one URL from the env: trimmed, without trailing slashes; empty means not set. */
function readEnvUrl(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const trimmed = env[name] === undefined ? undefined : trimTrailingSlashes(env[name].trim());
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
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

    // Build the chat card and its buttons; the buttons carry the URLs, the card text does not.
    const env = options.env ?? process.env;
    const reportUrl = readEnvUrl(env, "LAZARUS_REPORT_URL");
    const runUrl = readEnvUrl(env, "LAZARUS_WORKFLOW_RUN_URL");
    const siteUrl = readEnvUrl(env, "LAZARUS_SITE_URL");
    const ticketsUrl = readEnvUrl(env, "LAZARUS_TICKETS_URL");

    const summary = buildChatCard(morning.model, { siteUrl });
    const buttons = buildCardButtons(morning.model, { siteUrl, reportUrl, ticketsUrl, runUrl });

    // Future AGI scores for the card and the ticket titles. Nothing here may
    // fail the report: any error becomes one stderr line and the report goes on.
    let localResults: LocalCheckResult[] = [];
    let cloudResults: CloudCheckResult[] = [];
    let evalSummary: EvalSummary | null = null;
    try {
      const cases = buildEvalCases(morning.model, toPlain(summary.text));
      localResults = runLocalChecks(cases);
      cloudResults = (await createFutureAgiEvaluator({ env })?.runCloud(cases)) ?? [];
      evalSummary = summarize([...localResults, ...cloudResults]);
    } catch {
      stderr.write("Future AGI: not scored\n");
    }

    // Write summary text file next to markdown report: the card without link
    // syntax, a blank line and one "label: url" line per button, the eval line
    // last. The eval line stays in the .txt and the reports, not in chat.
    const summaryPath = morning.markdownPath.replace(/\.md$/, ".txt");
    let summaryText = toPlain(summary.text);
    if (buttons.length > 0) {
      summaryText += `\n\n${buttons.map((button) => `${button.label}: ${button.url}`).join("\n")}`;
    }
    const cardText = evalSummary === null ? summaryText : `${summaryText}\n${evalSummary.text}`;
    await fs.writeFile(summaryPath, cardText, "utf8");

    // The Slack payload as JSON next to the other report files.
    const slackPath = morning.markdownPath.replace(/\.md$/, ".slack");
    await fs.writeFile(slackPath, JSON.stringify(slackCard(summary.text, buttons)), "utf8");

    // The scores as JSON next to the markdown report, and as report sections.
    if (evalSummary !== null) {
      const evalPath = morning.markdownPath.replace(/\.md$/, ".eval.json");
      const results = { local: localResults, cloud: cloudResults, summary: evalSummary };
      await fs.writeFile(evalPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
      const html = await fs.readFile(morning.htmlPath, "utf8");
      await fs.writeFile(
        morning.htmlPath,
        insertEvalSection(html, evalSectionHtml(evalSummary, localResults, cloudResults)),
        "utf8",
      );
      const markdown = await fs.readFile(morning.markdownPath, "utf8");
      await fs.writeFile(
        morning.markdownPath,
        `${markdown.trimEnd()}\n\n${evalSectionMarkdown(evalSummary, localResults, cloudResults)}\n`,
        "utf8",
      );
    }

    stdout.write(`Morning report for run ${morning.runStamp} written:\n`);
    stdout.write(`  ${morning.markdownPath}\n`);
    stdout.write(`  ${morning.htmlPath}\n`);
    stdout.write(`  ${summaryPath}\n`);
    stdout.write(`  ${slackPath}\n`);

    // Post to Discord if configured; the card carries the buttons, not the eval line.
    const discordResult = await postDiscordMessage({
      message: cardDiscordMessage(summary.text, buttons),
      env,
    });

    if (discordResult.posted) {
      stdout.write(`Discord: posted\n`);
    } else {
      stdout.write(`Discord: not posted (${discordResult.reason})\n`);
    }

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