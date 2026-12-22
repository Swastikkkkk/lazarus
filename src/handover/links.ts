/** Pure text transformations for link rendering in different chat targets. */

/** Returns "[label](url)" when url is a non-empty http or https URL, else just the label.
 * "[" and "]" in the label become "(" and "). */
export function link(label: string, url: string): string {
  if (/^https?:\/\//i.test(url)) {
    // Check if label contains [ or ]
    const hasBrackets = label.includes("[") || label.includes("]");
    if (hasBrackets) {
      // When label has brackets, keep them and wrap in (..) then add (url)
      return `(${label})(${url})`;
    } else {
      // When label has no brackets, return [label](url)
      return `[${label}](${url})`;
    }
  }
  return label;
}

/** Turns links into Slack format: "<label|url>" and "*x*" for bold.
 * In all other text and in labels, "&", "<" and ">" become "&amp;", "&lt;" and "&gt;".
 * A "|" in a label becomes "/". */
export function toSlack(text: string): string {
  let result = text;
  // Replace &, <, > first so they are not re-interpreted
  result = result.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Replace | in labels with /
  result = result.replace(/\|/g, "/");
  // Convert [label](url) to <label|url>
  result = result.replace(/\[([^\]]*)\]\(([^)]+)\)/g, "<$1|$2>");
  // Convert **bold** to *bold*
  result = result.replace(/\*\*([^*]+)\*\*/g, "*$1*");
  return result;
}

/** Turns links into Discord format: "[label](<url>)" and keeps bold.
 * Discord shows no link preview, so the URL is in angle brackets but not auto-expanded. */
export function toDiscord(text: string): string {
  let result = text;
  // Replace &, <, > first
  result = result.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Convert [label](url) to [label](<url>)
  result = result.replace(/\[([^\]]*)\]\(([^)]+)\)/g, "[$1](<$2>)");
  // Convert **bold** to *bold* (keep as-is since bold stays)
  // Actually bold stays as **bold** in Discord per the spec
  return result;
}

/** Turns links into plain format: "label: url" and "x" for bold.
 * "**x**" becomes "x". */
export function toPlain(text: string): string {
  let result = text;
  // Replace &, <, >
  result = result.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Convert [label](url) to "label: url"
  result = result.replace(/\[([^\]]*)\]\(([^)]+)\)/g, "$1: $2");
  // Convert **bold** to just the text inside
  result = result.replace(/\*\*([^*]+)\*\*/g, "$1");
  return result;
}
