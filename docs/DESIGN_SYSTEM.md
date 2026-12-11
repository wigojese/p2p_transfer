# Design system: direction D

Stage 5, 2026-12-11. Status: **approved** (2026-12-11). Reference: `design-samples/screens.html`. Source: `design-samples/src/` (`node design-samples/src/build.js`). `directions.html` records how D was chosen; its receiving mock predates the Stage 4 order and is superseded.

## Idea
Files cross from one square to another. Squares, the 40px grid and the progress map are the identity; type does the rest. No cards-and-dashboard layouts: each state is one column that says what is happening.

## Colour

| Token | Value | Use | Contrast |
|---|---|---|---|
| blue | `#2340dd` | Leads: dropzone, primary button, file icons, checked squares, grid hover | white on it 7.4 |
| red | `#d3102f` | **Only "moving now"**, one logo square, the dropzone corner. Never buttons or errors | on page 4.9 |
| page | `#f3f4f2` | Background | |
| panel | `#ffffff` | Panels, inputs | |
| ink | `#121419` | Text, error mark, strong rules | on page 16.7 |
| muted | `#545963` | Secondary text | on page 6.4 |
| rule | `#d6d9d5` | Dividers, remaining squares. Decorative only | on page 1.3 |
| edge | `#7b808a` | Input borders | on white 4.0 |

Blue and red squares differ in hue far more than in lightness (1.4), and remaining squares are faint. So the map is **never the only source**: amount, percentage (to screen readers), status words and a legend always accompany it.

## Type
Schibsted Grotesk (OFL, self-hosted) for everything.

| Role | Size | Weight |
|---|---|---|
| Hero headline | 56 to 150px | 900, tracking -0.055em |
| Screen title | 34 to 60px | 900, -0.04em |
| Big amount | 64 to 132px | 900 |
| Compare code | 56 to 128px, tabular figures | 900 |
| Lead | 19px | 400 |
| Body | 16px | 400 |
| Secondary | 15px | 400 |
| Stat label | 13px | 400 |

Changing numbers use tabular figures in stats and codes. The big amount does not; it sits on its own line so shifting digits move nothing else. Line length stays under about 62 characters.

## Space and shape
- 4px base: 4, 8, 12, 16, 24, 32, 48, 64, 72. The grid and large blocks follow 40px.
- **No rounded corners.** Borders 1px; 2px ink above lists and sections; 6px ink bar on notices.
- No shadows or gradients.

## Components
| Component | Rules |
|---|---|
| Primary button | Blue fill, white text, one per screen |
| Secondary button | 1px ink outline |
| On blue | White fill, blue text |
| Destructive action | Ordinary button plus a confirmation step. Never red |
| Targets | 48px buttons, at least 44px for anything clickable |
| Dropzone | Blue field, red 80px corner, always with "Choose files" and "Choose a folder" buttons |
| File row | Outline sheet = file, solid shape = folder; name truncates, size stays |
| Progress map | 150 squares (30 per row, 20 on phones): blue checked, red moving, ink outline on hold, grey remaining |
| Connection line | Two joined squares plus words: local network, direct, unavailable (relayed later) |
| Problem | Ink "!" square, what happened, what is safe, what to do |
| Notice | White with an ink bar |

## States
No red unless data is moving: paused and reconnecting show held squares in ink outline. Waits with nothing measurable ("finishing") get words, **no progress bar or spinner percentage**.

## Words
Sentence case, plain verbs, the same name for an action throughout. Say what happened and what is safe. Label estimates. No size or speed claims until tested. Never "no servers", "anonymous", or "unlimited". A sender's name is typed by them and labelled unverified. Sentences about planned behaviour (continuing after a drop or restart, sending in the background) must be verified in the built product before anything is published.

## Motion
The hero grid (Part 8 of the instruction): 40px cells, hovered cell blue at 35% at once, previous fades over 900ms, none with reduced motion, a brief single cell on touch. Elsewhere motion only shows change; no entrance animations in the product screens.

## Layout
One breakpoint behaviour at 760px (single column, two stats per row, short navigation) and at 620px (full-width buttons, privacy table stacks). Checked at 320, 360, 390, 768, 1024, 1440 and 1920px, and in landscape at 740×360 and 844×390.

**Offering to send** depends on the device, never on window width: on phones and touch-only devices (`userAgentData.mobile`, or no fine pointer) the hero dropzone and "Send files" are hidden and the copy says sending needs a computer. A narrow desktop window keeps both.
