// What the user chose in the Appearance panel. Kept in this browser and applied to <html> as data- attributes;
// styles/tokens.css and styles/options.css turn each attribute into colours, sizes and layout.
export const CHOICES = {
  // colours
  theme: [["graphite", "Graphite"], ["warm", "Warm"], ["midnight", "Midnight"], ["slate", "Slate"], ["ocean", "Ocean"], ["forest", "Forest"], ["plum", "Plum"], ["coffee", "Coffee"],
    ["light", "Light"], ["paper", "Paper"], ["mist", "Mist"]],
  accent: [["blue", "Blue"], ["teal", "Teal"], ["green", "Green"], ["amber", "Amber"], ["violet", "Violet"]],
  legs: [["blue-orange", "Blue / Orange"], ["blue-red", "Blue / Red"], ["green-red", "Green / Red"], ["teal-purple", "Teal / Purple"]],
  pnl: [["green-red", "Green / Red"], ["blue-red", "Blue / Red"], ["blue-orange", "Blue / Orange"]],
  tint: [["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]],
  contrast: [["soft", "Soft"], ["normal", "Normal"], ["high", "High"]],
  // table
  rows: [["tall", "Extra tall"], ["relaxed", "Tall"], ["roomy", "Standard"], ["compact", "Compact"], ["tight", "Dense"]],
  cell: [["11", "11"], ["12", "12"], ["std", "12.5"], ["13", "13"], ["14", "14"], ["15", "15"]],
  space: [["narrow", "Narrow"], ["normal", "Normal"], ["wide", "Wide"]],
  lines: [["both", "Rows and columns"], ["rows", "Rows only"], ["cols", "Columns only"], ["none", "None"]],
  stripes: [["off", "Off"], ["on", "On"]],
  header: [["plain", "Plain"], ["bold", "Bold"], ["accent", "Coloured"]],
  side: [["block", "Block"], ["text", "Text"]],
  product: [["chip", "Chip"], ["text", "Text"]],
  flash: [["text", "Digits"], ["cell", "Whole cell"], ["off", "Off"]],
  // text
  font: [["inter", "Inter"], ["opensans", "Open Sans"], ["roboto", "Roboto"], ["plex", "IBM Plex"], ["source", "Source Sans"], ["system", "Segoe UI"],
    ["variable", "Segoe Variable"], ["bahnschrift", "Bahnschrift"], ["calibri", "Calibri"], ["verdana", "Verdana"], ["tahoma", "Tahoma"], ["trebuchet", "Trebuchet"], ["arial", "Arial"]],
  digits: [["same", "Same as text"], ["plex", "Plex Mono"], ["jetbrains", "JetBrains"], ["roboto", "Roboto Mono"], ["cascadia", "Cascadia Mono"], ["consolas", "Consolas"], ["courier", "Courier New"]],
  size: [["xsmall", "85%"], ["small", "92%"], ["normal", "100%"], ["large", "112%"], ["xlarge", "125%"], ["huge", "140%"]],
  weight: [["regular", "Regular"], ["medium", "Medium"], ["semibold", "Semibold"]],
  // layout
  gap: [["none", "None"], ["small", "Small"], ["medium", "Medium"], ["wide", "Wide"]],
  corners: [["square", "Square"], ["soft", "Soft"], ["round", "Round"]],
  rail: [["labels", "Icons and names"], ["icons", "Icons only"]],
  cash: [["show", "Show"], ["hide", "Hide"]],
  feeds: [["show", "Show"], ["hide", "Hide"]],
  statusbar: [["show", "Show"], ["hide", "Hide"]],
  motion: [["on", "On"], ["off", "Off"]],
  cursor: [["app", "Executor"], ["system", "Arrow"], ["mac", "Black"], ["web", "Web"]],
} as const;

export type Prefs = { -readonly [K in keyof typeof CHOICES]: (typeof CHOICES)[K][number][0] };
const KEY = "ex-display-3";
const MINE = "ex-display-mine";
export const START: Prefs = {
  theme: "graphite", accent: "blue", legs: "blue-red", pnl: "green-red", tint: "soft", contrast: "normal",
  rows: "roomy", cell: "std", space: "normal", lines: "both", stripes: "off", header: "plain", side: "block", product: "chip", flash: "text",
  font: "inter", digits: "same", size: "normal", weight: "regular",
  gap: "small", corners: "square", rail: "labels", cash: "show", feeds: "show", statusbar: "show", motion: "on", cursor: "app",
};

/** fonts that come with Windows rather than with the app: offered only where the computer has them */
export const NEEDS: Record<string, string> = {
  variable: "Segoe UI Variable Text", bahnschrift: "Bahnschrift", calibri: "Calibri", verdana: "Verdana", tahoma: "Tahoma",
  trebuchet: "Trebuchet MS", arial: "Arial", system: "Segoe UI", cascadia: "Cascadia Mono", consolas: "Consolas", courier: "Courier New",
};

/** ready-made set-ups; each starts from the usual settings */
export const PRESETS: { id: string; name: string; about: string; set: Partial<Prefs> }[] = [
  { id: "standard", name: "Standard", about: "The usual settings", set: {} },
  { id: "dealer", name: "Dealer", about: "Most rows on screen", set: { rows: "tight", cell: "12", space: "narrow", gap: "none", rail: "icons", digits: "plex" } },
  { id: "share", name: "Screen share", about: "Large and clear for an audience", set: { size: "large", rows: "relaxed", cell: "14", weight: "medium", contrast: "high" } },
  { id: "long", name: "Long hours", about: "Soft colours for all day", set: { theme: "warm", contrast: "soft", tint: "off", flash: "off", motion: "off" } },
  { id: "day", name: "Bright room", about: "Light, with strong text", set: { theme: "light", contrast: "high", stripes: "on" } },
  { id: "safe", name: "Colour safe", about: "Blue and orange in place of green and red", set: { legs: "blue-orange", pnl: "blue-orange" } },
];

const clean = (saved: Record<string, unknown>): Prefs =>
  // anything saved that is no longer offered falls back to the usual choice
  Object.fromEntries(Object.entries(CHOICES).map(([k, list]) => [k, list.some(([id]) => id === saved[k]) ? saved[k] : START[k as keyof Prefs]])) as Prefs;
const read = (key: string): Record<string, unknown> | null => {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
};

export const loadPrefs = (): Prefs => clean(read(KEY) ?? {});
export const applyPrefs = (p: Prefs) => Object.assign(document.documentElement.dataset, p);
export const savePrefs = (p: Prefs) => { localStorage.setItem(KEY, JSON.stringify(p)); applyPrefs(p); };
export const loadMine = (): Prefs | null => { const m = read(MINE); return m ? clean(m) : null; };
export const saveMine = (p: Prefs) => localStorage.setItem(MINE, JSON.stringify(p));
export const same = (a: Prefs, b: Prefs) => (Object.keys(CHOICES) as (keyof Prefs)[]).every((k) => a[k] === b[k]);
