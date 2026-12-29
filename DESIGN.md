# cents. design system

Parth approved **Material 3** for cents. The app is light-only, flat and calm:
warm off-white paper, white cards, hairline rules, tabular money, Space Grotesk
for UI and IBM Plex Mono for amounts, with one emerald accent. Dark mode is not
a product requirement; `color-scheme: light` is set on `:root`.

The token layer is the first `:root` block in `styles.css` (lines 11-73),
followed by the shared component and layout tokens (lines 165-202), the
dashboard skin tokens (lines 917-924), and the final spacing overrides
(lines 3491-3494). Component stylesheets consume these tokens; they must not
bring in a second palette or a second spacing/radius scale.

## Tokens that already exist

### Colour

| Token | Value | What it is for |
| --- | --- | --- |
| `--bg` | `#F5F5F2` | Page paper. The dashboard skin overrides it to `#F6F6F6` at line 900. |
| `--bg-deep` | `#ECECE7` | Recessed surface, hover wash, subtle inset background. |
| `--card` | `#FFFFFF` | Cards, sheets, inputs and raised surfaces. |
| `--ink` | `#161712` | Primary text and icons. |
| `--muted` | `#6E6E67` | Secondary text, captions and quiet labels. |
| `--ink-secondary` | `#4A4A44` | Secondary body text and notice details (second shade of the one neutral scale). |
| `--line` | `#E3E3DC` | Hairline borders, dividers and chart grid lines. |
| `--on-accent` | `#FFFFFF` | Text and icons on the emerald accent (primary buttons, selected controls). |
| `--on-dark` | `#F7F7F4` | Primary inverse text on the dark goal card. |
| `--on-dark-secondary` | `rgba(255, 255, 255, 0.80)` | Secondary inverse text and captions on the dark card. |
| `--on-dark-muted` | `rgba(255, 255, 255, 0.74)` | Muted inverse labels on the dark card. |
| `--on-dark-border` | `rgba(255, 255, 255, 0.22)` | Hairline rule inside the dark chart tooltip. |
| `--scrim` | `rgba(0, 0, 0, 0.82)` | Modal, PIN and onboarding backdrop. |
| `--accent` | `#157A4A` | The single emerald accent: active state, focus, primary action, accent fills. |
| `--accent-soft` | `#E9F2EC` | Tinted accent surface behind pills and selected rows. |
| `--accent-fade` | `rgba(21, 122, 74, 0.12)` | Low-alpha accent wash for glows and chart context. |
| `--positive` | `#157A4A` | Positive money / credit. Same emerald as `--accent`. |
| `--negative` | `#C0392B` | Spending amounts, errors and destructive actions only. |
| `--chart-line` | `#157A4A` | Line chart stroke. |
| `--chart-bar` | `#157A4A` | Bar chart fill. |
| `--hairline-a` | `rgba(21, 122, 74, 0.30)` | Accent hairline used by the focus/edge ring. |
| `--bar-soft` | `var(--line)` | Neutral track for bars and meters. |
| `--md-sys-color-primary-container` | `#EADDFF` | Material 3 primary container: soft lavender wash in the bottom-left corner of the My balance card. |
| `--md-sys-color-tertiary-container` | `#C2E7FF` | Material 3 tertiary container: cool blue wash in the top-right corner of the My balance card. |

The dashboard skin adds its own scoped colour tokens (lines 917-924):
`--dash-warm: #C84214`, `--dash-warm-soft: #FBEDE4`,
`--dash-green-soft: #E9F4EE`, `--dash-track: #EFEFEC`, `--dash-dark: #111210`, `--dash-over-bright: #F08A6B`,
`--dash-positive-bright: #5FD398`, `--dash-warm-bright: #FF9C72`,
`--dash-warm-fade: rgba(200, 66, 20, 0.12)`. They are for warm highlights and summary
accents only; they are not a second global accent. The My balance hero
washes use the two Material 3 container roles above, not these warm tokens.

### Type

| Token | Value | What it is for |
| --- | --- | --- |
| `--text-xs` | `12px` | Smallest UI label, metadata, badges and compact captions. |
| `--text-sm` | `13px` | Secondary UI text, buttons, filters and table metadata. |
| `--text-md` | `14px` | Default body/control size. |
| `--text-base` | `15px` | Body copy and standard amount text. |
| `--text-lg` | `18px` | Section/value emphasis. |
| `--text-xl` | `22px` | Card titles and larger values. |
| `--text-2xl` | `28px` | Page/hero emphasis. |
| `--text-3xl` | `32px` | Largest display numbers and headings. |

Font roles: Space Grotesk for UI and headings; IBM Plex Mono for money and
tabular figures. Font sizes below 12px are not allowed by the UI guard.

### Spacing

| Token | Value | What it is for |
| --- | --- | --- |
| `--space-1` | `4px` | Hairline gaps between tightly related items. |
| `--space-2` | `8px` | Compact gap / small inset. |
| `--space-3` | `12px` | Default control gap and inner padding. |
| `--space-4` | `16px` | Standard section padding and row gap. |
| `--space-5` | `20px` | Comfortable card padding / larger gap. |
| `--space-6` | `24px` | Page gap and generous card padding. |
| `--space-7` | `32px` | Wide page gap and large section spacing. |

`--page-gap` is `var(--space-6)` at line 155 and is overridden to
`var(--space-7)` at line 3502, so its effective root value is 32px.
`--page-title-gap` is `28px` at line 156 and overridden to `36px` at line 3503.

### Radius

| Token | Value | What it is for |
| --- | --- | --- |
| `--radius` | `6px` | Small controls, nav pills, chips and filter controls. |
| `--radius-card` | `8px` | Default card / inset panel radius. |
| `--radius-lg` | `10px` | Larger controls and feature surfaces. |
| `--radius-xl` | `12px` | Large sheets and feature tiles. |
| `--radius-pill` | `999px` | Fully rounded capsules, counters and avatars. |

### Shadows and focus rings

| Token | Value | What it is for |
| --- | --- | --- |
| `--shadow-sm` | `0 1px 2px rgba(0, 0, 0, 0.05)` | Hairline lift on small raised controls. |
| `--shadow-md` | `0 4px 12px rgba(0, 0, 0, 0.07)` | Default menu/card lift. |
| `--shadow-lg` | `0 8px 24px rgba(0, 0, 0, 0.09)` | Larger floating surfaces. |
| `--shadow-xl` | `0 16px 40px rgba(0, 0, 0, 0.12)` | Modal/sheet lift. |
| `--ring` | `0 0 0 1px var(--hairline-a)` | Quiet edge ring around neutral controls. |
| `--comp-focus-ring` | `0 0 0 2px var(--accent)` | Keyboard focus ring for shared controls. |
| `--comp-focus-ring-dark` | `0 0 0 2px var(--accent)` | Alias kept for dark-surface hosts; same ring. |
| `--comp-focus-outline` | `2px solid var(--accent)` | Outline variant of the focus ring. |
| `--comp-shadow-md` | `0 4px 12px rgba(0, 0, 0, 0.07)` | Shared component copy of `--shadow-md`. |
| `--comp-shadow-lg` | `0 8px 24px rgba(0, 0, 0, 0.09)` | Shared component copy of `--shadow-lg`. |
| `--dash-shadow` | `0 1px 2px rgba(16, 16, 12, 0.04), 0 12px 32px rgba(16, 16, 12, 0.06)` | Dashboard card/sidebar lift. |
| `--danger-shadow` | `0 10px 34px -10px rgba(185, 28, 28, 0.4)` | Destructive confirm button lift. |
| `--tip-shadow` | `0 4px 16px rgba(0, 0, 0, 0.18)` | Floating chart/cash tooltip lift. |

### Motion

| Token | Value | What it is for |
| --- | --- | --- |
| `--ease-out` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Standard calm ease-out. |
| `--dur-fast` | `0.12s` | Press / immediate feedback. |
| `--dur-base` | `0.15s` | Hover and small state transitions. |
| `--dur-slow` | `0.2s` | Slightly larger state transitions. |
| `--dur-page` | `0.22s` | Route/page transition (plus View Transitions). |
| `--dur-grow` | `0.25s` | Chart growth. |
| `--dur-reveal` | `0.25s` | Reveal and enter transitions. |
| `--dur-spin` | `1.2s` | Looping loading spinner (not a transition). |
| `--reveal-distance` | `12px` | Small reveal offset. |

### Sizes, layout and component hooks

| Token | Value | What it is for |
| --- | --- | --- |
| `--shell-max` | `980px` (`1780px` wide history, `1560px` desktop dashboard/sidebar) | Maximum content width; overridden at lines 714, 732, 740 and 1778. |
| `--filter-h` | `28px` | Height of filter controls. |
| `--tap-min` | `44px` | Minimum coarse-pointer hit target used by the touch-target rule. |
| `--filter-radius` | `6px` | Radius of filter controls. |
| `--ac-height` | `132px` | Analytics chart height (net-worth sparkline). |
| `--sr-radius` | `0px` | Swipe-row surface radius for history rows (square). |
| `--gs-menu-w` | `240px` | GlideSelect menu width. |
| `--gs-radius` | `10px` | GlideSelect menu radius. |
| `--gs-inner-radius` | `6px` | GlideSelect inner option radius. |
| `--ft-radius` | `6px` | Fluid Tabs pill radius. |
| `--gn-radius` | `6px` | Gooey Nav pill radius. |
| `--dash-radius` | `22px` | Dashboard card and sidebar radius. |

Component hooks alias the palette rather than inventing colours:

- Slide Commit: `--sc-sheet-bg`, `--sc-sheet-ink`, `--sc-sheet-muted`,
  `--sc-sheet-line`, `--sc-sheet-rail`, `--sc-sheet-accent`,
  `--sc-sheet-on-accent` (lines 161-167).
- Shared component aliases: `--comp-radius-card` (line 178).
- Rubber Segment: `--rs-thumb` (line 484).
- Fluid Tabs: `--ft-fill`, `--ft-radius` (lines 499-500).
- Gooey Nav: `--gn-fill`, `--gn-radius` (lines 613-614).
- Analytics chart: `--ac-height`, `--ac-grid`, `--ac-ink`, `--ac-tip-bg`,
  `--ac-tip-ink` (lines 1305-1309).
- Swipe Row: `--sr-surface-bg`, `--sr-pane-bg`, `--sr-ink`, `--sr-line`,
  `--sr-danger-bg`, `--sr-danger-ink`, `--sr-accent`, `--sr-radius`
  (lines 1684-1691).
- Timeline calendar: `--tlc-top`, `--tlc-bg`, `--tlc-menu-bg`, `--tlc-line`,
  `--tlc-z` (lines 1705-1709).
- Inline table editor: `--it-ink`, `--it-muted`, `--it-line`, `--it-surface`,
  `--it-focus`, `--it-danger` (lines 1760-1765).
- GlideSelect: `--gs-surface`, `--gs-highlight`, `--gs-text`, `--gs-accent`,
  `--gs-radius`, `--gs-inner-radius`, `--gs-menu-w` (lines 3420-3426).

Individual component CSS files also expose local size/colour hooks for their
own internals. Those are component configuration, not new palette entries;
use the local hook inside that component and map it to the root token above
where one exists.

## Rules for a new change

1. **Tokens only.** New or changed CSS and inline styles use `var(--token)` for
   colour, type size, spacing, radius and shadow. Do not write raw spacing,
   radius or font-size values (`margin`, `padding`, `gap`, `border-radius`,
   `font-size`) when a token already expresses the value. The guard in
   `scripts/test-design-tokens.mjs` fails on any new off-scale raw value for
   those properties and on any raw value that equals an existing token.
2. **One accent, light M3.** Keep the emerald `--accent` as the only global
   accent. `--negative` is only for spending/errors/destructive actions. The
   dashboard's scoped warm tokens and dark summary card are intentional
   exceptions already in the skin. Do not add a second brand colour, dark mode
   or a new theme.
3. **Keep the material.** Light paper `--bg`, white `--card`, hairline
   `--line`, near-flat shadows from the shadow tokens, tabular mono money,
   Space Grotesk UI. Do not add heavy gradients, glass effects or new shadow
   recipes.
4. **Sizes have owners.** Use layout/component tokens such as `--shell-max`,
   `--page-gap`, `--filter-h`, `--dash-radius`, `--gs-menu-w` where they
   already own a dimension. Spacing tokens describe gaps and padding; do not
   use them as arbitrary width/height substitutes. New component dimensions
   need a scoped component token or an existing size token, not a magic px.
5. **Keep the product shape.** Phone layout, print output, accessibility labels
   and existing behaviour stay as they are. No new pages, options or libraries
   for a styling change. Run `node scripts/run-guards.mjs` and
   `node scripts/pin-screens.browser.mjs` before shipping.

## What was migrated in this pass

Only exact, pixel-identical replacements were made. The pass touched 12 root
stylesheets and 9 inline-style JavaScript files (21 app files in total):

- Spacing: exact matches for `4/8/12/16/20/24/32px` became
  `--space-1`...`--space-7`.
- Radius: exact matches for `6/8/10/12/999px` became
  `--radius`, `--radius-card`, `--radius-lg`, `--radius-xl`, `--radius-pill`.
- Type: exact matches for `12/13/14/15/18/22/28/32px` became
  `--text-xs`...`--text-3xl`.
- The before/after full-page screenshots at 360, 390 and 1280px (dashboard,
  history, balances, add, insights, Tesco, reduced-motion run) were
  byte-identical: 18/18.
- Test expectations that pinned a literal value were updated to accept the
  token spelling with the same computed value
  (`scripts/check-mobile-layout.mjs`, `scripts/test-dashboard.mjs`,
  `scripts/test-history-print.mjs`, `scripts/test-tesco-holiday.mjs`,
  `scripts/test-ui-libs.mjs`).

### Skipped on purpose

These values stay raw because replacing them would change appearance, misuse
a token's meaning, or there is no token:

- **Off-scale spacing** (for example `1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14,
  15, 18, 22, 26, 28, 30, 34, 36, 40, 44, 48, 52, 56, 60, 62, 64, 80, 96,
  100px`, negative margins such as `-1px`, `-2px`, `-4px`, `-8px`, plus layout
  gutters and breakpoint widths). No spacing token equals them; rounding them
  would move pixels.
- **Off-scale radius** (for example `1, 2, 3, 4, 5, 7, 9, 11, 13, 14, 16, 18,
  20, 22, 26, 99px`). `99px` is used by circular chips/avatars and is not the
  same value as `--radius-pill: 999px`; converting it would alter the corner
  curve only if a card grew, so it was left raw and recorded in the guard
  baseline.
- **Off-scale / responsive type** (for example `12.5, 13.5, 14.5, 16, 17, 19,
  20, 21, 24, 26, 30, 38px` and `clamp(...)` expressions such as the pace ring
  and fluid headings). `clamp()` expressions mix a fixed px with `vw`/`cqi`;
  they were left whole and frozen as expressions in the guard baseline so a
  new responsive recipe still fails the guard.
- **Shadows**: all 68 raw `box-shadow` declarations in the app stylesheets,
  plus the raw inline `box-shadow` strings in JS style values, were kept
  because none equals an existing shadow token exactly; mapping them to
  `--shadow-sm/md/lg/xl` or `--ring` would change the rendered lift or colour.
  Existing `var(--shadow-*)` and `var(--ring)` uses are unchanged.
- **Colours**: the anti-slop pass moved neutral text, inverse text, selected
  states, notice details, modal scrims and chart palettes onto tokens. The
  remaining raw values are frozen in `scripts/test-ui-quality.mjs`: shadows,
  translucent overlays/glass washes, keyframe flashes, the print-only
  `#ddd`/`#bbb`/`#333`/`#555` sheet hairlines, one receipt-scan canvas white and
  component `var()` fallbacks. New raw colours fail the guard.
- **Sizes**: `styles.css` has component-scoped size tokens (`--filter-h`,
  `--ac-height`, `--gs-menu-w`, `--shell-max`, etc.) already used by their
  components, but no general width/height scale. Raw `width`/`height` values
  were skipped because mapping them to spacing or type tokens would misuse
  their meaning (and rounding would change layout).
- **Custom properties and `var()` fallbacks**: token definitions themselves
  stay as the source of truth; fallback values inside `var(--component, 8px)`
  belong to the consuming component and were left untouched.
- **Non-app stylesheets**: `404.css` is a standalone page that does not load
  `styles.css` tokens; `vendor/*.css` are third-party bundles;
  `a11y-harness.html` inline styles are dev-only. They are outside the token
  shell and the guard.

## Guard: `scripts/test-design-tokens.mjs`

The guard is a pure-Node check wired into `scripts/run-guards.mjs`. It covers:

- **Files**: every root `*.css` except `404.css` (17 stylesheets) and every
  inline CSS declaration in root `*.js` except `sw.js` (37 JavaScript files).
  `vendor/` and `html` fixtures are not scanned.
- **Properties**: `margin*`, `padding*` (including logical `inline`/`block`
  sides), `gap`, `row-gap`, `column-gap`, `border-radius` (including
  corner-specific forms) and `font-size`.
- **Fails when** a raw positive px length matches an existing token value
  (for example `padding: 8px` instead of `var(--space-2)`), or when a raw
  off-scale value/expression is new or exceeds the frozen baseline counts
  embedded in the guard. Negative spacing and `0px` are not treated as
  tokenizable; complex `font-size` expressions are tracked whole.
- **Does not cover**: colours, shadows, `width`/`height` sizes, `font`
  shorthand, animation durations, breakpoints, custom-property definitions,
  `var()` fallbacks, dynamic JavaScript template values containing `${...}`
  (they cannot be measured statically), `404.css`, vendor CSS or dev-only
  HTML fixtures.


## Guard: `scripts/test-ui-quality.mjs`

The UI-quality guard (49 assertions) is wired into `scripts/run-guards.mjs`. It pins:

- **Contrast**: token pairs for primary/secondary/muted text on page and card
  surfaces, inverse text on the dark card, on-accent text on the emerald accent,
  negative and warm text on cards, all at 4.5:1 or better.
- **One accent for selection**: selected pill tabs, category pills, rubber
  segment thumbs, segmented thumbs and sidebar links use `var(--accent)`; a rule
  that paints a selection with `var(--ink)` fails. Notice details use
  `.dash-notice-detail` with `var(--ink-secondary)`.
- **Touch and focus**: `--tap-min: 44px`, the coarse-pointer rules for header
  controls, menu trigger, history checkbox labels, jelly-radio pills and the
  heatmap, plus the monthly bar chart's coarse-pointer horizontal scroll (560 px
  minimum SVG so each of its 12 month buttons is at least 44 px wide) and the
  account-balance chart's 46-unit minimum month hit rect.
- **States**: shared `:disabled` dimming, disabled form fields, the
  `.dash-skeleton` loading skeleton, empty-state components and the error
  boundary copy.
- **Raw colours**: root CSS (except `404.css`) and inline JS style values are
  scanned outside custom-property definitions and `var()` fallbacks. New raw
  colour values or counts over the frozen baseline fail; `styles.css` may not
  repeat a raw hex that equals a root colour token.

Not covered: browser-rendered contrast on gradients, `404.css`, vendor CSS,
canvas pixels (the receipt scan's white background is frozen), `var()`
fallbacks, and screenshots (those are reviewed by hand in the UI audit).
