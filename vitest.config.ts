import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**"],
      thresholds: {
        lines: 80,
        // The Night Nurse is pure logic with fixtures for every file read:
        // its own bar is higher than the repo's.
        "src/nurse/**": {
          lines: 85,
        },
        // The agent Planner orders jobs behind a fake runner in tests; its
        // branch coverage has its own bar because the fallback paths are the
        // safety net of the night.
        "src/agents/planner-agent.ts": {
          lines: 90,
          branches: 90,
        },
      },
    },
  },
});
