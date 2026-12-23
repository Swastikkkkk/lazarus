/** Pure text transformations for link rendering in different chat targets. */

type TextPart = { kind: "text"; text: string };
type LinkPart = { kind: "link"; label: string; url: string };
type Part = TextPart | LinkPart;

/** Returns "[label](url)" when the url is an http or https URL, else just the label.
 * "[" and "]" in the label become "(" and ")". ")" and spaces in the url are
 * percent-encoded so the link never ends early. */
export function link(label: string, url: string | undefined): string {
  if (url === undefined || !/^https?:\/\//i.test(url)) return label;
  const safeLabel = label.replaceAll("[", "(").replaceAll("]", ")");
  const safeUrl = url.replaceAll(")", "%29").replaceAll(" ", "%20");
  return `[${safeLabel}](${safeUrl})`;
}

/** Splits text into text and link parts. A "[label](url)" only becomes a link
 * part when the url starts with http:// or https://; everything else stays text.
 * The url ends at the first ")" after "](", so ")" inside the label is safe. */
function splitLinks(text: string): Part[] {
  const parts: Part[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("[", i);
    if (open < 0) {
      plain += text.slice(i);
      break;
    }
    const close = text.indexOf("]", open + 1);
    const urlEnd =
      close >= 0 && text[close + 1] === "(" ? text.indexOf(")", close + 2) : -1;
    const url = urlEnd >= 0 ? text.slice(close + 2, urlEnd) : undefined;
    if (url === undefined || !/^https?:\/\//i.test(url)) {
      plain += text.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    plain += text.slice(i, open);
    if (plain !== "") {
      parts.push({ kind: "text", text: plain });
      plain = "";
    }
    parts.push({ kind: "link", label: text.slice(open + 1, close), url });
    i = urlEnd + 1;
  }
  if (plain !== "") parts.push({ kind: "text", text: plain });
  return parts;
}

/** Turns markdown links into Slack format: "<url|label>". In text and labels,
 * "&", "<" and ">" become "&amp;", "&lt;" and "&gt;"; a "|" inside a label
 * becomes "/" and "**bold**" becomes "*bold*". */
export function toSlack(text: string): string {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  let out = "";
  for (const part of splitLinks(escaped)) {
    if (part.kind === "link") {
      out += `<${part.url}|${part.label.replaceAll("|", "/")}>`;
    } else {
      out += part.text;
    }
  }
  return out.replace(/\*\*([^*]+)\*\*/g, "*$1*");
}

/** Turns markdown links into Discord format: "[label](<url>)". No escaping. */
export function toDiscord(text: string): string {
  let out = "";
  for (const part of splitLinks(text)) {
    if (part.kind === "link") {
      out += `[${part.label}](<${part.url}>)`;
    } else {
      out += part.text;
    }
  }
  return out;
}

/** Turns markdown links into "label: url" and drops the "**" bold markers.
 * No escaping. */
export function toPlain(text: string): string {
  let out = "";
  for (const part of splitLinks(text)) {
    if (part.kind === "link") {
      out += `${part.label}: ${part.url}`;
    } else {
      out += part.text;
    }
  }
  return out.replace(/\*\*([^*]+)\*\*/g, "$1");
}

/** Returns the url without its trailing "/" characters, walking back from
 * the end with a loop, no regular expression: "https://a.b/" and
 * "https://a.b///" become "https://a.b", "" stays "" and "///" becomes "". */
export function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
}