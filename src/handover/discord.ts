/**
 * Discord handover posting for the morning report.
 *
 * Builds a Discord message from the morning model and posts it via bot or webhook.
 * No external dependencies — uses global fetch, FormData and Blob.
 */

import type { MorningModel } from "../nurse/chart.js";
import type { VitalsRow } from "../nurse/vitals.js";
import { cutAtLineEnd, type CardButton } from "./card.js";
import { toDiscord } from "./links.js";

/** A Discord embed field. */
export interface DiscordField {
  name: string;
  value: string;
  inline?: boolean;
}

/** A Discord embed. */
export interface DiscordEmbed {
  title?: string;
  description?: string;
  fields?: DiscordField[];
}

/** A Discord button inside an action row. */
export interface DiscordButtonComponent {
  type: 2;
  style: 5;
  label: string;
  emoji: { name: string };
  url: string;
}

/** One Discord action row of buttons. */
export interface DiscordActionRow {
  type: 1;
  components: DiscordButtonComponent[];
}

/** A Discord message payload. */
export interface DiscordMessage {
  content: string;
  embeds: DiscordEmbed[];
  /** Message flag 4 marks a message that carries components. */
  flags?: number;
  /** The button row of a card message; left out when there are no buttons. */
  components?: DiscordActionRow[];
}

/** The longest the content of a card message may be. */
const MAX_CARD_CONTENT_CHARS = 1990;

/**
 * The Discord message for one chat card: the neutral text as Discord
 * markdown, cut at a line end to 1990 characters, with one button per URL in
 * a single action row. Components are left out when there are no buttons.
 */
export function cardDiscordMessage(text: string, buttons: readonly CardButton[]): DiscordMessage {
  const message: DiscordMessage = {
    content: cutAtLineEnd(toDiscord(text), MAX_CARD_CONTENT_CHARS),
    embeds: [],
    flags: 4,
  };
  if (buttons.length > 0) {
    message.components = [
      {
        type: 1,
        components: buttons.map(
          (button): DiscordButtonComponent => ({
            type: 2,
            style: 5,
            label: button.label,
            emoji: { name: button.emoji },
            url: button.url,
          }),
        ),
      },
    ];
  }
  return message;
}

/** Trims a string to a maximum length, adding an ellipsis if trimmed. */
function trimTo(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, Math.max(0, max - 1)) + "…";
}

/** Trims the total text of an embed to Discord's 6000 character limit. */
function trimEmbedText(embed: DiscordEmbed): DiscordEmbed {
  const fields = embed.fields ?? [];
  let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
  for (const field of fields) {
    total += field.name.length + field.value.length;
  }
  if (total <= 6000) return embed;

  const result: DiscordEmbed = { ...embed };
  if (result.title) result.title = trimTo(result.title, 256);
  if (result.description) result.description = trimTo(result.description, 4096);

  // Recalculate and trim fields if still over
  total = (result.title?.length ?? 0) + (result.description?.length ?? 0);
  const trimmedFields: DiscordField[] = [];
  for (const field of fields) {
    const name = trimTo(field.name, 256);
    let value = trimTo(field.value, 1024);
    if (total + name.length + value.length > 6000) {
      const remaining = Math.max(0, 6000 - total - name.length);
      value = trimTo(value, remaining);
    }
    trimmedFields.push({ name, value });
    total += name.length + value.length;
    if (total >= 6000) break;
  }
  result.fields = trimmedFields;
  return result;
}

/** Formats a vitals row as "label: before -> after". */
function formatVitalsRow(row: VitalsRow): string {
  const before = row.before ?? "unknown";
  const after = row.after ?? "unknown";
  return `${row.label}: ${before} -> ${after}`;
}

/** Builds the Discord message from the morning model. */
export function buildDiscordMessage(
  model: MorningModel,
  options: { headline?: string; reportUrl?: string; videoUrl?: string } = {},
): DiscordMessage {
  const { headline, reportUrl, videoUrl } = options;

  // Content: one short line
  const content = `Morning handover for ${model.patientName}`;

  // Embed title
  const title = trimTo(`Morning handover: ${model.patientName}`, 256);

  // Embed description: headline or summary
  let description = headline;
  if (!description) {
    const parts: string[] = [];
    if (model.admittedAt && model.dischargedAt) {
      parts.push(`Shift: ${model.admittedAt.slice(11, 16)}–${model.dischargedAt.slice(11, 16)} UTC`);
    }
    parts.push(`${model.treatments.length} merged, ${model.complications.filter((c) => c.kind === "rejected fix").length} rejected`);
    if (model.doctor.length > 0) parts.push(`${model.doctor.length} need a doctor`);
    description = parts.join(" | ");
  }
  description = trimTo(description, 4096);

  // Fields
  const fields: DiscordField[] = [];

  // Fixed: merged jobs with commit links
  if (model.treatments.length > 0) {
    const fixedLines = model.treatments.slice(0, 10).map((t) => {
      const link = t.commitLink ? `[${t.jobId}](${t.commitLink})` : t.jobId;
      return `${link}: ${t.title}`;
    });
    if (model.treatments.length > 10) {
      fixedLines.push(`and ${model.treatments.length - 10} more`);
    }
    fields.push({ name: "Fixed", value: trimTo(fixedLines.join("\n"), 1024) });
  } else {
    fields.push({ name: "Fixed", value: "None" });
  }

  // Did not work: rejected fixes and crashes
  const rejected = model.complications.filter((c) => c.kind === "rejected fix");
  const crashes = model.complications.filter((c) => c.kind === "crash");
  const didNotWorkLines: string[] = [];
  for (const c of rejected) {
    didNotWorkLines.push(`${c.job ?? "job"}: ${c.text}`);
  }
  for (const c of crashes) {
    didNotWorkLines.push(c.text);
  }
  if (didNotWorkLines.length > 0) {
    fields.push({ name: "Did not work", value: trimTo(didNotWorkLines.join("\n"), 1024) });
  } else {
    fields.push({ name: "Did not work", value: "Nothing" });
  }

  // Needs you: doctor items
  const needsYouLines = model.doctor.length > 0 ? model.doctor : ["Nothing"];
  fields.push({ name: "Needs you", value: trimTo(needsYouLines.join("\n"), 1024) });

  // Vitals: changed rows
  const changedVitals = model.vitalsRows.filter((r) => r.before !== r.after && r.before !== null && r.after !== null);
  const vitalsLines = changedVitals.length > 0
    ? changedVitals.map(formatVitalsRow)
    : ["No changes"];
  fields.push({ name: "Vitals", value: trimTo(vitalsLines.join("\n"), 1024) });

  // Limit to 25 fields
  const embed: DiscordEmbed = { title, description, fields: fields.slice(0, 25) };
  const trimmedEmbed = trimEmbedText(embed);

  // Add report URL to content if provided
  let finalContent = content;
  if (reportUrl) {
    finalContent = `${content} — ${reportUrl}`;
  }
  if (videoUrl && !reportUrl) {
    finalContent = `${content} — ${videoUrl}`;
  }

  return { content: finalContent, embeds: [trimmedEmbed] };
}

/** Result of posting to Discord. */
export interface PostDiscordResult {
  posted: boolean;
  mode: "bot" | "webhook" | "none";
  reason: string;
  messageId?: string;
}

/** Options for posting to Discord. */
export interface PostDiscordOptions {
  message: DiscordMessage;
  videoPath?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  readFile?: (p: string) => Promise<Uint8Array>;
}

const MAX_VIDEO_SIZE = 10 * 1024 * 1024; // 10 MB
const DISCORD_API_BASE = "https://discord.com/api/v10";

/** Posts the Discord message, optionally with a video attachment. */
export async function postDiscordMessage(
  options: PostDiscordOptions,
): Promise<PostDiscordResult> {
  const { message, videoPath, env = process.env, fetch: customFetch = fetch, readFile } = options;

  const botToken = env.DISCORD_BOT_TOKEN?.trim();
  const channelId = env.DISCORD_CHANNEL_ID?.trim();
  const webhookUrl = env.DISCORD_WEBHOOK_URL?.trim();

  // Determine mode
  let mode: "bot" | "webhook" | "none" = "none";
  let url = "";
  const headers: Record<string, string> = {};
  let isMultipart = false;
  let body: FormData | string | undefined;

  if (botToken && channelId) {
    mode = "bot";
    url = `${DISCORD_API_BASE}/channels/${channelId}/messages`;
    headers["Authorization"] = `Bot ${botToken}`;
  } else if (webhookUrl && webhookUrl.startsWith("https://discord.com/api/webhooks/")) {
    mode = "webhook";
    url = `${webhookUrl}?wait=true`;
    // Webhooks need the with_components query flag to send button components.
    if (message.components !== undefined && message.components.length > 0) {
      url += "&with_components=true";
    }
  } else {
    return { posted: false, mode: "none", reason: "no Discord settings" };
  }

  // Handle video attachment
  let attachVideo = false;
  let videoData: Uint8Array | undefined;
  if (videoPath && readFile) {
    try {
      videoData = await readFile(videoPath);
      if (videoData.length <= MAX_VIDEO_SIZE) {
        attachVideo = true;
      }
    } catch {
      // If we can't read the file, proceed without it
    }
  }

  // Build request
  if (attachVideo && videoData) {
    isMultipart = true;
    const form = new FormData();
    form.append("payload_json", JSON.stringify(message));
    const blob = new Blob([videoData as Uint8Array<ArrayBuffer>], { type: "video/mp4" });
    form.append("files[0]", blob, "handover.mp4");
    body = form;
  } else {
    body = JSON.stringify(message);
    headers["Content-Type"] = "application/json";
  }

  // Send with 429 retry
  let attempt = 0;
  while (true) {
    attempt++;
    const requestHeaders = { ...headers };
    // Don't set Content-Type for multipart — fetch sets it with boundary
    if (isMultipart) {
      delete requestHeaders["Content-Type"];
    }

    const response = await customFetch(url, {
      method: "POST",
      headers: requestHeaders,
      body,
    });

    if (response.ok) {
      const data = (await response.json()) as { id?: string };
      return { posted: true, mode, reason: "ok", messageId: data.id };
    }

    // Handle rate limit
    if (response.status === 429 && attempt === 1) {
      let retryAfter = 0;
      try {
        const data = (await response.json()) as { retry_after?: number };
        retryAfter = Math.min(data.retry_after ?? 0, 10) * 1000;
      } catch {}
      if (retryAfter > 0) {
        await new Promise((r) => setTimeout(r, retryAfter));
        continue;
      }
    }

    // Non-2xx response
    let reason = `HTTP ${response.status}`;
    try {
      const data = (await response.json()) as { message?: string; code?: number };
      if (data.message) reason += `: ${data.message}`;
    } catch {}
    return { posted: false, mode, reason };
  }
}
