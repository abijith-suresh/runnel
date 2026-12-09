# Motion

How Runnel's UI and site move. The tokens live in `src/tokens.css` and the utilities in
`src/motion.css`. Use them instead of hand-written durations and curves. If a case isn't
covered here, the default is no animation.

Motion has one job: it shows cause and effect. A surface grows out of the button that opened
it, a button gives under the pointer, a new row arrives instead of appearing. Decoration on
something people see a hundred times a day turns into lag.

## When to animate

| Frequency | Example | Rule |
| --- | --- | --- |
| Constant | keyboard shortcuts, arrow keys through a list or menu, typing, focus moving | No motion. State changes on the next frame. |
| Many times a session | hover, row highlight, tab switch | Colour only, `--rn-duration-fast`, or instant. |
| Occasional | menus, selects, dialogs, drawers, toasts | Enter with the utilities below. |
| Rare | first run, empty states, the site's hero | More room for delight, still under 600 ms. |

- Don't animate anything the keyboard triggered for its own sake. Escape closes at once, and
  the menu highlight follows arrow keys with no transition.
- Don't animate on page load in the app. The site may reveal its hero once.
- Nothing loops except loading indicators and the pending status dot.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--rn-duration-fast` | 120 ms | hover and colour, press-in, every exit |
| `--rn-duration-base` | 180 ms | fades: popovers, overlays, inline content |
| `--rn-duration-slow` | 280 ms | drawers and other edge-anchored slides |
| `--rn-ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | enter, exit, fades. The default |
| `--rn-ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | something already on screen moving to a new place |
| `--rn-ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | edge-anchored surfaces |
| `--rn-spring-fast` + `-duration` | stiffness 800, damping 0.7, 330 ms | press release, menus and selects, toasts, indicators |
| `--rn-spring` + `-duration` | stiffness 380, damping 0.8, 420 ms | dialogs, inline enters |
| `--rn-spring-slow` + `-duration` | stiffness 200, damping 0.8, 570 ms | large surfaces and site sections |
| `--rn-press-scale` | 0.97 (0.92 on icon buttons) | `:active` scale |
| `--rn-stagger` | 40 ms | delay between list items |
| `--rn-motion` | 1, or 0 with reduced motion | multiplies every distance and scale offset |
| `--rn-focus-width`, `--rn-focus-offset` | 2 px, 2 px | the focus ring |

Tailwind gets the curves as `ease-out`, `ease-in-out`, `ease-drawer`, `ease-spring-fast`,
`ease-spring` and `ease-spring-slow`. Durations are `duration-(--rn-duration-fast)` and so on.
Plain `transition-colors` already uses `--rn-duration-fast` and `--rn-ease-out`. There is no
`ease-in` on purpose.

## Curves and durations

- Use `--rn-ease-out` by default. It moves most in the first frames, so the UI answers at
  once. Never use `ease-in` for UI: it starts slow and reads as lag.
- Springs are for `transform` only. Opacity and colour must not overshoot, so they always
  take an ease. In one transition, pair them: `opacity var(--rn-duration-base) var(--rn-ease-out), transform var(--rn-spring-duration) var(--rn-spring)`.
- A spring's duration is its settle time. It looks finished well before that: `--rn-spring`
  is 95% of the way there at about 170 ms. Always pass the matching `-duration` token.
- The springs are CSS `linear()` curves sampled from a damped spring, with a cubic-bezier
  fallback swapped out by `@supports`. Damping stays at or above 0.7, so the bounce is at most
  about 5%. If something visibly wobbles, use a slower or more damped token. Don't add one.
- No overshoot on anything pinned to an edge, such as drawers and sheets: a spring there
  opens a gap at the edge. Use `--rn-ease-drawer`.
- UI motion stays under 300 ms of perceived movement. Only the site may run longer, up to
  600 ms, for one-time reveals.

## Enter and exit

- Exits are quicker and plainer than enters: `--rn-duration-fast`, `--rn-ease-out`, a smaller
  offset, no spring.
- Kobalte 2.0 unmounts a surface as soon as it closes, so kit exits are instant today. The
  utilities still style `[data-closed]` for anything that stays mounted. Don't hold a closed
  dialog open with timers to play an exit.
- Never enter from `scale(0)`. Start at 0.96 and opacity 0.
- Popovers, menus and selects grow from their trigger. `rn-popover` reads Kobalte's
  `--kb-popper-content-transform-origin`. Dialogs aren't anchored to anything, so they scale
  from the centre.
- Enters use transitions with `@starting-style`, not keyframes. A transition retargets from
  wherever it is when the state flips; a keyframe animation restarts from zero.

## Press and hover

- Every button, chip and icon button gets `rn-press`. It presses in to `--rn-press-scale` in
  `--rn-duration-fast` and springs back with `--rn-spring-fast` on release.
- Don't put press scale on fields, table rows or large cards.
- Hover changes colour, never position or size. Tailwind's `hover:` variant only applies
  under `@media (hover: hover)`, so touch screens don't get sticky hover. Keep that for
  hand-written CSS too.
- Disabled controls don't press.

## Lists and layout

- Animate `transform` and `opacity` only. Never `width`, `height`, `top`, `left`, `margin` or
  `padding`, and never `transition: all`. The one exception is a Kobalte indicator, which
  sets its own `width` on an absolutely positioned 1 px line.
- A new item enters with `rn-enter`. Stagger with `style="--rn-i: <index>"`. The delay stops
  growing after 6 items, which keeps the whole list in under 300 ms. Stagger must never block
  input.
- Removed items and reordering don't animate. Siblings move into place at once.
- A selection that moves within a list or a segmented control is one indicator that slides
  with `transform` and `--rn-spring-fast`, not a background that blinks from item to item.
  `ListIndicator` does this for vertical lists of `h-8` items, such as the sidebar. It jumps
  when it first appears and under reduced motion.
- On a table row, put the stagger step on the `<tr>` and `rn-enter` on its cells, so the
  enter doesn't fight the row's hover transition.
- In the app, a screen's title is there at once and its content enters. The first screen
  after pairing doesn't animate at all.

## Reduced motion

- With `prefers-reduced-motion: reduce`, `--rn-motion` becomes 0 and spring durations become
  0 ms. Every utility then fades without moving or scaling, and indicators jump.
- Fades stay. They move nothing across the screen and still show that something changed.
- A safety net in `theme.css` stops every keyframe animation. Transitions aren't caught by
  it, so any transform transition you write by hand must use `--rn-motion` or a spring
  duration token, or add `motion-reduce:transition-none`.

## Focus

- `:focus-visible` draws a `--rn-focus-width` accent outline at `--rn-focus-offset`. Fields
  use the accent border plus a 3 px soft ring instead.
- The ring appears at once. Never transition outline, outline-offset or the ring's
  box-shadow: focus moves by keyboard, and keyboard actions don't animate.
- Sticky bars, toasts and overlays must not cover the focused element.

## Loading and pending

- Act optimistically when the server almost always agrees: update the UI at once, then roll
  back with an error toast or offer Undo if it fails.
- A button doing work keeps its label, gets a trailing ellipsis ("Testing…") and is
  disabled. Don't swap in a spinner that changes its width.
- `rn-skeleton` waits 200 ms before showing, so fast loads never flash it, then pulses.
  Once a skeleton shows, keep it for at least 300 ms so it doesn't flicker.
- Content that replaces a skeleton enters with `rn-enter`.

## Toasts

- `rn-toast` rises from below with `--rn-spring-fast`, so a small bounce is visible.
- One line, at most three on screen, 4 s by default. Errors and toasts with an action may
  stay longer.
- A swipe follows the pointer with no transition. A cancelled swipe springs back.
- Toasts confirm. They never carry the only copy of an error the user must act on.

## Utilities

| Class | On | Does |
| --- | --- | --- |
| `rn-press` | buttons, chips, icon buttons | colour transitions plus press scale |
| `rn-popover` | menus, select lists, popovers | fade and grow from the trigger |
| `rn-dialog` | modal content | fade, rise 8 px, grow from the centre |
| `rn-overlay` | backdrops | fade |
| `rn-drawer` | edge drawers | slide from the inline start (`--rn-drawer-from: 100%` for the end) |
| `rn-toast` | toasts | rise and bounce, swipe handling |
| `rn-enter` | rows, inline messages, loaded content | fade and rise 4 px, stagger with `--rn-i` |
| `rn-skeleton` | loading placeholders | delayed fade-in, then a pulse |

The kit components already use them. `npm run gallery -w packages/ui` shows each one, and its
Motion section shows `rn-enter` and `rn-skeleton`.

## Sources

- Emil Kowalski, [Great animations](https://emilkowal.ski/ui/great-animations),
  [You don't need animations](https://emilkowal.ski/ui/you-dont-need-animations) and his
  [animation review standards](https://github.com/emilkowalski/skills/blob/main/skills/review-animations/STANDARDS.md):
  frequency rules, no keyboard animation, ease-out curves, press scale, origin-aware popovers,
  stagger range, hover media query.
- Vercel, [Web Interface Guidelines](https://vercel.com/design/guidelines): transform and
  opacity only, no `transition: all`, interruptible motion, focus rings, loading delays,
  optimistic updates, polite toasts.
- Rauno Freiberg, [Invisible details of interaction design](https://rauno.me/craft/interaction-design):
  little motion on frequent and keyboard actions, motion from the source, interruptibility.
- Apple, [Human Interface Guidelines: Motion](https://developer.apple.com/design/human-interface-guidelines/motion):
  brief feedback, little motion on frequent actions, cancelable motion, optional motion.
- Material Design 3, [motion springs](https://github.com/material-components/material-components-android/blob/master/docs/theming/Motion.md):
  spatial versus effects springs, stiffness by size.
- Josh W. Comeau, [linear() timing function](https://www.joshwcomeau.com/animation/linear-timing-function/):
  `linear()` springs, the `@supports` fallback pattern, settle-time durations.
- Emil Kowalski cites Raycast, whose launcher opens and closes with no animation, as the model
  for keyboard-first surfaces.
