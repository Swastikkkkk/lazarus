/**
 * The bot's command: `npm run bot:register`.
 *
 * PUTs the four global slash commands to Discord so they show up in the app's
 * command list. It prints each command name with the HTTP status Discord
 * answered, and nothing else: the bot token stays in the environment and is
 * never printed, logged or returned in an error.
 *
 * Exit code 0 when Discord accepted the commands, 1 when they were refused or
 * the settings are missing. fetch is injected (defaulting to the global fetch)
 * so tests run without any network.
 */

import path from "node:path";
import { pathToFileURL } from "node:url";

interface Output {
  write(text: string): unknown;
}

/** One option of a Discord slash command; type 4 is an integer. */
export interface DiscordCommandOption {
  name: string;
  description: string;
  /** Discord's option type: 4 means integer. */
  type: number;
  required: boolean;
  min_value?: number;
  max_value?: number;
}

/** One Discord slash command. */
export interface DiscordCommand {
  name: string;
  description: string;
  options?: DiscordCommandOption[];
}

const INTEGER_OPTION = 4;

/** The four global commands the bot answers. */
export const DISCORD_COMMANDS: DiscordCommand[] = [
  { name: "status", description: "Where the night crew is now" },
  { name: "report", description: "Last morning report" },
  {
    name: "goodnight",
    description: "Start a night",
    options: [
      {
        name: "hours",
        description: "How long the night runs",
        type: INTEGER_OPTION,
        required: false,
        min_value: 1,
        max_value: 7,
      },
    ],
  },
  { name: "wakeup", description: "Stop the running night" },
];

/** Options for {@link registerDiscordCommands}. */
export interface RegisterOptions {
  /** Environment to read DISCORD_APP_ID and DISCORD_BOT_TOKEN from. */
  env?: NodeJS.ProcessEnv;
  /** The fetch implementation to use; defaults to the global fetch. */
  fetch?: typeof fetch;
  stdout?: Output;
  stderr?: Output;
}

/** Uploads the global commands; 0 when Discord accepted them, 1 otherwise. */
export async function registerDiscordCommands(options: RegisterOptions = {}): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const env = options.env ?? process.env;
  const fetchImpl = options.fetch ?? fetch;

  const appId = env.DISCORD_APP_ID?.trim() ?? "";
  const token = env.DISCORD_BOT_TOKEN?.trim() ?? "";
  if (appId === "" || token === "") {
    stderr.write("DISCORD_APP_ID and DISCORD_BOT_TOKEN must both be set.\n");
    return 1;
  }

  try {
    const response = await fetchImpl(
      `https://discord.com/api/v10/applications/${appId}/commands`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bot ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(DISCORD_COMMANDS),
      },
    );
    // Names and the status only: a Discord error body can carry anything.
    for (const command of DISCORD_COMMANDS) {
      stdout.write(`${command.name}: ${response.status}\n`);
    }
    return response.ok ? 0 : 1;
  } catch {
    stderr.write("Discord did not answer; check DISCORD_APP_ID and DISCORD_BOT_TOKEN.\n");
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  process.exitCode = await registerDiscordCommands();
}
