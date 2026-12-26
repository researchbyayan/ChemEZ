# ChemEZ and BioEZ design guide

Two apps, one family. Someone who knows one app should feel at home in the other within seconds. **The layout, type, spacing, shapes and wording are shared. Only the accent colour, the logo and the subject matter change.**

Copy this file into both apps. When the two disagree, this file wins; when this file is wrong, change it here first, then in both apps.

*Version 2, 25 December 2026. New: glass rules (section 5), the picture quiz step by step (section 8), and what each app has to change (section 12).*

## 1. What makes it ours

1. **The subject is the decoration.** Pictures are real molecules, reactions, cells and organs that the app drew. No stock blobs, abstract gradients, sparkles or robot icons.
2. **One accent, used for meaning.** Green in ChemEZ, purple in BioEZ. It marks where you are, what to press and what you earned. It is never background decoration.
3. **Dark and quiet, one clear action.** A near-black window tinted with the accent, thin lines, and one filled button per view.
4. **Plain words.** A tutor talking to a student, not a product talking about itself.

## 2. Fonts

| Use | Font | Notes |
|---|---|---|
| All text, buttons, headings, tables, pictures | **Inter** (variable, weights 100 to 900) | Bundled in the app. Never rely on the computer having it. |
| The app name beside the logo in the sidebar, nowhere else | **Lexend** | Bundled. |
| Maths and equations | KaTeX fonts | Drawn by KaTeX. |
| SMILES, code | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | |

**Why Inter:** Lexend has no Greek letters, arrows or charge superscripts, so δ, → and Fe³⁺ would change font in the middle of a sentence. Inter keeps chemistry and biology text in one font.

```css
@font-face{font-family:Inter;src:url("./fonts/Inter-Variable.ttf") format("truetype");font-weight:100 900;font-style:normal;font-display:swap}
:root{--font:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-family:var(--font);font-synthesis:style}
```

- `font-synthesis:style` is needed: only the upright file is bundled, and without it italic text (*E*/*Z*, *cis*, species names) would look upright.
- Never write a font name in a component. Use `var(--font)` or inherit. No serif titles.
- Bundle the font licence (SIL OFL 1.1) and list it in About.
- File: `Inter[opsz,wght].ttf` from the Google Fonts repository, `ofl/inter`. SHA-256 `29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031`.

### Sizes

| Token | Size / line | Weight | Use |
|---|---|---|---|
| `--fs-small` | 11.5 / 1.4 | 400 | Tags, dates, counts. Nothing is smaller, except labels inside pictures. |
| `--fs-label` | 12.5 / 1.5 | 400 or 500 | Second-row tabs, field labels, buttons, hints |
| `--fs-body` | 13.5 / 1.6 | 400 | Text in windows, main tabs (500) |
| `--fs-read` | 15 / 1.65 | 400 | Chat answers, flashcards, questions |
| `--fs-title` | 18 / 1.3 | 600, spacing -0.2px | Window and section titles |
| `--fs-score` | 36 / 1.1 | 600, spacing -1px | A result, once per view |

Three weights only: 400, 500, 600. Make things important with size and space, not with bold. Numbers in tables, timers and scores use `font-variant-numeric:tabular-nums`.

## 3. Colour

Components use token names, never a hex value. Swapping this one block turns ChemEZ into BioEZ.

| Token | ChemEZ | BioEZ | Use |
|---|---|---|---|
| `--window` | `#101813` | `#16111d` | Every window (dialog) background |
| `--surface` | `#ffffff05` | `#ffffff05` | Panels, cards, list rows |
| `--surface-2` | `#ffffff0b` | `#ffffff0b` | Quiet buttons, tab track |
| `--line` | `#ffffff1c` | `#ffffff1c` | Ordinary borders |
| `--line-accent` | `#9aefae2e` | `#c49aef2e` | Window, empty panel and second-row tab borders |
| `--text` | `#eef4f0` | `#f0ebf5` | Main text |
| `--text-2` | `#a3b3a9` | `#b0a3bd` | Supporting text |
| `--accent` | `#9aefae` | `#c49aef` | Icons, links, focus ring, progress |
| `--accent-fill` | `#1f7f49` | `#7f35cf` | Selected main tab |
| `--accent-soft` | `#9aefae24` | `#c49aef24` | Selected second-row tab, hover |
| `--btn-top` / `--btn-bottom` | `#20834b` / `#1a6b3d` | `#9a4fe6` / `#7a2fc4` | Main button |

**Meaning colours are the same in both apps**, so right and wrong never depend on which app you are in, and always come with an icon or word:

| Token | Value | Meaning |
|---|---|---|
| `--good` | `#7ee2b0` | Correct |
| `--partial` | `#f5d08f` | Partly correct, hard |
| `--bad` | `#ffb0a9` | Wrong, delete, error |
| `--info` | `#9fdcf2` | Easy, help |

White on both accent fills and both ends of the main buttons is at least 4.5:1. `--text-2` is above 7:1 on its window. Check any new pair before using it.

## 4. Space and shape

- **Spacing:** 4, 8, 12, 16, 24, 36. Nothing in between.
- **Corners:** 8 for controls inside a track, 10 for buttons and fields, 16 for panels and cards, 20 for windows, 999 for second-row tabs, tags and switches. A corner inside another is always the smaller one.
- **Borders:** 1px. A panel never sits inside another panel; an empty page is one panel, not a box in a box.
- **Shadow:** only windows, menus and the main button have one.
- **Motion:** 160ms for colour, 200ms for movement. Nothing bounces or loops, except the small pictures on the home cards. Everything stops with Reduce Motion.

## 5. Glass

Both apps use the same glass engine and the same two settings (glass effects on or off, and window transparency). What must match is **where** glass appears and **how strong** it is. There are three levels, and nothing in between.

| Level | Where | Recipe |
|---|---|---|
| **Shell glass** | Sidebar, message box, the chat top bar when text scrolls under it | Blur `var(--glass-blur)` (follows the user's setting, 20px by default), saturation 1.25, thin light top edge |
| **Floating glass** | Menus, the slash menu, structure and diagram pop-ups, small tools over a picture | Blur 16px, saturation 1.2, background `--glass-float`, border `--line`, corner 12 |
| **Solid** | Every window (Study, Settings, Account, libraries, sign-in) and everything inside it, chat cards, home cards | No blur. `--window` for windows, `--surface` for what sits on them |

| Token | ChemEZ | BioEZ |
|---|---|---|
| `--glass-float` | `#0f1a14f0` | `#150f1af0` |
| `--glass-edge` | `inset 0 1px 0 #ffffff1f` | `inset 0 1px 0 #ffffff1f` |
| `--glass-shell-filter` | `blur(var(--glass-blur,20px)) saturate(1.25)` | the same |
| `--glass-float-filter` | `blur(16px) saturate(1.2)` | the same |
| `--scrim` | `#000000aa` | `#000000aa` |

Rules:

1. **Glass needs something behind it.** Use it only where the desktop, chat or a picture can show through. A blurred panel on a solid window looks the same as a plain one and slows the computer down.
2. **Never glass on glass.** A menu opened from the message box is floating glass; nothing inside it is blurred again.
3. **The scrim behind a window is a plain dark tint,** with no blur.
4. **One light source.** The bright edge is always on top. No coloured glows around panels.
5. **Text stays readable** with a white page or a bright photo behind the window. Floating glass is at least 94% filled for this reason.
6. **Glass effects off:** the sidebar and message box keep their shape and tint, the bending light at the edges disappears, floating glass becomes solid `--window`.
7. **The app's own glass switch decides.** Glass is on by default, also on a computer set to Reduce Transparency, because the person can turn it off in Settings. Text must be readable either way.
8. Always write both `backdrop-filter` and `-webkit-backdrop-filter`, through the tokens, never with a number in a component.

## 6. Parts

### Window
Title at top left, 18/600. Close button at top right. Both apps use the same size for the same window. Study is `min(1080px, 95vw)` by `min(840px, 90vh)`, and content stays in a centred column of at most 820px.

### Main tabs
A full-width track (`--surface-2`, corner 10, padding 3). Tabs share the width equally, 34px high, **icon and word**, 13.5/500. Selected: solid `--accent-fill`, white text, corner 8. Others: no background, `--text-2`.

| Tab | Icon (Font Awesome) |
|---|---|
| Practice | `fa-layer-group` |
| Guide Me | `fa-compass` |
| Progress | `fa-chart-line` |

### Second-row tabs
A centred pill, only as wide as its words: border `--line-accent`, corner 999, padding 3, tabs 30px high, 12.5/400, **words only**. Selected: `--accent-soft` with `--text`. They must look quieter than the main tabs, so it is always clear which row leads.

### Buttons

| Kind | Look | Rule |
|---|---|---|
| Main | `--btn-top` to `--btn-bottom`, white, 34px, corner 10, thin light top edge, soft shadow | **One per view** |
| Quiet | `--surface-2`, `--line`, `--text` | Everything else |
| Danger | Quiet, with `--bad` text | Asks before deleting |
| Icon only | No background until hover | Needs an accessible name |

Main buttons say what happens: Create, Check, Next, Finish. A plus icon goes only on Create. Disabled buttons turn grey and keep readable text; they do not just fade.

### Section header
Title on the left (18/600), at most one action on the right, 36px high. The title says what is on screen. When the page is empty, the action lives in the empty panel instead, never in both places.

### Empty panel
One panel, `--line-accent` border, corner 16, content centred: a 28px accent icon, a title, one or two sentences of at most 420px, then the main button. Say what the feature does for the student, not that there is "nothing here".

### Cards and rows
`--surface`, `--line`, corner 16 for cards and 12 for rows. Hover changes the border to the accent. Cards never lift, tilt or glow, except the home cards, which rise 2px.

### Fields
Dark fill, `--line`, corner 10, 13.5 text, label above. Focus: accent border. Placeholders are examples, not instructions.

### Feedback
A tinted panel in a meaning colour. First line: **Correct** or **Not quite**. Then the reason. Then the next step. Never only a colour or a tick.

### Focus
Every control shows a 2px `--accent` ring when reached by keyboard: 2px outside in the Study window, 2px inside in menus, side lists and other panels that would cut it off. Tabs move with the arrow keys, Home and End.

## 7. The same place, a different subject

| | ChemEZ | BioEZ |
|---|---|---|
| Accent | Green | Purple |
| Practice, third tab | **IUPAC Quiz**: see a structure, give its name | **Diagram Quiz**: see a picture, find the part |
| Picture tool | Structure library | Diagram library |
| Home pictures | Molecules, formulas, mechanisms | Cells, organs, organisms |
| Colour inside pictures | Atom colours (O red, N blue) | Natural tissue colours |
| Words | reaction, structure, mechanism | process, part, organism |

Flashcards, Quizzes, Guide Me, Progress, Settings, Account and sign-in must match: same layout, same order, same button words. Copy one app's screen and change only the words in this table.

## 8. The picture quiz, step by step

IUPAC Quiz and Diagram Quiz are the same screen with a different subject. Neither needs an AI service: pictures and answers always come from the app's own checked library.

1. **Set up.** Title, then one panel: groups as tags with how many each holds (All Groups first), how to answer (IUPAC: Choose the Name or Type the Name), and 5, 10 or 15 questions. One main button: Start.
2. **Question.** "Question 3 of 10" and a thin progress bar. The picture comes next, centred and the biggest thing on screen (about 280px high), on `--surface`. Its description for screen readers never gives the answer away. Answers go below.
3. **Answer.** Four rows with letters A to D, or one text field and Check. Keys 1 to 4 choose. The first answer counts.
4. **Why.** The feedback panel: Correct or Not quite, the right answer in bold, other accepted names, then one sentence that teaches the rule. For a near miss, say what was wrong ("The words are right. Check the numbers."). Then Next, or Finish on the last one.
5. **Score.** The result in `--fs-score`, then the ones missed, each with its picture and answer. Main button Try Again, quiet button Choose Another Group. The result is saved to Progress once.

Home shows each part of Study as a small card with a live picture, all the same size, all from the app's own subject. Hover lifts the card 2px.

## 9. Words

- Titles use Title Case (No Flashcards Yet). Sentences and field labels use sentence case.
- Say "you". Say what happens next. Keep sentences short.
- No em dashes, exclamation marks, "Oops", "seamlessly", "unlock", "supercharge" or "AI-powered".
- Errors say what went wrong and what to do: "The download stopped. Check your internet connection and try again."
- Say **Publik** with a capital P.

## 10. Signs of a generic AI-made interface, and what we do instead

| Avoid | Do |
|---|---|
| Gradient text, glowing blobs, glass on everything | Glass only on the shell and on things that float; solid windows |
| An icon in front of every label | Icons on main tabs, empty panels and actions that need one |
| Small capital labels above every title | A good title |
| Everything in a card, cards inside cards | Space and one thin line |
| Five accent colours | One accent, plus four meaning colours |
| Many almost-equal sizes (13, 13.5, 14, 14.5) | The six sizes above |
| Three buttons that look equally important | One main button |
| Emoji as icons | Font Awesome solid |
| "Welcome back! Ready to learn?" | The thing they came to do |

## 11. Before shipping a screen

- [ ] Put the same screen from both apps side by side. Only colour, logo and subject should differ.
- [ ] One main button. Main tabs louder than second-row tabs.
- [ ] No hex colours or font names inside components.
- [ ] Glass is one of the three levels, and still readable over a bright desktop, and with glass off.
- [ ] Every size, gap and corner comes from this file.
- [ ] Text with δ, →, Fe³⁺, ₂ and an italic word shows one font.
- [ ] Works with the keyboard alone, at 200% zoom and with Reduce Motion.
- [ ] Works in a 760px wide window without sideways scrolling.
- [ ] Empty, loading, error, long-text and finished states all checked.

## 12. Bringing an app into line

1. Bundle Inter, add its licence, and set `--font` and `font-synthesis:style`.
2. Add the colour, size, space and corner tokens with that app's column from section 3.
3. Study window first: main tabs, second row, header, empty panel, buttons.
4. Then the other windows: Settings, Account, sign-in, libraries.
5. Glass last: replace every hand-written blur with the two filter tokens and delete the rest.
6. Older styles may keep their own sizes until their screen is touched. Do not restyle everything at once.

### What each app has today (25 December 2026)

| | ChemEZ | BioEZ |
|---|---|---|
| Body text | Asks for Inter, which was never included | The same |
| Reaction and mechanism cards | A second font (Segoe UI Light or Lexend). Change to Inter | Check any picture text for the same problem |
| Study window | Flat tabs, underlined second row. Change to section 6 | Already has the right layout |
| Third Practice tab | IUPAC Quiz, new | Diagram Quiz, exists |
| Windows | Neutral grey `#181a19`. Change to `--window` | Already tinted |
| Glass on solid windows | None | `.study-glass-panel`, the Guide Me panel, two Diagram Quiz panels, and the diagram window with its scrim. Remove the blur |
| Glowing edges | Around the message box. Keep it to the soft shadow | The same, and on the diagram window |
| Blur strengths in use | About ten, from 8px to 30px. Reduce to the two filters | The same |
