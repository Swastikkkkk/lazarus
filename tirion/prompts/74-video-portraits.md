Morning handover SAMPLE video, part 2 of 2: the three team members. Prompt 73 built video/ with a placeholder video/src/Portraits.tsx that lists names. Replace it with refined minimal portraits. Work only inside video/src/. Do not change other files. No new packages.

1. One small component per person, drawn in inline SVG, each about 300 wide and 170 tall inside the zone x 80 to 540, y 200 to 820, stacked with even gaps: simple geometric head and shoulders in muted grey tones (#2a2f36, #3a414a, #8b95a1 lines), no faces, eyes or mouths, so it reads like a clean broadcast graphic, not a cartoon. One identifying detail each, drawn in thin lines: Dr. Triage a stethoscope around the neck, Dr. Scalpel a surgical cap and mask, Nurse Night a nurse cap with a small cross.
2. Under each drawing: the name in Poppins 28px white, the role in 20px grey (Triage, Surgeon, Nurse).
3. The person speaking now: full opacity, a thin soft teal (#5fb3a8) ring around the drawing that fades in with spring, and a small voice-level bar of 5 thin vertical lines beside the name whose heights move smoothly with interpolate over the frame number (a gentle sine, no randomness, so renders are repeatable). The others sit at 0.35 opacity. On the title and end cards, all three at 0.6 with no ring.
4. Keep Portraits' props as they are now so Handover.tsx needs no change; if it must change, keep the change under 10 lines.

Check from inside video/: npm install, then npm run typecheck must pass. Do not render, do not download a browser or voices.
