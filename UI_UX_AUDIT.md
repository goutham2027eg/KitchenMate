# UI and UX audit | Existing interfaces

Static inspection of templates, shared scripts, styles and assets, plus HTTP rendering tests. Visual appearance, screen-reader behavior, touch targets and responsive fit still need browser verification.

| Requested experience | Current entry and implication |
|---|---|
| Landing, My Kitchen, pantry | / and /kitchen share kitchen.html. No separate public landing handler found. Preserve direct pantry access. |
| Authentication and profile | base.html contains Google login, account avatar, sync and sign-out. Settings and health APIs carry preferences. No independent profile route identified. |
| Dashboard | /dashboard has its own template. Check whether its summaries agree with detail views after SSE updates. |
| Expiry | /use-first and /api/expiry/alerts. Check whether notification links focus the affected item. |
| Grocery and budget | /cart presents a limit and basket total. /price-intelligence reports purchases and monthly spend. Distinguish the two time periods. |
| Maya | /assistant and the shared jarvis-panel dialog provide overlapping controls. Verify focus return and one active microphone session. |
| Scanner | /scan redirects to /kitchen without a scan parameter. Verify the arrival experience and camera-denied recovery. |
| Recipes and waste | /recipes renders food_rescue.html. /recipe/:recipeId redirects to /food-rescue without carrying the identifier. A bookmarked detail URL loses its selection at the server. /meal-planner is separate. |
| Analytics | /insights and /price-intelligence. Check chart alternatives, currency formatting and unknown prices. |
| Notifications and settings | /notifications, /notifications/settings and /settings. Check unread state after browser reconnect and preference changes. |

## Shared components and accessibility

base.html supplies a sidebar, six-column mobile bottom navigation, main landmark, theme toggle, account controls and Maya dialog. The mobile bar changes at md. Assistant buttons expose aria-controls. Six CSS files reference reduced motion. The document language defaults to English. Verify language changes for Tamil output, keyboard navigation, dialog dismissal, visible focus, status announcements and dark-mode contrast. Test 320, 390, 768, 1024 and 1440 CSS pixels plus 200% zoom. No conformance claim follows from markup alone.

## Assets, duplication and performance

- base.html references 11 local stylesheets and 18 local scripts, including scanner, cart and voice code. The static/js directory totals 1,235,873 bytes, including a 687,559-byte Firebase bundle. CSS totals 133,784 bytes. These are file sizes, not measured transfer costs. Runtime Tailwind and remote fonts add network dependencies.
- themes, style, premium, liquid_glass, motion, react_bits and Maya-specific styles compete for responsibility. Compare computed rules before pruning. Inspect voice.js, voice_assistant.js, maya_voice.js and maya_km_adapter.js for overlapping listeners. No duplicate literal IDs were detected within individual templates. Composed views still need inspection.
- No direct server reference to onboarding.html or TypeScript importer for untracked storageZone.ts was found. Confirm dynamic usage before removal. The existing local deletions of spatial_3d and jarvis_3d_companion files had no remaining template references.
- Canva search returned two Kitchen Mate 2.0 brand banners, Comfort Dal Rice and Kitchen pantry Instagram post. public/assets/canva contains an SVG mark, Maya portrait, banner, kitchen and recipe imagery, onboarding and three empty states. The untracked dal rice preview is separate. Search results establish titles only. Verify source mapping and reuse rights before export.
- bg_settings.jpg is 735,065 bytes. Measure whether it loads above the fold. Compare page-specific loading and image dimensions against a baseline before changing formats.
