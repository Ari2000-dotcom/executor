# Executor design

A trading terminal that reads at a glance. Plain words, normal capitals, little decoration, no explanatory paragraphs
on screen (put detail in a tooltip).

- Colours and fonts: `src/styles/tokens.css`. Three themes and four fonts, chosen in the Display menu (`src/prefs.ts`).
- Other styles: `src/styles/`. Font files: `src/assets/fonts/`.
- Every table is `components/DataGrid.tsx` (TanStack Table): resize, sort and filter come with it. Icons are from lucide.
- Graphite is measured from VS Code: grey canvas (#3c3c3c) behind dark containers (#1e1e1e), headers #303031, blue status bar.
- Buy / sell: a solid Side badge and a soft row tint (strength in Appearance). Anything that needs explaining gets a `title`;
  `components/Tooltips.tsx` draws it.
- Row actions are filled tints of their colour; Exit all and Cancel all are solid red.
- Orders are grouped by the hour, newest first.
- Column widths never depend on content. Figures and their headings align right, words left.
- Colour means something: blue buy, orange sell, green profit, red loss or danger, amber needs a look.
- What can be done with a row is always visible, never only on hover.
- The order ticket reads top to bottom, and its button states exactly what will be sent.
- Numbers are typed or stepped in `NumBox`. The mouse wheel never changes a value.

## Notifications

Everything worth knowing goes through `notify` (`src/store.tsx`) into the log (`src/notify.ts`). Pop up only what needs
the eye now; problems stay until closed, good news leaves by itself. Every line carries its full date and time.

## Errors

Always title, what happened, what to do, then Angel One's own words last. Never a bare code.
