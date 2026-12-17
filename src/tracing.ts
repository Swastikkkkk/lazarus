/**
 * Tracing for the night's Omega agent calls.
 *
 * The Planner's agent run, the Surgeon's Tirion session and the Gate's Sonar
 * poll each run under Omega's `traced`, so every call records one span and
 * produces a trace id the night logs with the step's event and stores in the
 * step's checkpoint detail. Omega's `traced` records to the sink the program
 * set and runs the function as it is when none is set; this seam gives each
 * traced call its own capturing sink via `withTraceSink`, so every traced call
 * yields its trace id even when the night set no program sink. Tests replace
 * this module's traced with a fake that returns fixed ids.
 */

import { traced, withTraceSink } from "@future-agi/omega-sdk";
import type { TraceEvent, TraceSink } from "@future-agi/omega-core";

/** One traced call's outcome: the call's own result and the trace id of its span. */
export interface TracedResult<T> {
  readonly value: T;
  /** The trace id the traced span recorded; null when tracing recorded no span. */
  readonly traceId: string | null;
}

/**
 * Runs `fn` under Omega's `traced` — one span named `name` — and reports the
 * trace id that span carried. The call's own result, rejection or throw is
 * fn's own: tracing never changes what the caller receives.
 */
export async function tracedCall<T>(name: string, fn: () => Promise<T>): Promise<TracedResult<T>> {
  const events: TraceEvent[] = [];
  const sink: TraceSink = {
    record(event: TraceEvent): void {
      events.push(event);
    },
  };
  const value = await withTraceSink(sink, traced(fn, { name }));
  const traceId = events.find((event) => event.traceId !== "")?.traceId;
  return { value, traceId: traceId ?? null };
}
