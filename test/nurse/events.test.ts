/**
 * Unit tests for the night log's readers: the restart gap total the morning
 * report shows as "Time down between restarts". Fixtures only, no files.
 */

import { describe, expect, it } from "vitest";
import { parseNightEvents, restartsDownSeconds } from "../../src/nurse/events.js";
import { line } from "./fixtures.js";

function events(...lines: string[]) {
  return parseNightEvents(lines.join("\n"));
}

describe("restartsDownSeconds", () => {
  it("sums the seconds every restart stated", () => {
    const parsed = events(
      line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
      line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 900 } }),
      line("2026-12-22T21:20:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 300 } }),
    );
    expect(restartsDownSeconds(parsed)).toBe(1200);
  });

  it("answers null when a restart stated no seconds", () => {
    const parsed = events(
      line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
      line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { message: "resumed" } }),
    );
    expect(restartsDownSeconds(parsed)).toBeNull();
  });

  it("sums only the restarts that stated seconds", () => {
    const parsed = events(
      line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
      line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 900 } }),
      line("2026-12-22T21:20:00.000Z", "night", "night.resumed", { detail: { message: "resumed" } }),
    );
    expect(restartsDownSeconds(parsed)).toBe(900);
  });

  it("answers null when the night never resumed", () => {
    const parsed = events(
      line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
      line("2026-12-22T21:25:00.000Z", "night", "night.finished", { detail: { reason: "plan_complete" } }),
    );
    expect(restartsDownSeconds(parsed)).toBeNull();
    expect(restartsDownSeconds([])).toBeNull();
  });

  it("counts no other event's seconds and skips unreadable ones", () => {
    const parsed = events(
      line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1", sinceLastEventSeconds: 500 } }),
      line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: "900" } }),
      line("2026-12-22T21:20:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 60 } }),
    );
    expect(restartsDownSeconds(parsed)).toBe(60);
  });
});