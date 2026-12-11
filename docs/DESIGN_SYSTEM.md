# Design system: Crossing

2026-12-11. Chosen at the start of Stage 6; replaces direction D. Reference: `design-samples/v2-crossing.html` (source in `design-samples/src/`). Tokens in code: `packages/ui/src/tokens.css`. `screens.html` is still the reference for screen contents and order, not for looks.

## Idea
Two devices and the path between them. A file crosses from your circle to theirs; the page itself travels along that route.

## Colour

| Token | Value | Use | Contrast |
|---|---|---|---|
| lead | `#0a6e52` | Dropzone disc, primary button, checked cells, grid hover at 35% | white on it 6.2 |
| move | `#e4590a` | **Only "moving now"** and the route dot. Never text, buttons or errors | on page 3.2 (graphics only) |
| page | `#e8f2ed` | Background | |
| panel | `#ffffff` | Panels, inputs | |
| soft | `#bfe6d3` | The other side's circle, finished steps | muted on it 5.1 |
| ink | `#0d2a22` | Text, error mark, dark closing section | on page 13.4 |
| muted | `#42605a` | Secondary text | on page 6.0 |
| rule | `#bcd5ca` | Dividers, remaining cells. Decorative only | |
| edge | `#5f8276` | Input borders, dashed paths | |

The "how it works" discs also use peach `#ffd3b3` and pale blue `#cfe0f0`. Colour is never the only signal: amount, status words and a legend accompany the map.

## Type
Bricolage Grotesque (OFL, self-hosted), weights 200 to 800. Headlines 800 with tracking -0.035em to -0.045em; body 16px; lead 19px; changing numbers use tabular figures.

## Shape and space
- Buttons, inputs and chips are capsules; panels 40px radius (28px on phones); devices and steps are circles; progress cells are dots.
- 4px spacing base; the hero grid stays 40px square cells.
- Dashed lines mean "not connected yet", solid lines "connected". No shadows or gradients.

## Components
| Component | Rules |
|---|---|
| Primary button | Lead fill, one per screen; at least 48px tall |
| Secondary button | 1px ink outline |
| Destructive action | Ordinary button plus a confirmation step |
| Dropzone | Lead disc with a dashed ring (`pointer-events:none`), always with "Choose files" and "Choose a folder" |
| Product screen | Your side (panel) and the other side (soft circle) joined by a link; step chips above |
| Progress map | 150 dots (30 per row, 20 on phones): lead checked, orange moving, ink outline on hold, rule remaining |
| Problem | Ink "!" circle, what happened, what is safe, what to do |

## Movement (built in Stage 7, `apps/web/src/landing/`)
- Sideways travel only with a fine pointer, at least 900×640, motion allowed, **and every panel fitting the window**; otherwise ordinary vertical scrolling. Panel sizes are capped by window height.
- A route bar shows the sections; the dot sits on each stop and travels between them.
- Keyboard focus brings its panel into view. Only `:focus-visible`: scrolling on mouse press loses the click.
- Product steps slide sideways (View Transitions, `packages/ui/src/flow/`), instantly where unsupported or with reduced motion.
- Hero grid as Part 8 of the instruction, except the hover colour.

## Words
Sentence case, plain verbs, one name per action. Say what happened and what is safe. Label estimates. No size or speed claims until tested. Never "no servers", "anonymous" or "unlimited". A sender's typed name is labelled unverified. Sentences about planned behaviour must be verified in the built product before publishing.

## Devices
Offering to send depends on the device, never on window width: on phones and touch-only devices sending is hidden and the copy says it needs a computer.
