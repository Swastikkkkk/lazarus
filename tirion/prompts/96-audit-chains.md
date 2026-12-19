Prompt 94 added the right plan cases, but the data they run on is wrong, so the key case never fires. Fix src/agents/triage.ts, src/agents/planner.ts and their tests. Here is the patient's real `npm audit --json` (npm 10, report format 2), trimmed to the entries that matter, to use as a test fixture as written:

```json
{
  "babel-template": {
    "severity": "critical",
    "isDirect": false,
    "range": "*",
    "effects": [],
    "nodes": [
      "node_modules/babel-template"
    ],
    "fixAvailable": true,
    "via": [
      "babel-traverse"
    ]
  },
  "babel-traverse": {
    "severity": "critical",
    "isDirect": false,
    "range": "*",
    "effects": [
      "babel-template",
      "istanbul-lib-instrument"
    ],
    "nodes": [
      "node_modules/babel-traverse"
    ],
    "fixAvailable": {
      "name": "browserify-istanbul",
      "version": "2.0.0",
      "isSemVerMajor": true
    },
    "via": [
      {
        "title": "Babel vulnerable to arbitrary code execution when compiling specifically crafted malicious code",
        "range": "<7.23.2",
        "severity": "critical"
      }
    ]
  },
  "browserify-istanbul": {
    "severity": "critical",
    "isDirect": true,
    "range": ">=3.0.0",
    "effects": [],
    "nodes": [
      "node_modules/browserify-istanbul"
    ],
    "fixAvailable": {
      "name": "browserify-istanbul",
      "version": "2.0.0",
      "isSemVerMajor": true
    },
    "via": [
      "istanbul-lib-instrument"
    ]
  },
  "bunker": {
    "severity": "high",
    "isDirect": false,
    "range": "*",
    "effects": [
      "runforcover"
    ],
    "nodes": [
      "node_modules/bunker"
    ],
    "fixAvailable": false,
    "via": [
      "burrito"
    ]
  },
  "burrito": {
    "severity": "high",
    "isDirect": false,
    "range": ">=0.1.2",
    "effects": [
      "bunker"
    ],
    "nodes": [
      "node_modules/burrito"
    ],
    "fixAvailable": false,
    "via": [
      "uglify-js"
    ]
  },
  "coveralls": {
    "severity": "moderate",
    "isDirect": true,
    "range": "*",
    "effects": [],
    "nodes": [
      "node_modules/coveralls"
    ],
    "fixAvailable": false,
    "via": [
      "request"
    ]
  },
  "elliptic": {
    "severity": "low",
    "isDirect": false,
    "range": "*",
    "effects": [
      "browserify-sign",
      "create-ecdh"
    ],
    "nodes": [
      "node_modules/elliptic"
    ],
    "fixAvailable": true,
    "via": [
      {
        "title": "Elliptic Uses a Cryptographic Primitive with a Risky Implementation",
        "range": "<=6.6.1",
        "severity": "low"
      }
    ]
  },
  "eslint": {
    "severity": "moderate",
    "isDirect": false,
    "range": "0.3.0 - 0.6.2 || 1.4.0 - 6.0.0-rc.0",
    "effects": [
      "eslint-plugin-react",
      "standard"
    ],
    "nodes": [
      "node_modules/eslint"
    ],
    "fixAvailable": {
      "name": "standard",
      "version": "17.1.2",
      "isSemVerMajor": true
    },
    "via": [
      "glob",
      "shelljs"
    ]
  },
  "form-data": {
    "severity": "critical",
    "isDirect": false,
    "range": "<=2.5.5",
    "effects": [
      "request"
    ],
    "nodes": [
      "node_modules/request/node_modules/form-data"
    ],
    "fixAvailable": false,
    "via": [
      {
        "title": "form-data uses unsafe random function in form-data for choosing boundary",
        "range": "<2.5.4",
        "severity": "critical"
      },
      {
        "title": "form-data: CRLF injection in form-data via unescaped multipart field names and filenames",
        "range": "<2.5.6",
        "severity": "high"
      }
    ]
  },
  "istanbul-lib-instrument": {
    "severity": "critical",
    "isDirect": false,
    "range": "<=1.10.2",
    "effects": [
      "browserify-istanbul"
    ],
    "nodes": [
      "node_modules/istanbul-lib-instrument"
    ],
    "fixAvailable": {
      "name": "browserify-istanbul",
      "version": "2.0.0",
      "isSemVerMajor": true
    },
    "via": [
      "babel-template",
      "babel-traverse"
    ]
  },
  "request": {
    "severity": "critical",
    "isDirect": false,
    "range": "*",
    "effects": [
      "coveralls"
    ],
    "nodes": [
      "node_modules/request"
    ],
    "fixAvailable": false,
    "via": [
      {
        "title": "Server-Side Request Forgery in Request",
        "range": "<=2.88.2",
        "severity": "moderate"
      },
      "form-data",
      "qs",
      "tough-cookie",
      "uuid"
    ]
  },
  "runforcover": {
    "severity": "high",
    "isDirect": false,
    "range": "*",
    "effects": [
      "tap"
    ],
    "nodes": [
      "node_modules/runforcover"
    ],
    "fixAvailable": false,
    "via": [
      "bunker"
    ]
  },
  "shelljs": {
    "severity": "high",
    "isDirect": false,
    "range": "<=0.8.5",
    "effects": [
      "eslint"
    ],
    "nodes": [
      "node_modules/shelljs"
    ],
    "fixAvailable": {
      "name": "standard",
      "version": "17.1.2",
      "isSemVerMajor": true
    },
    "via": [
      {
        "title": "Improper Privilege Management in shelljs",
        "range": "<0.8.5",
        "severity": "moderate"
      },
      {
        "title": "Improper Privilege Management in shelljs",
        "range": "<0.8.5",
        "severity": "high"
      },
      "glob"
    ]
  },
  "standard": {
    "severity": "moderate",
    "isDirect": true,
    "range": "3.3.0 || 4.1.0 - 4.3.3 || 5.0.1-0 - 15.0.1",
    "effects": [],
    "nodes": [
      "node_modules/standard"
    ],
    "fixAvailable": {
      "name": "standard",
      "version": "17.1.2",
      "isSemVerMajor": true
    },
    "via": [
      "eslint",
      "eslint-plugin-react",
      "standard-engine"
    ]
  },
  "tap": {
    "severity": "high",
    "isDirect": false,
    "range": "0.1.1 - 1.0.7",
    "effects": [
      "taper"
    ],
    "nodes": [
      "node_modules/tap"
    ],
    "fixAvailable": false,
    "via": [
      "runforcover"
    ]
  },
  "taper": {
    "severity": "high",
    "isDirect": true,
    "range": "*",
    "effects": [],
    "nodes": [
      "node_modules/taper"
    ],
    "fixAvailable": false,
    "via": [
      "tap"
    ]
  },
  "uglify-js": {
    "severity": "critical",
    "isDirect": false,
    "range": "<=2.5.0",
    "effects": [
      "burrito"
    ],
    "nodes": [
      "node_modules/uglify-js"
    ],
    "fixAvailable": false,
    "via": [
      {
        "title": "Regular Expression Denial of Service in uglify-js",
        "range": "<2.6.0",
        "severity": "high"
      },
      {
        "title": "Incorrect Handling of Non-Boolean Comparisons During Minification in uglify-js",
        "range": "<2.4.24",
        "severity": "critical"
      }
    ]
  }
}
```

The patient's package.json has taper, coveralls, browserify-istanbul and standard under devDependencies; its scripts are `"test-ci": "taper tests/test-*.js"` and `"test-cov": "nyc --reporter=lcov tape tests/test-*.js"`.

Bugs to fix:

1. Severity. planner.ts getSeverity uses the night-wide counts, so every package counts as critical whenever any critical exists. Triage must record each vulnerability's own `severity` on its audit detail, and the planner must use that.
2. Direct parents. findDirectParents reads `nodes[0]`, which is the install path of the vulnerable package itself (for example "node_modules/uglify-js"), not its top-level parent. Compute directParents by walking `effects` upward (effects lists the packages that depend on this one) until reaching entries with isDirect true; a package that is itself direct is its own parent. Guard against cycles. Expected from the fixture: uglify-js, burrito, bunker, runforcover, tap -> ["taper"]; request, form-data -> ["coveralls"]; babel-traverse, babel-template, istanbul-lib-instrument -> ["browserify-istanbul"]; shelljs -> ["standard"] (through eslint); elliptic -> [] when browserify-sign and create-ecdh are not in the vulnerabilities map (they are then treated as not vulnerable parents, so record the nearest known names instead: ["browserify-sign", "create-ecdh"]).
3. Dev or runtime. allDirectParentsAreDev always returns false, so the "remove or replace a devDependency" job is never planned. Triage already reads package.json (markAuditDowngrades); record for each direct parent whether it is in devDependencies, and make the planner use it.
4. Range. Use the entry's own top-level `range` (it exists on every entry, including those whose `via` holds only names). Range "*" means every version is vulnerable: patchedVersionExists is false with no registry lookup.
5. Plan by chain, not by package, for critical and high:
   - When a direct devDependency has no patched version itself (range "*" or patchedVersionExists false) and pulls in critical or high packages, plan one job "Remove or replace the devDependency <name>, which pulls in <packages>" with the prompt lines from prompt 94 case d, and plan no separate jobs for the packages under it. From the fixture: one job for taper (covering tap, runforcover, bunker, burrito, uglify-js) and one for coveralls (covering request, form-data).
   - browserify-istanbul (direct, fix only by downgrade, istanbul-lib-instrument has patched versions): one job per prompt 94 case b covering istanbul-lib-instrument, babel-traverse and babel-template.
   - shelljs: fixed by the standard upgrade npm audit names (normal upgrade job, covering eslint and shelljs).
   - A low or moderate package with patchedVersionExists false (elliptic) goes to noSafeFix with its reason, and gets no job.
6. Tests: run triage parsing and the planner on the fixture above and assert exactly these jobs and noSafeFix entries, plus unit tests for the effects walk (including a cycle), the range check, dev detection and per-package severity. Bring planner.ts and triage.ts line coverage back above 90% and the whole repo to at least 96%.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
