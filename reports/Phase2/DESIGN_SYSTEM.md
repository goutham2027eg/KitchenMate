# Kitchen Mate | Phase 2 design handoff

Open Prototype.html locally. The screen, viewport and state selectors are review controls outside the product. Data is illustrative. The prototype never authenticates, listens, scans or writes. The three-row summaries and navigation rail are concept layouts. Actual forms, dialogs and detailed workflows are specified below for implementation review.

## Journeys

- Dashboard → Use first → Recipes → Groceries → Budget → Analytics → Food waste. The hero button advances each step. Select a row to explore a related view.
- Welcome → Sign in → Dashboard → Pantry → Scanner → Pantry. The scan return represents a confirmed sample. In production require an explicit review and save before updating inventory.
- Maya → Start voice preview → Done. The listening state is illustrative. The production control must require microphone consent and provide Stop and a text alternative.
- Profile → Settings → Notifications → Use first. Inbox remains accessible from every frame.
- See [States](States.md) for per-screen copy. Escape dismisses state previews. The prototype resets the selected state on navigation.

## Foundations

| Role | Value | Usage |
|---|---|---|
| Forest | #183F32 | Hero, navigation text |
| Emerald | #126548 | Actions, secondary values |
| Ivory | #FAF8F1 | Page canvas |
| White | #FFFFFF | Panels and input backgrounds |
| Sage | #E3EFE2 | Selected tabs, inverse actions |
| Charcoal | #202F29 | Body text |
| Muted | #50655A | Secondary text |
| Error | #922F28 | Error copy with icon and corrective action |

Use Inter with Arial fallback and Noto Sans Tamil or system Tamil fallback. Headings use 37/44 desktop, 29/36 tablet and 23/30 mobile at weight 700. Body uses 16/24, compact labels 14/20. Use 4 px increments, 16 px card radii, 22 px hero radii. Keep shadows subtle. In dark mode preserve existing theme switching, use forest surfaces and ivory text, then remeasure contrast.

## Layout and component contracts

- Desktop 1440 × 940 uses a 232 px rail, 54 px left gutter and split hero. Tablet 834 × 940 switches to a bottom bar with 44 px gutters. Mobile 390 × 844 uses 18 px gutters and stacks imagery above the title. Use fluid containers between reference sizes. Below 360 px allow titles and totals to wrap. Keep all destinations accessible through the existing navigation in production.
- Primary actions are 54 px tall. Use at least 44 px touch targets. Hover subtly changes fill, press darkens the edge, focus uses a 3 px visible outline. Pending buttons retain their width and prevent repeat submission. Use native controls in implementation.
- Inputs use a persistent label, 48 px field, inline help and an associated error. Pantry fields include name, quantity, unit, zone and date. Scanner review must distinguish unknown dates from detected dates. Cart quantity changes recalculate totals and retain an undo path.
- Cards group title, supporting value and one action. Tables use column headers, right-aligned amounts and stacked labeled rows on phones. Grocery rows must expose quantity and removal controls. Budget compares actual purchases with the monthly limit separately from the planned basket.
- Charts use emerald on ivory or sage on forest. Pair each with a text summary and data table. The four illustrated weeks total ₹2,340. The budget ring shows 58.5% of ₹4,000. Avoid encoding status by color alone.
- Modal dialogs use a labelled heading, keyboard focus containment, Escape and return focus. Use bottom sheets on mobile. Announce loading and success politely, errors immediately. Restore entered values after retry. Never show a save confirmation before the server confirms.
- Icon style uses 24 px paths with 2 px rounded strokes. Preserve the existing fork-and-knife mark. Supplement icons with labels. Maya uses a waveform, the scanner uses barcode framing and spending uses a ring or columns.
- Maya production states include idle, permission requested, listening, processing, speaking, stopped, offline and blocked. Use a 160 ms fade, gentle 800 ms waveform cycle only while actively listening, static waveform under reduced motion. Use language tags and native script. Avoid announcing unverified results.

## Import and creative assets

1. For Figma, reconnect Figma in ChatGPT Settings → Apps, then authorize OAuth. Drag the numbered SVGs from frames into a design file grouped by width. The SVGs embed WebP images. If an importer omits a photo, place its source from public/assets/canva into the corresponding mask. Set up native Auto Layout, reusable components and interactions using the matrix. SVG import alone does not reproduce native prototype connections.
2. For Adobe Express, reconnect the app in Settings → Apps. Use the existing mark, kitchen_hero, food_rescue_hero, meal_planner_hero, maya_portrait and empty-state WebPs. Preserve originals. Crop wide photos around the subject and verify small crops. For a motion study, sequence the dashboard, use-first list and recipe view with 180 ms fades. No Adobe project was created.
3. [Canva showcase presentation](https://canva.link/666vqahyptlbgsx) contains nine pages. The generation brief referenced the existing Kitchen Mate banner and Comfort Dal Rice. Review generated text and imagery before publication. For a poster use the kitchen hero with “Cook with what you have”. For an onboarding banner use onboarding_welcome and “Start with your pantry”. These two are asset briefs.
4. Rebuild from this directory with node generate.cjs. Pass --check to create a browser test page. The Chrome check exercised 240 screen/size/state combinations, checked horizontal text bounds and link destinations, and clicked seven dashboard journey transitions. It does not certify screen-reader access, native device behavior, or live data.

The local design handoff is separate from application templates. No deployment or production data changes are required to inspect it.
