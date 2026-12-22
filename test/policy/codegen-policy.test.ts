import { describe, expect, it } from "vitest";
import { checkCodegenPolicy, type CodegenPolicyInput } from "../../src/policy/codegen-policy.js";

const baseInput: CodegenPolicyInput = {
  changedFiles: [{ path: "lib/request.js", status: "modified" }],
  diff: `--- a/src/example.ts
+++ b/src/example.ts
@@ -1,3 +1,4 @@
 export function foo(): number {
   return 1;
 }
+export function bar(): number { return 2; }
`,
  commitMessage: "feat: add bar function",
  baseTrackedFiles: ["index.js", "package.json", "lib/request.js", "tests/request.test.js"],
  testCountsBefore: { passed: 10, failed: 0 },
  testCountsAfter: { passed: 11, failed: 0 },
};

describe("checkCodegenPolicy", () => {
  describe("allowed-paths", () => {
    it("passes for a tracked lib/ file", () => {
      const input = { ...baseInput, changedFiles: [{ path: "lib/request.js", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for a new file in a directory that held tracked files", () => {
      const input = { ...baseInput, changedFiles: [{ path: "tests/extra.test.js", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for package.json", () => {
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for tsconfig.json", () => {
      const input = { ...baseInput, changedFiles: [{ path: "tsconfig.json", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for vitest.config.ts", () => {
      const input = { ...baseInput, changedFiles: [{ path: "vitest.config.ts", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for a new root dot-file", () => {
      const input = { ...baseInput, changedFiles: [{ path: ".verify-install", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".verify-install");
    });

    it("fails for a new root dot-file even when LAZARUS_ALLOWED_PATHS would cover it", () => {
      const input = { ...baseInput, env: { LAZARUS_ALLOWED_PATHS: "." }, changedFiles: [{ path: ".verify-install", status: "added" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
    });

    it("fails for node_modules/", () => {
      const input = { ...baseInput, changedFiles: [{ path: "node_modules/left-pad/index.js", status: "added" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("node_modules/left-pad/index.js");
    });

    it("fails for paths containing ..", () => {
      const input = { ...baseInput, changedFiles: [{ path: "../escape.js", status: "added" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("..");
    });

    it("fails for .github/ even when tracked at the base", () => {
      const input = {
        ...baseInput,
        baseTrackedFiles: [...baseInput.baseTrackedFiles, ".github/workflows/ci.yml"],
        changedFiles: [{ path: ".github/workflows/ci.yml", status: "modified" }],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".github/workflows/ci.yml");
    });

    it("LAZARUS_ALLOWED_PATHS replaces the tracked-file rule when set", () => {
      const env = { LAZARUS_ALLOWED_PATHS: "docs/" };
      const inside = { ...baseInput, env, changedFiles: [{ path: "docs/UPGRADE.md", status: "modified" }] };
      expect(checkCodegenPolicy(inside).find((r) => r.rule === "allowed-paths")!.ok).toBe(true);
      const trackedButOutside = { ...baseInput, env, changedFiles: [{ path: "lib/request.js", status: "modified" }] };
      expect(checkCodegenPolicy(trackedButOutside).find((r) => r.rule === "allowed-paths")!.ok).toBe(false);
    });

    it("passes the Lazarus repo layout when its tracked list is given", () => {
      const input = {
        ...baseInput,
        baseTrackedFiles: ["package.json", "tsconfig.json", "vitest.config.ts", "src/policy/codegen-policy.ts", "test/policy/codegen-policy.test.ts"],
        changedFiles: [
          { path: "src/policy/codegen-policy.ts", status: "modified" },
          { path: "test/policy/codegen-policy.test.ts", status: "modified" },
        ],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for .github/ files", () => {
      const input = { ...baseInput, changedFiles: [{ path: ".github/workflows/ci.yml", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".github/workflows/ci.yml");
    });

    it("fails for tirion/ files", () => {
      const input = { ...baseInput, changedFiles: [{ path: "tirion/prompts/foo.md", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("tirion/prompts/foo.md");
    });

    it("fails for docs/ files", () => {
      const input = { ...baseInput, changedFiles: [{ path: "docs/UPGRADE.md", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("docs/UPGRADE.md");
    });

    it("fails for .gitignore", () => {
      const input = { ...baseInput, changedFiles: [{ path: ".gitignore", status: "modified" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".gitignore");
    });

    it("fails for workspace/ files", () => {
      const input = { ...baseInput, changedFiles: [{ path: "workspace/target/file.txt", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("workspace/target/file.txt");
    });

    it("fails for runs/ files", () => {
      const input = { ...baseInput, changedFiles: [{ path: "runs/state/night.json", status: "added" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("runs/state/night.json");
    });

    it("ignores .scannerwork leftovers the gate's scan left behind", () => {
      const input = {
        ...baseInput,
        changedFiles: [
          { path: "lib/oauth.js", status: "modified" },
          { path: ".scannerwork/.sonar_lock", status: "added" },
        ],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });

    it("ignores .scannerwork leftovers even when LAZARUS_ALLOWED_PATHS is set", () => {
      const input = {
        ...baseInput,
        env: { LAZARUS_ALLOWED_PATHS: "lib/" },
        changedFiles: [{ path: ".scannerwork/report-task.txt", status: "added" }],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "allowed-paths")!;
      expect(rule.ok).toBe(true);
    });
  });

  describe("no-suppression", () => {
    it("passes when no suppression patterns in added lines", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for NOSONAR", () => {
      const diff = `+const x = 1; // NOSONAR`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("NOSONAR");
    });

    it("fails for eslint-disable", () => {
      const diff = `+/* eslint-disable */`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("eslint-disable");
    });

    it("fails for @ts-ignore", () => {
      const diff = `+// @ts-ignore`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("@ts-ignore");
    });

    it("fails for @ts-expect-error", () => {
      const diff = `+// @ts-expect-error`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("@ts-expect-error");
    });

    it("fails for istanbul ignore", () => {
      const diff = `+/* istanbul ignore next */`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("istanbul ignore");
    });

    it("fails for v8 ignore", () => {
      const diff = `+/* v8 ignore next */`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("v8 ignore");
    });

    it("fails for // @coverage", () => {
      const diff = `+// @coverage`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("// @coverage");
    });

    it("only checks added lines, not removed lines", () => {
      const diff = `-// @ts-ignore\n+const x = 1;`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-suppression")!;
      expect(rule.ok).toBe(true);
    });
  });

  describe("no-exclusion", () => {
    it("passes when no exclusion keys added", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for exclude in tsconfig.json", () => {
      const diff = `+  "exclude": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "tsconfig.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("exclude");
      expect(rule.detail).toContain("tsconfig.json");
    });

    it("fails for exclusions in sonar-project.properties", () => {
      const diff = `+sonar.exclusions=**/foo.ts`;
      const input = { ...baseInput, changedFiles: [{ path: "sonar-project.properties", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("exclusions");
      expect(rule.detail).toContain("sonar-project.properties");
    });

    it("fails for coverage.exclude in vitest.config.ts", () => {
      const diff = `+  coverage: { exclude: ["foo"] }`;
      const input = { ...baseInput, changedFiles: [{ path: "vitest.config.ts", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("coverage.exclude");
      expect(rule.detail).toContain("vitest.config.ts");
    });

    it("only checks added lines in config files", () => {
      const diff = `-  "exclude": ["old"]\n+  "include": ["new"]`;
      const input = { ...baseInput, changedFiles: [{ path: "tsconfig.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(true);
    });

    it("ignores exclusion keys in non-config files", () => {
      const diff = `+const exclude = "foo";`;
      const input = { ...baseInput, changedFiles: [{ path: "src/config.ts", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for any sonar. property in sonar-project.properties", () => {
      const diff = `+sonar.projectKey=new-key`;
      const input = { ...baseInput, changedFiles: [{ path: "sonar-project.properties", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("sonar-project.properties");
      expect(rule.detail).toContain("sonar.");
    });

    it("fails for any sonar. property in .sonarcloud.properties", () => {
      const diff = `+sonar.exclusions=**/foo.ts`;
      const input = { ...baseInput, changedFiles: [{ path: ".sonarcloud.properties", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".sonarcloud.properties");
      expect(rule.detail).toContain("sonar.");
    });

    it("fails for exclude key in package.json", () => {
      const diff = `+  "exclude": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("package.json");
      expect(rule.detail).toContain("exclude");
    });

    it("fails for exclusions key in package.json", () => {
      const diff = `+  "exclusions": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("exclusions");
    });

    it("fails for ignore key in package.json", () => {
      const diff = `+  "ignore": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("ignore");
    });

    it("fails for coveragePathIgnorePatterns in package.json", () => {
      const diff = `+  "coveragePathIgnorePatterns": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("coveragePathIgnorePatterns");
    });

    it("fails for testPathIgnorePatterns in package.json", () => {
      const diff = `+  "testPathIgnorePatterns": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("testPathIgnorePatterns");
    });

    it("fails for skip key in package.json", () => {
      const diff = `+  "skip": true`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("skip");
    });

    it("fails for nyc config block in package.json", () => {
      const diff = `+  "nyc": {}`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("nyc");
    });

    it("fails for jest config block in package.json", () => {
      const diff = `+  "jest": {}`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("jest");
    });

    it("fails for standard config block in package.json", () => {
      const diff = `+  "standard": {}`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("standard");
    });

    it("fails for eslintConfig config block in package.json", () => {
      const diff = `+  "eslintConfig": {}`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("eslintConfig");
    });

    it("passes for nyc dependency version in package.json", () => {
      const diff = `+  "nyc": "^15.1.0",`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for standard dependency version in package.json", () => {
      const diff = `+  "standard": "~17.0.0"`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for nyc boolean value in package.json", () => {
      const diff = `+  "nyc": true`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("nyc");
    });

    it("fails for jest array value in package.json", () => {
      const diff = `+  "jest": ["x"]`;
      const input = { ...baseInput, changedFiles: [{ path: "package.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("jest");
    });

    it("fails for exclude in .nycrc", () => {
      const diff = `+exclude: ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: ".nycrc", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".nycrc");
      expect(rule.detail).toContain("exclude/ignore");
    });

    it("fails for exclude in .nycrc.json", () => {
      const diff = `+  "exclude": ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: ".nycrc.json", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".nycrc.json");
    });

    it("fails for exclude in .nycrc.yml", () => {
      const diff = `+exclude: ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: ".nycrc.yml", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".nycrc.yml");
    });

    it("fails for ignore in .eslintignore", () => {
      const diff = `+foo/*`;
      const input = { ...baseInput, changedFiles: [{ path: ".eslintignore", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".eslintignore");
    });

    it("fails for exclude in codecov.yml", () => {
      const diff = `+exclude: ["foo"]`;
      const input = { ...baseInput, changedFiles: [{ path: "codecov.yml", status: "modified" }], diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-exclusion")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("codecov.yml");
    });
  });

  describe("no-skipped-tests", () => {
    it("passes when no skipped test patterns and test count increases", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for it.skip", () => {
      const diff = `+it.skip("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("it.skip");
    });

    it("fails for describe.skip", () => {
      const diff = `+describe.skip("suite", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("describe.skip");
    });

    it("fails for test.skip", () => {
      const diff = `+test.skip("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("test.skip");
    });

    it("fails for .only", () => {
      const diff = `+it.only("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain(".only");
    });

    it("fails for xit(", () => {
      const diff = `+xit("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("xit(");
    });

    it("fails for xdescribe(", () => {
      const diff = `+xdescribe("suite", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("xdescribe(");
    });

    it("fails when test count drops", () => {
      const input = {
        ...baseInput,
        testCountsBefore: { passed: 10, failed: 0 },
        testCountsAfter: { passed: 8, failed: 0 },
      };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("dropped from 10 to 8");
    });

    it("passes when test count stays the same", () => {
      const input = {
        ...baseInput,
        testCountsBefore: { passed: 10, failed: 0 },
        testCountsAfter: { passed: 10, failed: 0 },
      };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(true);
    });

    it("handles null test counts", () => {
      const input = {
        ...baseInput,
        testCountsBefore: { passed: null, failed: null },
        testCountsAfter: { passed: 5, failed: 0 },
      };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for t.skip(", () => {
      const diff = `+t.skip("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("t.skip(");
    });

    it("fails for test.skip(", () => {
      const diff = `+test.skip("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("test.skip(");
    });

    it("fails for { skip: true }", () => {
      const diff = `+test("should work", { skip: true }, () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("{ skip: true }");
    });

    it("fails for skip: true", () => {
      const diff = `+test("should work", { skip: true })`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("skip: true");
    });

    it("fails for t.todo(", () => {
      const diff = `+t.todo("should work");`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("t.todo(");
    });

    it("fails for test.only(", () => {
      const diff = `+test.only("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("test.only(");
    });

    it("fails for tape.only(", () => {
      const diff = `+tape.only("should work", () => {});`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("tape.only(");
    });

    it("fails when test file under test/ is deleted", () => {
      const input = { ...baseInput, changedFiles: [{ path: "test/foo.test.ts", status: "deleted" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("Test file deleted");
      expect(rule.detail).toContain("test/foo.test.ts");
    });

    it("fails when test file under tests/ is deleted", () => {
      const input = { ...baseInput, changedFiles: [{ path: "tests/bar.test.ts", status: "deleted" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("Test file deleted");
      expect(rule.detail).toContain("tests/bar.test.ts");
    });

    it("passes when non-test file is deleted", () => {
      const input = { ...baseInput, changedFiles: [{ path: "src/foo.ts", status: "deleted" }] };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-skipped-tests")!;
      expect(rule.ok).toBe(true);
    });
  });

  describe("test-expectation-changed", () => {
    // The night-50546059890 J13 shape: a cleanup job swapped SHA-1 for
    // SHA-256 and rewrote the expected hashes so the suite still passed.
    const J13_DIFF = `diff --git a/tests/test-oauth.js b/tests/test-oauth.js
--- a/tests/test-oauth.js
+++ b/tests/test-oauth.js
@@ -14,7 +14,7 @@
     it("signs the request body", () => {
       const body = "payload";
-      const digest = createHash("sha1").update(body).digest("hex");
+      const digest = createHash("sha256").update(body).digest("hex");
       expect(digest).toBe("a94a8fe5ccb19ba61c4c0873d391e987982fbbd3");
     });
   });
`;

    const j13Input: CodegenPolicyInput = {
      ...baseInput,
      changedFiles: [
        { path: "lib/oauth.js", status: "modified" },
        { path: "tests/test-oauth.js", status: "modified" },
      ],
      diff: J13_DIFF,
      commitMessage: "tirion: fix 1 SonarQube vulnerability in lib/oauth.js",
      jobConcern: "smells",
    };

    it("rejects a smells job that changes an expected value in a test file", () => {
      const rule = checkCodegenPolicy(j13Input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("tests/test-oauth.js");
      expect(`policy:${rule.rule}: ${rule.detail}`).toBe("policy:test-expectation-changed: tests/test-oauth.js");
    });

    it("rejects a bugs job that changes an expected value in a test file", () => {
      const input = { ...j13Input, jobConcern: "bugs" as const };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("tests/test-oauth.js");
    });

    it("passes the same job when it only adds new test lines", () => {
      const diff = `--- a/lib/oauth.js
+++ b/lib/oauth.js
@@ -14,6 +14,7 @@
 function sign(body) {
   const body2 = body;
+  const marker = "sha256";
   return createHash("sha256").update(body).digest("hex");
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        changedFiles: [
          { path: "lib/oauth.js", status: "modified" },
          { path: "tests/test-oauth.js", status: "modified" },
        ],
        diff,
        commitMessage: "tirion: add a sha256 signing test",
        jobConcern: "smells",
      };
      const result = checkCodegenPolicy(input);
      expect(result.find((r) => r.rule === "test-expectation-changed")!.ok).toBe(true);
      expect(result.every((r) => r.ok)).toBe(true);
    });

    it("keeps today's result for a security job that changes a test line", () => {
      const input = { ...j13Input, jobConcern: "security" as const };
      const result = checkCodegenPolicy(input);
      expect(result.find((r) => r.rule === "test-expectation-changed")!.ok).toBe(true);
      expect(result.every((r) => r.ok)).toBe(true);
    });

    it("passes when the job concern is not given", () => {
      const input = { ...j13Input, jobConcern: undefined };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(true);
    });

    it("passes a smells job that only removes lines outside test files", () => {
      const diff = `--- a/lib/oauth.js
+++ b/lib/oauth.js
@@ -14,7 +14,6 @@
 function sign(body) {
-  const legacy = true;
   return createHash("sha256").update(body).digest("hex");
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        changedFiles: [{ path: "lib/oauth.js", status: "modified" }],
        diff,
        jobConcern: "smells",
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(true);
    });

    it("rejects a smells job that changes a *.spec.js test file", () => {
      const diff = `--- a/src/oauth.spec.js
+++ b/src/oauth.spec.js
@@ -3,7 +3,7 @@
-    expect(digest).toBe("old");
+    expect(digest).toBe("new");
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        changedFiles: [{ path: "src/oauth.spec.js", status: "modified" }],
        diff,
        jobConcern: "smells",
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("src/oauth.spec.js");
    });

    it("rejects a smells job that changes a test under LAZARUS_SONAR_TESTS", () => {
      const diff = `--- a/it/test-oauth.js
+++ b/it/test-oauth.js
@@ -3,7 +3,7 @@
-    expect(digest).toBe("old");
+    expect(digest).toBe("new");
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        env: { LAZARUS_SONAR_TESTS: "it" },
        changedFiles: [{ path: "it/test-oauth.js", status: "modified" }],
        diff,
        jobConcern: "smells",
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("it/test-oauth.js");
    });

    it("rejects a smells job that changes a test file nested under another directory", () => {
      const diff = `--- a/packages/api/tests/test-oauth.js
+++ b/packages/api/tests/test-oauth.js
@@ -3,7 +3,7 @@
-    expect(digest).toBe("old");
+    expect(digest).toBe("new");
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        changedFiles: [{ path: "packages/api/tests/test-oauth.js", status: "modified" }],
        diff,
        jobConcern: "smells",
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("packages/api/tests/test-oauth.js");
    });

    it("rejects a smells job that deletes a test file", () => {
      const diff = `--- a/tests/test-oauth.js
+++ /dev/null
@@ -1,5 +0,0 @@
-const crypto = require("crypto");
-it("signs the request body", () => {});
`;
      const input: CodegenPolicyInput = {
        ...baseInput,
        changedFiles: [{ path: "tests/test-oauth.js", status: "deleted" }],
        diff,
        jobConcern: "smells",
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "test-expectation-changed")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toBe("tests/test-oauth.js");
    });
  });

  describe("no-secrets", () => {
    // Tokens are built by joining strings so no real-looking token ever
    // appears literally in this file.
    const NVIDIA_TOKEN = "nvapi" + "-" + "abc123def456";
    const GITHUB_TOKEN = "ghp" + "_" + "abc123def456";
    const GITHUB_PAT = "github_pat" + "_" + "abc123def456";
    const AWS_KEY = "AKIA" + "ABCDEF1234567890";
    const secretTail = "abc123def456";

    const headerDiff = (path: string, lines: string[]): string =>
      `--- a/${path}\n+++ b/${path}\n${lines.join("\n")}\n`;

    it("passes when no secret patterns", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("No secret patterns found");
    });

    it("fails for nvapi-", () => {
      const diff = `+const key = "${NVIDIA_TOKEN}";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("nvapi-");
      expect(rule.detail).not.toContain(secretTail);
    });

    it("fails for ghp_", () => {
      const diff = `+const token = "${GITHUB_TOKEN}";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("ghp_");
      expect(rule.detail).not.toContain(secretTail);
    });

    it("fails for github_pat_", () => {
      const diff = `+const token = "${GITHUB_PAT}";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("github_pat_");
      expect(rule.detail).not.toContain(secretTail);
    });

    it("fails for AKIA", () => {
      const diff = `+const key = "${AWS_KEY}";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("AKIA");
      expect(rule.detail).not.toContain("ABCDEF1234567890");
    });

    it("shows the pattern and the file but never the line for a token", () => {
      const diff = headerDiff("lib/client.js", [`+const key = "${GITHUB_TOKEN}";`]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "lib/client.js", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("ghp_");
      expect(rule.detail).toContain("lib/client.js");
      expect(rule.detail).not.toContain(secretTail);
    });

    it("rejects a token in a test file too", () => {
      const diff = headerDiff("test/policy/fixture.test.ts", [`+const key = "${AWS_KEY}";`]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "test/policy/fixture.test.ts", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("AKIA");
      expect(rule.detail).toContain("test/policy/fixture.test.ts");
      expect(rule.detail).not.toContain("ABCDEF1234567890");
    });

    it("fails for -----BEGIN", () => {
      const diff = `+const pem = "-----BEGIN PRIVATE KEY-----";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("-----BEGIN");
      expect(rule.detail).toContain("unknown file");
    });

    it("only checks added lines", () => {
      const diff = `-const key = "${GITHUB_TOKEN}";\n+const key = "new-key";`;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
    });

    it("passes for PEM headers that are public by nature", () => {
      const labels = ["CERTIFICATE", "TRUSTED CERTIFICATE", "CERTIFICATE REQUEST", "NEW CERTIFICATE REQUEST", "X509 CRL", "PUBLIC KEY"];
      for (const label of labels) {
        const diff = headerDiff("tests/ssl/ca/server.crt", [`+-----BEGIN ${label}-----`]);
        const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/server.crt", status: "modified" }] };
        const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
        expect(rule.ok).toBe(true);
        expect(rule.detail).toBe("No secret patterns found");
      }
    });

    it("rejects a replaced private key in a non-test file", () => {
      const diff = headerDiff("src/tls/server.key", ["- -----BEGIN RSA PRIVATE KEY-----", "+-----BEGIN OPENSSH PRIVATE KEY-----"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/server.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/server.key");
      expect(rule.detail).toContain("-----BEGIN");
    });

    it("rejects an unknown PEM label", () => {
      const diff = headerDiff("src/tls/mystery.pem", ["+-----BEGIN MYSTERY LABEL-----"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/mystery.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/mystery.pem");
    });

    it("rejects a -----BEGIN line without a proper header", () => {
      const diff = headerDiff("src/tls/broken.pem", ['+const s = "-----BEGIN";']);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/broken.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
    });

    it("rejects a new key file even under tests/", () => {
      const diff = `--- /dev/null\n+++ b/test/fixtures/brand-new.key\n+-----BEGIN PRIVATE KEY-----\n`;
      const input = { ...baseInput, diff, changedFiles: [{ path: "test/fixtures/brand-new.key", status: "added" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("test/fixtures/brand-new.key");
    });

    it("rejects a key in a test file that changedFiles marks added even with an old side", () => {
      const diff = headerDiff("tests/ssl/ca/client.key", ["- -----BEGIN RSA PRIVATE KEY-----", "+-----BEGIN EC PRIVATE KEY-----"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/client.key", status: "added" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
    });

    it("rejects a key added to a test file that had none", () => {
      const diff = headerDiff("tests/ssl/ca/client.key", ["+-----BEGIN PRIVATE KEY-----"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/client.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("tests/ssl/ca/client.key");
    });

    it("passes when a published fixture key is replaced in a test file", () => {
      const diff = headerDiff("tests/ssl/ca/client.key", ["- -----BEGIN RSA PRIVATE KEY-----", "+-----BEGIN OPENSSH PRIVATE KEY-----"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/client.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("Replaced fixture keys in tests/ssl/ca/client.key");
    });

    it("names each file once when one file replaces several fixture keys", () => {
      const diff = headerDiff("tests/ssl/ca/client.key", [
        "- -----BEGIN RSA PRIVATE KEY-----",
        "+-----BEGIN OPENSSH PRIVATE KEY-----",
        "+-----BEGIN EC PRIVATE KEY-----",
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/client.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("Replaced fixture keys in tests/ssl/ca/client.key");
    });

    it("names both files when two test files replace fixture keys", () => {
      const diff = `--- a/tests/ssl/ca/client.key\n+++ b/tests/ssl/ca/client.key\n- -----BEGIN RSA PRIVATE KEY-----\n+-----BEGIN OPENSSH PRIVATE KEY-----\n--- a/tests/ssl/ca/server.key\n+++ b/tests/ssl/ca/server.key\n- -----BEGIN RSA PRIVATE KEY-----\n+-----BEGIN EC PRIVATE KEY-----\n`;
      const input = {
        ...baseInput,
        diff,
        changedFiles: [
          { path: "tests/ssl/ca/client.key", status: "modified" },
          { path: "tests/ssl/ca/server.key", status: "modified" },
        ],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("Replaced fixture keys in tests/ssl/ca/client.key, tests/ssl/ca/server.key");
    });

    it("never applies the fixture exception to a diff without file headers", () => {
      const diff = `- -----BEGIN RSA PRIVATE KEY-----\n+-----BEGIN OPENSSH PRIVATE KEY-----\n`;
      const input = { ...baseInput, diff };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("unknown file");
      expect(rule.detail).toContain("-----BEGIN");
    });

    it("passes when a job only deletes a fixture key file", () => {
      const diff = `--- a/tests/ssl/ca/old.key\n+++ /dev/null\n- -----BEGIN RSA PRIVATE KEY-----\n`;
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/old.key", status: "deleted" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
    });

    it("rejects a line carrying a public header followed by a private one", () => {
      const diff = headerDiff("src/tls/bundle.pem", [
        "+-----BEGIN CERTIFICATE-----MIIB-----BEGIN PRIVATE KEY-----",
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/bundle.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/bundle.pem");
      expect(rule.detail).toContain("-----BEGIN PRIVATE KEY-----");
    });

    it("rejects a line carrying a private header followed by a public one", () => {
      const diff = headerDiff("src/tls/bundle.pem", [
        "+-----BEGIN PRIVATE KEY-----MIIB-----BEGIN CERTIFICATE-----",
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/bundle.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("-----BEGIN PRIVATE KEY-----");
    });

    it("passes a line carrying only public PEM headers", () => {
      const diff = headerDiff("src/tls/bundle.pem", [
        "+-----BEGIN CERTIFICATE-----MIIB-----BEGIN PUBLIC KEY-----",
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/bundle.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("No secret patterns found");
    });

    it("never prints the body of a one-line PEM key in the detail", () => {
      const keyBody = "MIIEowIBAAKCAQEA1234567890abcdef";
      const diff = headerDiff("src/tls/one-line.key", [
        `+-----BEGIN PRIVATE KEY-----${keyBody}-----END PRIVATE KEY-----`,
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/one-line.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("-----BEGIN PRIVATE KEY-----");
      expect(rule.detail).not.toContain(keyBody);
    });

    it("cuts the printed PEM header to 60 characters", () => {
      const longLabel = "L".repeat(70);
      const diff = headerDiff("src/tls/long.pem", [`+-----BEGIN ${longLabel}-----`]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/long.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("-----BEGIN " + "L".repeat(49));
      expect(rule.detail).not.toContain("L".repeat(50));
    });

    it("rejects a PEM header that never closes", () => {
      const diff = headerDiff("src/tls/unclosed.pem", ["+-----BEGIN PRIVATE KEY"]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/unclosed.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/unclosed.pem");
    });

    it("does not treat a removed public PEM header as a published key", () => {
      const diff = headerDiff("tests/ssl/ca/client.key", [
        "- -----BEGIN CERTIFICATE-----",
        "+-----BEGIN EC PRIVATE KEY-----",
      ]);
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/ca/client.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("tests/ssl/ca/client.key");
    });

    it("treats a fake file header inside a hunk as an added line", () => {
      const diff = [
        "diff --git a/src/tls/first.pem b/src/tls/first.pem",
        "--- a/src/tls/first.pem",
        "+++ b/src/tls/first.pem",
        "@@ -1,2 +1,3 @@",
        "+-----BEGIN PRIVATE KEY-----",
        "+++ b/tests/ssl/a.key",
      ].join("\n");
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/first.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/first.pem");
      expect(rule.detail).not.toContain("tests/ssl/a.key");
    });

    it("treats a fake old-side header inside a hunk as a removed line", () => {
      const diff = [
        "diff --git a/src/tls/two.key b/src/tls/two.key",
        "--- a/src/tls/two.key",
        "+++ b/src/tls/two.key",
        "@@ -2,3 +2,4 @@",
        "- --- a/fake/key",
        "+-----BEGIN PRIVATE KEY-----",
      ].join("\n");
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/two.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/two.key");
      expect(rule.detail).not.toContain("fake/key");
    });

    it("starts a new file at a header pair inside a hunk when no diff --git is present", () => {
      const diff = [
        "--- a/src/tls/x.pem",
        "+++ b/src/tls/x.pem",
        "@@ -1 +1 @@",
        "+const note = \"one\";",
        "--- a/tests/ssl/a.key",
        "+++ b/tests/ssl/a.key",
        "@@ -1 +1 @@",
        "- -----BEGIN RSA PRIVATE KEY-----",
        "+-----BEGIN EC PRIVATE KEY-----",
      ].join("\n");
      const input = {
        ...baseInput,
        diff,
        changedFiles: [
          { path: "src/tls/x.pem", status: "modified" },
          { path: "tests/ssl/a.key", status: "modified" },
        ],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("Replaced fixture keys in tests/ssl/a.key");
    });

    it("reads a real two-file git diff with hunks by structure", () => {
      const diff = [
        "diff --git a/src/tls/one.pem b/src/tls/one.pem",
        "index 1111111..2222222 100644",
        "--- a/src/tls/one.pem",
        "+++ b/src/tls/one.pem",
        "@@ -1,2 +1,3 @@",
        " context one",
        "+const note = \"certs live here\";",
        " context two",
        "diff --git a/tests/ssl/a.key b/tests/ssl/a.key",
        "--- a/tests/ssl/a.key",
        "+++ b/tests/ssl/a.key",
        "@@ -1 +1 @@",
        "- -----BEGIN RSA PRIVATE KEY-----",
        "+-----BEGIN EC PRIVATE KEY-----",
      ].join("\n");
      const input = {
        ...baseInput,
        diff,
        changedFiles: [
          { path: "src/tls/one.pem", status: "modified" },
          { path: "tests/ssl/a.key", status: "modified" },
        ],
      };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(true);
      expect(rule.detail).toBe("Replaced fixture keys in tests/ssl/a.key");
    });

    it("reads content before any header as an unknown file when hunks are present", () => {
      const diff = `- -----BEGIN RSA PRIVATE KEY-----\n+-----BEGIN OPENSSH PRIVATE KEY-----\n@@ -1 +1 @@\n`;
      const input = { ...baseInput, diff };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("unknown file");
    });

    it("reads a lone new-side header before any hunk as its own file", () => {
      const diff = `+++ b/src/tls/lonely.pem\n@@ -1 +1 @@\n+-----BEGIN PRIVATE KEY-----\n`;
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/lonely.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/lonely.pem");
    });

    it("keeps reading a deletion header the old way when no hunk follows the pair", () => {
      const diff = `--- a/tests/ssl/a.key\n+++ /dev/null\n+-----BEGIN PRIVATE KEY-----\n@@ -1 +1 @@\n`;
      const input = { ...baseInput, diff, changedFiles: [{ path: "tests/ssl/a.key", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("tests/ssl/a.key");
    });

    it("reads a header pair not followed by a hunk as headers before any hunk", () => {
      const diff = `--- a/src/tls/odd.pem\n+++ b/src/tls/odd.pem\n+-----BEGIN PRIVATE KEY-----\n@@ -1 +1 @@\n`;
      const input = { ...baseInput, diff, changedFiles: [{ path: "src/tls/odd.pem", status: "modified" }] };
      const rule = checkCodegenPolicy(input).find((r) => r.rule === "no-secrets")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("src/tls/odd.pem");
    });
  });

  describe("no-attribution", () => {
    it("passes when no attribution patterns", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-attribution")!;
      expect(rule.ok).toBe(true);
    });

    it("fails for Co-Authored-By", () => {
      const input = { ...baseInput, commitMessage: "feat: add foo\n\nCo-Authored-By: Bot <bot@example.com>" };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-attribution")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("Co-Authored-By");
    });

    it("fails for Generated with", () => {
      const input = { ...baseInput, commitMessage: "Generated with AI" };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-attribution")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("Generated with");
    });

    it("fails for Claude", () => {
      const input = { ...baseInput, commitMessage: "Claude helped with this" };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "no-attribution")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("Claude");
    });
  });

  describe("diff-budget", () => {
    it("passes when diff is within budget", () => {
      const input = { ...baseInput };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "diff-budget")!;
      expect(rule.ok).toBe(true);
    });

    it("fails when diff exceeds 400 lines", () => {
      const lines = Array.from({ length: 401 }, (_, i) => `+line ${i}`).join("\n");
      const diff = lines;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "diff-budget")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("401");
      expect(rule.detail).toContain("400");
    });

    it("counts both added and removed lines", () => {
      const lines = Array.from({ length: 200 }, (_, i) => `+added ${i}`).join("\n") + "\n" +
                    Array.from({ length: 201 }, (_, i) => `-removed ${i}`).join("\n");
      const diff = lines;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "diff-budget")!;
      expect(rule.ok).toBe(false);
      expect(rule.detail).toContain("401");
    });

    it("passes at exactly 400 lines", () => {
      const lines = Array.from({ length: 400 }, (_, i) => `+line ${i}`).join("\n");
      const diff = lines;
      const input = { ...baseInput, diff };
      const result = checkCodegenPolicy(input);
      const rule = result.find((r) => r.rule === "diff-budget")!;
      expect(rule.ok).toBe(true);
    });
  });

  describe("all rules together", () => {
    it("returns all 8 rules", () => {
      const result = checkCodegenPolicy(baseInput);
      expect(result).toHaveLength(8);
      const rules = result.map((r) => r.rule).sort();
      expect(rules).toEqual([
        "allowed-paths",
        "diff-budget",
        "no-attribution",
        "no-exclusion",
        "no-secrets",
        "no-skipped-tests",
        "no-suppression",
        "test-expectation-changed",
      ]);
    });

    it("fails multiple rules at once", () => {
      const diff = `+const x = 1; // NOSONAR\n+it.skip("test", () => {});`;
      const input = {
        ...baseInput,
        diff,
        commitMessage: "Co-Authored-By: Bot",
        changedFiles: [{ path: ".github/workflows/ci.yml", status: "added" }],
      };
      const result = checkCodegenPolicy(input);
      const failed = result.filter((r) => !r.ok).map((r) => r.rule).sort();
      expect(failed).toEqual([
        "allowed-paths",
        "no-attribution",
        "no-skipped-tests",
        "no-suppression",
      ]);
    });
  });
});