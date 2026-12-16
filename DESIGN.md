---
name: Koya Talent Operations Bulletin
description: An operations report read like a shipping forecast. Fixed order, plain figures, caveats printed in magenta.
colors:
  chart-white: "#FAFBF8"
  shoal-blue: "#D6E6EE"
  navy-ink: "#14202B"
  slate-ink: "#46566A"
  chart-blue: "#1F4E79"
  overprint-magenta: "#B5126F"
  overprint-wash: "#FBEAF3"
  hairline: "#C5D1D9"
typography:
  large:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "clamp(1.375rem, 1.05rem + 1.1vw, 1.75rem)"
    fontWeight: 400
    lineHeight: 1.35
    letterSpacing: "-0.01em"
    fontFeature: "tnum, lnum"
  large-figure:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "clamp(1.375rem, 1.05rem + 1.1vw, 1.75rem)"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
    fontFeature: "tnum, lnum"
  body:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum, lnum"
  label:
    fontFamily: "Public Sans Variable, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: "0.08em"
rounded:
  none: "0"
spacing:
  gap: "clamp(1rem, 0.6rem + 1.6vw, 2rem)"
  section: "2.5rem"
  block: "1.25rem"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "0.5rem 0.875rem"
    height: "2.5rem"
  button-hover:
    backgroundColor: "{colors.navy-ink}"
    textColor: "{colors.chart-white}"
  button-solid:
    backgroundColor: "{colors.navy-ink}"
    textColor: "{colors.chart-white}"
    rounded: "{rounded.none}"
    padding: "0.5rem 0.875rem"
  button-solid-hover:
    backgroundColor: "{colors.chart-blue}"
  synopsis-field:
    backgroundColor: "{colors.shoal-blue}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "{spacing.gap}"
  caveat-flash:
    backgroundColor: "{colors.overprint-wash}"
    textColor: "{colors.overprint-magenta}"
    rounded: "{rounded.none}"
    padding: "0.625rem 0.875rem"
  input:
    backgroundColor: "{colors.chart-white}"
    textColor: "{colors.navy-ink}"
    rounded: "{rounded.none}"
    padding: "0.5rem 0.625rem"
    height: "2.5rem"
---

# Design System: Koya Talent Operations Bulletin

## Overview

**Creative North Star: "The Forecast Bulletin"**

The report reads like a printed shipping forecast. Each department is a sea area, always read in the same order. The page is a chart-white sheet with navy ink, one shoal-blue tint field for the synopsis, and magenta overprint wherever the data cannot be fully trusted. Nothing is boxed, lifted or rounded. Structure comes from hairline rules, a strict column grid, and weight and case.

Density is high but calm: tabular figures in ruled tables, short prose, and a fixed reading order (masthead, synopsis, areas, risks and actions, breakdowns, notices).

**Key Characteristics:**
- Square corners everywhere; hairline rules, no cards or shadows.
- Two type sizes; hierarchy by weight, case and rule.
- Magenta means "caveat" and nothing else.
- Tabular lining figures throughout.

## Colors

A cool chart palette: near-white paper, navy ink, one blue tint, and a magenta overprint kept for caveats.

### Primary
- **Chart Blue** (chart-blue): focus rings, data bars, the synopsis aside rule, solid-button hover. The only chromatic colour for plain data.

### Tertiary
- **Overprint Magenta** (overprint-magenta): caveats only. Visibility warnings, "small sample" tags, data-notice headings and rule, stale-data stamps. **Overprint Wash** (overprint-wash) is its background for caveat flashes.

### Neutral
- **Chart White** (chart-white): page ground and theme colour.
- **Shoal Blue** (shoal-blue): tint field for the general synopsis and neutral flash messages.
- **Navy Ink** (navy-ink): text, strong section rules, buttons, selection.
- **Slate Ink** (slate-ink): secondary text, labels for figures, flat tendencies, input borders.
- **Hairline** (hairline): row rules and column dividers.

### Named Rules
**The Overprint Rule.** Magenta marks reduced trust, and only that. Never use it for emphasis, brand or decoration.

**The One Tint Rule.** Shoal blue fills the synopsis, so the eye starts there. Other sections sit on bare paper.

## Typography

**Body Font:** Public Sans Variable (with system-ui, sans-serif). One family, no display face.

**Character:** A plain government-issue grotesque. It reads like an official notice, not a marketing page.

### Hierarchy
- **Large** (400, fluid 22–28px, 1.35): the synopsis sentence only, max 46ch.
- **Large figure** (700, same size, 1.15): the lead reading of each area.
- **Label** (700, 15px, uppercase, 0.08em): section and area names (area names at 800), severity words.
- **Body** (400, 15px, 1.5): everything else. Figures in tables at 700. Prose max 72–80ch.

### Named Rules
**The Two Sizes Rule.** Only two font sizes exist. Rank text by weight, case, colour and the rule above it, never by adding a third size.

## Layout

Single column, max 84rem, side padding of the fluid gap. Sections are separated by 2.5rem and open on a 1px navy rule. The three areas sit on one grid of equal columns, with subgrid rows (name, reading, visibility, figures, outlook) so the rows line up across departments. Columns are split by hairlines centred in the gap. Risks and actions split 3:2; breakdowns use three columns.

At 960px and below everything stacks to one column; the areas are separated by navy rules instead of hairlines. At 560px, table rows reflow into two-line grids and the synopsis runs full bleed.

## Elevation & Depth

Flat. There are no shadows anywhere. Depth comes only from the shoal tint field and from rules: navy for section boundaries, hairline for rows. Motion is limited to the opening rule drawing left to right (700ms) and the bulletin settling in (520ms), both on cubic-bezier(0.16, 1, 0.3, 1), and both turned off under reduced motion.

**The Flat Sheet Rule.** If something needs separating, draw a rule. Do not lift it.

## Shapes

All corners are square (border-radius 0, set globally). Borders are 1px. The only heavier strokes are the 3px underline on the selected period and the 2px underline on HIGH severity. Data bars are solid 10px chart-blue strips.

## Components

### Buttons
- **Shape:** square, 1px navy border, min height 2.5rem.
- **Default:** transparent with navy text, weight 600. Hover inverts to navy fill and white text.
- **Solid:** navy fill; hover moves to chart blue.
- **Disabled:** slate text, hairline border, progress cursor.
- **Focus:** 2px chart-blue outline, 2px offset (global).

### Period tabs
Plain text buttons in slate at 600 weight, no box. The selected tab turns navy with a 3px navy underline; the row sits on the masthead rule. Min height 2.75rem.

### Inputs
Square, 1px slate border, paper background, min height 2.5rem. Labels sit above at 600 weight.

### Area column (signature)
Uppercase area name, a slate label over the large figure, a tendency line, the Visibility line (magenta when trust is reduced), a ruled readings table (label, bold figure, tendency with a small inline SVG arrow), then the Outlook prose.

### Overprint tag
An inline 1px magenta outline with magenta text, used for "small sample". This is the system's only bordered inline element; it exists because it is a caveat.

### Ruled lists
Risks and actions are lists split by hairline rules. Actions carry a bold counter in a 2rem gutter. Risk heads pair an uppercase severity word with the department in slate.

### Sign-in cover
The bulletin's cover page. Left (7 of 12): one Large sentence saying what the bulletin is, then a navy-ruled list of the three areas plus "Issued", set like the area names. Right (5 of 12): the sign-in panel on the shoal tint field (the page's one tint, so the eye lands there), heading over a navy rule, full-width solid button with an arrow that nudges on hover, a Show/Hide password toggle, and errors in the caveat flash. At 960px and below it stacks lede, form, areas, so the form stays above the fold on phones; at 560px the panel runs full bleed.

## Do's and Don'ts

### Do:
- **Do** separate with 1px rules: navy-ink between sections, hairline between rows.
- **Do** set every figure in tabular lining numerals, right-aligned, bold in tables.
- **Do** keep the department order fixed: Sales, Project Delivery, People Ops.
- **Do** use inline SVG arrows for tendency and keep the words ("Up 12.5%", "No change") next to them.

### Don't:
- **Don't** round corners or add shadows.
- **Don't** build KPI card grids or boxed tiles; areas are ruled columns.
- **Don't** use magenta for anything except a caveat.
- **Don't** add a third type size or a display face.
- **Don't** add a currency symbol to amounts.
