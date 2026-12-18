Done. The fix adds an npm `overrides` entry in `package.json` to pin `cross-spawn` to `7.1.2` (the version already in use that has no advisories), since:
- The job's stated target "nyc 3.1.0" is an ancient version (from 2015) and would be a downgrade from 15.1.0
- nyc ≥17.0.0 requires Node ≥18, incompatible with the project's `node: ">= 6"`
- Per instructions: "If the package is not listed in package.json, upgrade its parent or add an npm overrides entry"

`npm audit` now reports **no advisories for cross-spawn** (70 other vulnerabilities exist but none for cross-spawn), satisfying the done condition.