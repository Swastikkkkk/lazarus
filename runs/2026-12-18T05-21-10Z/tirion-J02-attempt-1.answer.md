Done. Upgraded nyc from `^14.1.1` to `18.0.0` in package.json, which pulls in `spawn-wrap@^3.0.0` that depends on `cross-spawn@^7.0.6` (the fixed version).

**Verification:**
- `npm audit` no longer shows any cross-spawn advisories
- The remaining 36 vulnerabilities are unrelated to cross-spawn (they involve @tootallnate/once, ajv, elliptic, extract-zip, form-data, JS-YAML, tough-cookie, trim-newlines, uglify-js, uuid)