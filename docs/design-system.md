[Documentation](README.md) › Design system

# Design system

The interface is plain HTML, CSS and JavaScript, without a framework or a build step. Everything visual starts in [`styles.css`](../apps/panel/public/styles.css).

| Light | Dark |
|---|---|
| ![Dashboard in the light theme](images/dashboard-en.png) | ![Dashboard in the dark theme](images/dashboard-en-dark.png) |

## Colours

Components use only these CSS custom properties, never a colour value. Each holds a light and a dark value through `light-dark()`.

| Property | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#f6f7f9` | `#0f1216` | page |
| `--surface` | `#ffffff` | `#171b21` | cards and panels |
| `--surface-2` | `#eef1f4` | `#1f242c` | tiles inside panels |
| `--border` | `#d5dae1` | `#2e353f` | outlines |
| `--text` | `#1b1f24` | `#e6e9ee` | text |
| `--text-muted` | `#59636e` | `#9aa4b1` | labels, hints |
| `--accent` | `#1f5fbf` | `#7cb0ff` | main buttons, links, chart line |
| `--up` / `--up-bg` | `#17703a` / `#e3f4ea` | `#57d38c` / `#12301f` | working |
| `--warn` / `--warn-bg` | `#8a5300` / `#fff3dc` | `#ffc266` / `#3a2a0d` | attention |
| `--down` / `--down-bg` | `#b42318` / `#fde8e6` | `#ff8a80` / `#3a1714` | down, findings |
| `--neutral` / `--neutral-bg` | `#4b5563` / `#eceff3` | `#b3bcc8` / `#262c35` | paused, unknown |

The theme follows the system. A manual choice is remembered in the browser.

## Type

- **Public Sans** for the interface.
- **JetBrains Mono** for numbers, addresses, header names and secret names.

Both are open source, support Turkish characters and are served from the site itself.

## Accessibility

- Text contrast meets WCAG AA in both themes.
- Colour is never the only signal: states also have a word, charts a summary and a table view.
- Controls are real buttons and links, reachable by keyboard, with a visible focus outline.

## Small screens

- The layout works from 320 px wide. Grid columns are `minmax(0, 1fr)`, so a long name or address wraps instead of widening the page.
- Up to 60rem wide, the overview has a jump menu that stays at the top. A new section needs an `id` and a link in that menu; a test checks this.
- With a touch screen, links and fold-outs get more height.
- Charts are read by a tap or a sideways drag. Dragging up or down scrolls the page.

## Languages

Every text exists in both [`tr.json`](../apps/panel/public/i18n/tr.json) and [`en.json`](../apps/panel/public/i18n/en.json) under the same key. Alert messages are separate, in `packages/core/alerts/messages.js`, because the worker sends them.

## Safe rendering

User data and anything read from a monitored site is inserted with `textContent`. `innerHTML` is not used anywhere; a test fails if it appears.
