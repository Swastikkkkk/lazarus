/**
 * Vercel function: the Slack endpoint.
 *
 * A thin shell around the compiled handler: the request goes straight to
 * handleSlack, which checks the signature and runs the command. The GitHub
 * client is built here from process.env, so the token never leaves it.
 */
import { handleSlack } from "../dist/bot/slack.js";
import { createGithubClient } from "../dist/bot/github.js";

export async function POST(request) {
  const github = createGithubClient({ env: process.env });
  return handleSlack(request, process.env, { github });
}
