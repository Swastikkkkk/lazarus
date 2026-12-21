/**
 * Vercel function: the Discord endpoint.
 *
 * A thin shell around the compiled handler: the request goes straight to
 * handleDiscord, which checks the signature and runs the command. The GitHub
 * client is built here from process.env, so the token never leaves it.
 */
import { handleDiscord } from "../dist/bot/discord.js";
import { createGithubClient } from "../dist/bot/github.js";

export async function POST(request) {
  const github = createGithubClient({ env: process.env });
  return handleDiscord(request, process.env, { github });
}
