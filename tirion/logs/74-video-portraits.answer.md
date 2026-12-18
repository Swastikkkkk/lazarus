All checks pass. The video/ directory only required `typecheck` which passes. Let me provide a summary:

**Changes made:**

1. **`video/src/Portraits.tsx`** - Completely rewritten with:
   - Three SVG portrait components (`PortraitTriage`, `PortraitScalpel`, `PortraitNurse`) at ~300×170 each
   - Geometric head/shoulders in muted greys (`#2a2f36`, `#3a414a`, `#8b95a1` lines)
   - Identifying details: stethoscope (Triage), surgical cap+mask (Scalpel), nurse cap with cross (Night)
   - Name in Poppins 28px white, role in 20px grey
   - Current speaker: full opacity, teal (`#5fb3a8`) ring fading in via `spring()`, 5-bar voice level with smooth sine interpolation over frame number
   - Others at 0.35 opacity
   - Title/end cards: all at 0.6 opacity, no ring

2. **`video/src/Handover.tsx`** - Minimal change (3 lines added):
   - Added `isTitleCard` detection before return
   - Pass `isTitleCard` and `isEndCard` to `Portraits`

**Verification:**
- `video/` → `npm install` ✓, `npm run typecheck` ✓
- Root → `npm run build` ✓, `npm test` (742 passed) ✓, `npm run test:coverage` (96.13% overall) ✓