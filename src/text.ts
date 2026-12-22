/**
 * Small text helpers shared across the night crew.
 *
 * trimTrailing removes trailing characters with a plain loop, so no regular
 * expression with backtracking is involved (SonarQube S8786).
 */

/**
 * Removes every character listed in `characters` found at the end of `text`,
 * stopping at the first character that is not in the list. The rest of the
 * string is returned unchanged; an empty `characters` leaves the text as is.
 */
export function trimTrailing(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1])) {
    end -= 1;
  }
  return text.slice(0, end);
}
