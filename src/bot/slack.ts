/**
 * The Slack endpoint: one route that answers slash commands.
 *
 * Slack signs "v0:<timestamp>:<raw body>" with the app's signing secret as an
 * HMAC-SHA256 and sends it in X-Slack-Signature; the comparison is constant
 * time and the timestamp must be within five minutes of now, so a recorded
 * request cannot be replayed. A missing header, a wrong signature, a missing
 * secret or a stale timestamp all answer 401.
 *
 * The form body carries the command as its first word, an optional hours
 * number as its second and the sender in user_id. The reply is the same plain
 * text the shared runCommand produces; the signing secret is never logged or
 * returned.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { runCommand, type CommandContext } from "./commands.js";
import type { GithubClient } from "./github.js";
import { parseIdList, type RunCommandFn } from "./discord.js";

/** What the endpoint needs beyond the request. */
export interface SlackDeps {
  /** The GitHub client the commands talk through. */
  github: GithubClient;
  /** The clock the endpoint checks timestamps against and the commands see. */
  now?: () => Date;
  /** The command runner; defaults to the shared runCommand. */
  runCommand?: RunCommandFn;
}

/** A Slack request older or newer than this is refused. */
const MAX_SKEW_SECONDS = 5 * 60;
/** The command answered when the message carries no words. */
const DEFAULT_COMMAND = "status";

/** Answers a Slack slash-command request. */
export async function handleSlack(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  deps: SlackDeps,
): Promise<Response> {
  const rawBody = await request.text();
  const now = deps.now ?? (() => new Date());
  if (!isSigned(request, rawBody, env, now)) return reply(null, 401);

  const fields = new URLSearchParams(rawBody);
  const words = (fields.get("text") ?? "").trim().split(/\s+/).filter((word) => word !== "");
  const name = words[0] ?? DEFAULT_COMMAND;
  const args = words[1] === undefined ? [] : [words[1]];

  const ctx: CommandContext = {
    userId: fields.get("user_id") ?? "",
    allowedUserIds: parseIdList(env.SLACK_ALLOWED_USER_IDS),
    github: deps.github,
    now,
  };

  let text: string;
  try {
    const result = await (deps.runCommand ?? runCommand)(name, args, ctx);
    text = result.text;
  } catch {
    // A broken command runner is our fault, not the sender's: no text of it is
    // ever sent back, only that nothing came of it.
    return reply("Lazarus could not answer just now.", 500);
  }
  return reply(text);
}

/** True when the signature matches and the timestamp is fresh. */
function isSigned(
  request: Request,
  rawBody: string,
  env: NodeJS.ProcessEnv,
  now: () => Date,
): boolean {
  const signature = request.headers.get("x-slack-signature");
  const timestamp = request.headers.get("x-slack-request-timestamp");
  const secret = env.SLACK_SIGNING_SECRET?.trim() ?? "";
  if (signature === null || signature === "") return false;
  if (timestamp === null || timestamp === "") return false;
  if (secret === "") return false;

  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds)) return false;
  if (Math.abs(now().getTime() / 1000 - seconds) > MAX_SKEW_SECONDS) return false;

  const expected = Buffer.from(
    createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex"),
    "hex",
  );
  const given = Buffer.from(signature.startsWith("v0=") ? signature.slice(3) : signature, "hex");
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

/** The answer Slack shows in the channel; a null text is an empty body. */
function reply(text: string | null, status = 200): Response {
  if (text === null) return new Response(null, { status });
  return new Response(JSON.stringify({ response_type: "in_channel", text }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
