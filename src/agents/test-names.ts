/**
 * Tape 5 renamed tape's default assertion messages, so the same failing test
can carry an old or a new message depending on when the run happened. On the
night of Dec 22 the tape upgrade was rejected for "35 new failing tests"
although 34 of them were the old failures under new names: the baseline and
the current run spoke two dialects of the same assertion.
 *
 * canonicalTestName rewrites the renamed assertions to their current wording,
 * so the Verifier can compare a run against a baseline taken before the
 * upgrade. Only the assertion after the last " > " is ever touched, and only
 * when it is one of the known messages.
 */

/** The assertion messages tape 5 renamed, mapped to the wording tape 5 prints. */
const RENAMED_ASSERTIONS: ReadonlyMap<string, string> = new Map([
  ["should be strictly equal", "should be equal"],
  ["should not be strictly equal", "should not be equal"],
  ["should be deeply equivalent", "should be equivalent"],
  ["should be loosely deeply equivalent", "should be equivalent"],
  ["should not be deeply equivalent", "should not be equivalent"],
  ["should not be loosely deeply equivalent", "should not be equivalent"],
  ["should be loosely equal", "should be equal"],
  ["should not be loosely equal", "should not be equal"],
]);

/** The prefix tape prints before a renamed assertion when end() was called twice. */
const END_CALLED_PREFIX = ".end() already called: ";

/** The separator between a test's header and its assertion in a parsed name. */
const NAME_SEPARATOR = " > ";

/**
 * The canonical form of one parsed failing-test name: the assertion after the
 * last " > " rewritten to tape 5's wording when it is a renamed message, the
 * header and every other name left exactly as they are.
 */
export function canonicalTestName(name: string): string {
  const separatorIndex = name.lastIndexOf(NAME_SEPARATOR);
  const header = separatorIndex === -1 ? "" : name.slice(0, separatorIndex);
  const assertion = separatorIndex === -1 ? name : name.slice(separatorIndex + NAME_SEPARATOR.length);
  const canonical = canonicalAssertion(assertion);
  if (canonical === null) {
    return name;
  }
  return header === "" ? canonical : `${header}${NAME_SEPARATOR}${canonical}`;
}

/**
 * The rewritten assertion, or null when the assertion is not a renamed tape
 * message: it may be the message exactly, or end with ".end() already called: "
 * plus the message.
 */
function canonicalAssertion(assertion: string): string | null {
  const direct = RENAMED_ASSERTIONS.get(assertion);
  if (direct !== undefined) {
    return direct;
  }
  for (const [oldMessage, newMessage] of RENAMED_ASSERTIONS) {
    const suffix = `${END_CALLED_PREFIX}${oldMessage}`;
    if (assertion.endsWith(suffix)) {
      return `${assertion.slice(0, assertion.length - suffix.length)}${END_CALLED_PREFIX}${newMessage}`;
    }
  }
  return null;
}
