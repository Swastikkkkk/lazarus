import { describe, expect, it } from "vitest";
import { tracedCall } from "../src/tracing.js";

describe("tracedCall", () => {
  it("runs the call and reports the trace id of its traced span", async () => {
    const result = await tracedCall("unit.call", async () => 42);
    expect(result.value).toBe(42);
    expect(result.traceId).toMatch(/^trace_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("gives every call its own trace id", async () => {
    const first = await tracedCall("unit.call", async () => "a");
    const second = await tracedCall("unit.call", async () => "b");
    expect(first.value).toBe("a");
    expect(second.value).toBe("b");
    expect(first.traceId).not.toBe(second.traceId);
  });

  it("passes the call's own error through", async () => {
    await expect(
      tracedCall("unit.call", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});
