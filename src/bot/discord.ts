/**
 * The Discord endpoint: one route that answers Discord interaction requests.
 *
 * Nothing is trusted before its signature is checked. Discord signs
 * "<timestamp><raw body>" with the app's Ed25519 key and sends it in
 * X-Signature-Ed25519, with the timestamp in X-Signature-Timestamp; a request
 * without both, or with a signature that does not match, answers 401 and its
 * body is never parsed. The public key is the 64 hex characters of the raw
 * Ed25519 key, wrapped here into the SPKI DER shape node:crypto wants. The key
 * and any token stay in the environment: neither is logged nor returned.
 *
 * A PING (type 1) is answered with {"type":1}. An interaction (type 2) is
 * handed to the shared runCommand and its reply goes back as type 4. Any other
 * type answers 400.
 */

import { createPublicKey, verify } from "node:crypto";
import { runCommand, type CommandContext } from "./commands.js";
import type { GithubClient } from "./github.js";

/** Runs one command; swapped for a fake in tests. */
export type RunCommandFn = (
  name: string,
  args: string[],
  ctx: CommandContext,
) => Promise<{ text: string }>;

/** What the endpoint needs beyond the request. */
export interface DiscordDeps {
  /** The GitHub client the commands talk through. */
  github: GithubClient;
  /** The clock the commands see; defaults to the real one. */
  now?: () => Date;
  /** The command runner; defaults to the shared runCommand. */
  runCommand?: RunCommandFn;
}

/** One option of an incoming slash command. */
interface InteractionOption {
  name?: unknown;
  value?: unknown;
}

/** The parts of an interaction this endpoint reads. */
interface Interaction {
  type?: unknown;
  data?: {
    name?: unknown;
    options?: unknown;
  };
  member?: { user?: { id?: unknown } };
  user?: { id?: unknown };
}

/** Discord's PING, the only interaction answered without running a command. */
const TYPE_PING = 1;
/** Discord's APPLICATION_COMMAND interaction. */
const TYPE_INTERACTION = 2;
/** The reply type Discord shows as a normal message. */
const TYPE_REPLY = 4;
/** The option that carries the night's length. */
const HOURS_OPTION = "hours";
/** A Discord public key is 32 raw bytes in hex. */
const PUBLIC_KEY_LENGTH = 64;

/** Answers a Discord interaction request. */
export async function handleDiscord(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  deps: DiscordDeps,
): Promise<Response> {
  const rawBody = await request.text();
  if (!isSigned(request, rawBody, env)) return json(null, 401);

  let interaction: Interaction;
  try {
    interaction = JSON.parse(rawBody) as Interaction;
  } catch {
    return json(null, 400);
  }
  if (interaction === null || typeof interaction !== "object") return json(null, 400);

  if (interaction.type === TYPE_PING) return json({ type: TYPE_PING });
  if (interaction.type !== TYPE_INTERACTION) return json(null, 400);

  const name = interaction.data?.name;
  if (typeof name !== "string" || name === "") return json(null, 400);

  const ctx: CommandContext = {
    userId: readUserId(interaction),
    allowedUserIds: parseIdList(env.DISCORD_ALLOWED_USER_IDS),
    github: deps.github,
    now: deps.now ?? (() => new Date()),
  };

  let text: string;
  try {
    const result = await (deps.runCommand ?? runCommand)(name, readHours(interaction), ctx);
    text = result.text;
  } catch {
    // A broken command runner is our fault, not the sender's: no text of it is
    // ever sent back, only that nothing came of it.
    return json({ type: TYPE_REPLY, data: { content: "Lazarus could not answer just now." } }, 500);
  }
  return json({ type: TYPE_REPLY, data: { content: text } });
}

/** True when both signature headers are present and the signature matches. */
function isSigned(request: Request, rawBody: string, env: NodeJS.ProcessEnv): boolean {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  const publicKey = env.DISCORD_PUBLIC_KEY?.trim() ?? "";
  if (signature === null || signature === "") return false;
  if (timestamp === null || timestamp === "") return false;
  if (!new RegExp(`^[0-9a-f]{${PUBLIC_KEY_LENGTH}}$`, "i").test(publicKey)) return false;
  try {
    const key = createPublicKey({
      key: Buffer.concat([
        // The SPKI header of an Ed25519 public key, followed by the 32 raw bytes.
        Buffer.from("302a300506032b6570032100", "hex"),
        Buffer.from(publicKey, "hex"),
      ]),
      format: "der",
      type: "spki",
    });
    // Ed25519 signs the bytes as they are: node:crypto wants no hash algorithm.
    return verify(
      null,
      Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(rawBody, "utf8")]),
      key,
      Buffer.from(signature, "hex"),
    );
  } catch {
    return false;
  }
}

/** The id of the user who sent the command: the member's, else the user's. */
function readUserId(interaction: Interaction): string {
  const fromMember = interaction.member?.user?.id;
  if (typeof fromMember === "string" && fromMember !== "") return fromMember;
  const fromUser = interaction.user?.id;
  return typeof fromUser === "string" ? fromUser : "";
}

/** The "hours" option as one argument; no option means no argument. */
function readHours(interaction: Interaction): string[] {
  const options: unknown = interaction.data?.options;
  if (!Array.isArray(options)) return [];
  for (const option of options as InteractionOption[]) {
    if (option?.name !== HOURS_OPTION) continue;
    const value = option.value;
    if (typeof value === "number" && Number.isFinite(value)) return [String(value)];
  }
  return [];
}

/** A comma-separated list of ids as a set; blanks and empties are dropped. */
export function parseIdList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== ""),
  );
}

/** A JSON answer; a null body is an empty one. */
function json(body: unknown, status = 200): Response {
  if (body === null) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
