The handover video does not render: Remotion stops with "You passed video/src/index.ts as your entry point, but this file does not contain registerRoot". video/src/index.ts only re-exports Root. Work only inside video/src/. Under 10 lines changed.

1. video/src/index.ts: `import { registerRoot } from "remotion"; import { Root } from "./Root"; registerRoot(Root);` and nothing else.
2. video/src/Root.tsx: drop the unused registerRoot import, and replace `Composition<any, Props>` with a typed form that uses no `any` (for example `Composition` with Props inferred from component and defaultProps). Keep calculateMetadata as it is.

Check from inside video/: npm install, then npm run typecheck must pass. Do not render.
