# Stellar Hedge: design system

The web app is a working tool for people who check markets often, usually on screens late at night.
It borrows its look from a racetrack tote board, because the market pays out the same way: stakes go
into one pool and the winning side splits it, so "YES pays 2.50×" is real data, not decoration.

## The one signature element: the photo-finish strip

`src/components/FinishStrip.tsx` puts every oracle reading on one price axis against the market's
line (the finishing post). Use it wherever a price is compared with a line.

- The YES side of the line is tinted mint and the NO side coral; which side is which follows the market's direction.
- Oracle ticks are solid when fresh and dashed when stale; sources with no data are left off.
- The guard's median is the amber bar; a settled market shows its settle price as a filled dot.
- The dashed amber band is the widest spread the guard accepts (`max_spread_bps`), centred on the median.
- Labels move to extra rows when they would touch (row width is measured), and marks slide to new
  prices over 600 ms. That slide is the app's only authored motion.

Do not add other charts, sparklines or rings to stand in for this.

## Colour (dark only; tokens in `src/app/globals.css`)

| Token | Value | Job |
|---|---|---|
| `--ground` | `#0b1612` | page |
| `--shell` | `#0e1c17` | header, table heads |
| `--panel` / `--raised` / `--field` | `#11211b` / `#172b23` / `#0a1511` | panels, hover, inputs and tracks |
| `--line` / `--line-strong` | `#213a30` / `#2f4c40` | rules, borders |
| `--text` / `--muted` / `--faint` | `#ece8dc` / `#a2b3a9` / `#8a9c92` | text, at least 5.2:1 on every surface |
| `--accent` | `#f4b740` | primary actions, live figures, current state, focus ring |
| `--yes` / `--no` | `#66d8a1` / `#ff8a78` | the two sides, never decoration |
| `--wait` | `#9fc4ff` | locked or resolving markets, deposit events |

Status tags use a tinted background with matching text. There are no side bars, gradients or glass.

## Type

Barlow for everything; Barlow Condensed 600 only for large board figures (`.big`, payouts, the median).
All figures use tabular numerals (`.num`). The scale is fixed rem, from 0.72rem labels to a 2.35rem home heading.

## Components

- Buttons: `.btn` plus `primary` (amber), `quiet` (outline), `yes` or `no`, and the `wide` and `small` sizes.
- Selectors: `.seg` segmented controls for asset and direction.
- Data: `.board` rows for market lists and `table.data` for tables; tables scroll inside their panel on phones.
- Feedback: skeleton shimmer for loading, dashed `.empty` blocks that say what to do next, toasts with an icon and a dismiss button.
- Icons are SVGs in `src/components/Icons.tsx`, all with the same 1.6 stroke.

Motion is 150–250 ms ease-out for state changes. It turns off under `prefers-reduced-motion`.
