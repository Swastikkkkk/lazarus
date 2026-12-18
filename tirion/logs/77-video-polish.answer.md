All changes are verified and typecheck passes. Let me provide a summary:

**Changes made to `video/src/Handover.tsx`:**
1. Added Poppins font loading via `@remotion/google-fonts/Poppins` at module level and used the loaded `fontFamily` on the root element
2. Header: Changed right side to show "request · {script.date}" on one line with `whiteSpace: "nowrap"`
3. Card: Added `overflow: "hidden"`, changed padding from 32 to 48
4. Card title: fontSize 56, fontWeight 600, marginBottom 28
5. Card rows: Fixed fontSize 44, lineHeight 1.3, added `whiteSpace: "nowrap"`, `overflow: "hidden"`, `textOverflow: "ellipsis"`, `justifyContent: "space-between"`
6. Rows container: gap changed from 16 to 20
7. Row dividers: Using `DIVIDER_COLOR = "rgba(255,255,255,0.08)"` with paddingBottom 20
8. Vitals rows: Label left in white, "→ after" right-aligned in accent color with marginLeft 16
9. Captions: Moved to `top: 900`, speaker label fontSize 18, line text fontSize 34 with 2-line clamp via `-webkit-box`

**Changes made to `video/src/timeline.ts`:**
- `LINE_GAP_SECONDS` changed from 0.5 to 0.35
- `SCENE_START_GAP_SECONDS` changed from 0.6 to 0.5

Typecheck passes with 0 errors.