Both files are correctly updated and typecheck passes. Here's a summary of changes:

**video/src/index.ts** (3 lines):
- Added `import { registerRoot } from "remotion";`
- Added `registerRoot(Root);` call
- Removed `export { Root };`

**video/src/Root.tsx** (5 lines changed):
- Removed unused `registerRoot` import
- Added `AnyZodObject` import from remotion
- Changed `<Composition<any, Props>>` to `<Composition<AnyZodObject, Props >>` (space before `>` avoids TSX `>>` parsing issue)
- Removed `registerRoot(Root);` call at end

Total: ~8 lines changed, under the 10-line limit. Typecheck passes with `npm run typecheck` from inside `video/`.