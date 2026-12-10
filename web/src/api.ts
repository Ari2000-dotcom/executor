// Calls to the local Rust server. Every failure arrives as an ApiError already in plain language.

export type ApiError = { code: string; title: string; message: string; hint: string; broker: string };

const SESSION_CODES = ["AG8001", "AG8002", "AG8003", "AB8050", "AB8051", "AB1010", "AB1011", "SESSION_OVER", "NOT_LOGGED_IN"];

// ---- accounts: every account has its own desk at /a/<id>/..., the main one (from .env) is at /api/...
const ACCOUNT_KEY = "ex-account";
export const getAccount = (): string => localStorage.getItem(ACCOUNT_KEY) || "main";
/** Switch the whole page to another account. The page reloads so nothing of the old account stays on screen. */
export function setAccount(id: string) {
  localStorage.setItem(ACCOUNT_KEY, id);
  location.reload();
}
const GLOBAL = ["/api/accounts", "/api/multi", "/api/squareoff"];
/** The address of a call for one account: /api/x for main, /a/<id>/api/x for the others. Account management is global. */
export const addr = (path: string, account = getAccount()): string =>
  account === "main" || GLOBAL.some((g) => path.startsWith(g)) ? path : `/a/${encodeURIComponent(account)}${path}`;

export async function call<T>(path: string, body?: unknown, account?: string): Promise<T> {
  // Fake data for screen checks. Only the dev server and `npm run demo` can reach this; the real build never does.
  if (import.meta.env.DEV && location.search.includes("demo")) return (await import("./demo")).demoCall(path, body, account ?? getAccount()) as Promise<T>;
  let r: Response;
  try {
    r = await fetch(addr(path, account), body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw { code: "OFFLINE", title: "The Executor program is not running", message: "This page cannot reach the program on your computer.", hint: "Start Executor again, then reload this page.", broker: "" } satisfies ApiError;
  }
  let j: { ok: boolean; data?: T; error?: ApiError };
  try {
    j = await r.json();
  } catch {
    throw { code: "BAD_REPLY", title: "Unexpected answer", message: "The program replied with something unreadable.", hint: "Try again.", broker: "" } satisfies ApiError;
  }
  if (!j.ok) {
    const e = j.error as ApiError;
    // another account's expired login must not disturb the account this page is on
    if (SESSION_CODES.includes(e.code) && (!account || account === getAccount())) window.dispatchEvent(new Event("session-lost"));
    throw e;
  }
  return j.data as T;
}

export const asError = (e: unknown): ApiError =>
  e && typeof e === "object" && "title" in e
    ? (e as ApiError)
    : { code: "UNKNOWN", title: "Something went wrong", message: String((e as Error)?.message ?? e), hint: "Try again.", broker: "" };

// ---- shapes returned by the server
export type Instr = { token: string; symbol: string; name: string; exchange: string; expiry: string; strike: number; lot: number; tick: number; kind: string; freeze: number; max_qty: number };
export type Session = {
  loggedIn: boolean; client: string | null; since: string | null; wsConnected: boolean; feedConnected: boolean;
  saved: { apiKey: string; client: string; pin: boolean; totpAuto: boolean };
  publicIp: string; localIp: string; scrips: number; scripNote: string;
  proxy?: { ip: string; problem: string; checked: boolean; all: boolean } | null;
};
export type Funds = { cash: number; used: number; net: number; m2m: number; raw: Record<string, string> };
export type Order = {
  orderid: string | number; variety: string; ordertype: string; producttype: string; duration: string; price: string | number; triggerprice: string | number;
  quantity: string | number; filledshares: string | number; tradingsymbol: string; transactiontype: "BUY" | "SELL"; exchange: string; symboltoken: string | null;
  averageprice: string | number; updatetime: string; _open: boolean; _note: string; _status: string;
  /** an OCO made in the Angel One app: it has no order number and can only be changed there */
  _app_only?: boolean; uniqueorderid?: string;
  _under: string; _expiry?: string; _strike?: number; _opt: "CE" | "PE" | "FUT" | "EQ"; _lot?: number; _max?: number; _token?: string;
  /** set only in the all-accounts view: whose order this is */
  _acct?: Acct;
};
export type Position = {
  key: string; exchange: string; symbol: string; token: string; product: string; net: number; avg: number; ltp: number; pnl: number; open: boolean;
  buyqty: number; sellqty: number; cfqty?: number; sl_qty: number; oco_qty?: number; base: number; buyavg: number; sellavg: number;
  _under: string; _expiry?: string; _strike?: number; _opt: "CE" | "PE" | "FUT" | "EQ"; _lot?: number; _max?: number;
  _acct?: Acct;
};
/** An account as the rows of the all-accounts view carry it, with its own positions and findings. */
export type Acct = { id: string; label: string; client: string; positions: Position[]; issues: Issue[] };
/** Row ids that stay different when two accounts hold the same contract. */
export const posId = (p: Position) => (p._acct ? `${p._acct.id}:${p.key}` : p.key);
export const orderId = (o: Order) => (o._acct ? `${o._acct.id}:` : "") + String(o.orderid || o.uniqueorderid);
/** Where the book of one account is cached; without an account, the book of the page's own account. */
export const bookKey = (account?: string): string[] => (account ? ["abook", account] : ["book"]);
export type Issue = { level: "danger" | "warn" | "info"; symbol: string; title: string; detail: string };
export type Book = { orders: Order[]; positions: Position[]; total: number; issues: Issue[]; danger: number; warn: number };
/** A GTT rule as Angel One lists it, with the instrument details added. */
export type Gtt = {
  id: string | number; status: string; tradingsymbol: string; symboltoken: string; exchange: string; transactiontype: "BUY" | "SELL"; producttype: string;
  price: string | number; qty: string | number; triggerprice: string | number; stoplossprice?: string | number; stoplosstriggerprice?: string | number; gttType?: string;
  _under: string; _expiry?: string; _strike?: number; _opt: "CE" | "PE" | "FUT" | "EQ"; _lot?: number;
};
export type SlSpec = { trigger: string; price: string };
export type PlaceResult = {
  orders: { orderid: string; qty: number; ms: number }[]; total_ms: number; sliced: boolean; max_per_order: number;
  error: ApiError | null; unsent: number; sl_armed: boolean; unsure?: boolean;
};
export type Trade = { filltime: string; tradingsymbol: string; transactiontype: string; producttype: string; fillsize: string; fillprice: string; tradevalue: string };
export type Holdings = {
  holdings: { tradingsymbol: string; quantity: number | string; averageprice: number; ltp: number; profitandloss: number; pnlpercentage: number }[];
  totalholding: { totalholdingvalue?: number; totalinvvalue?: number; totalprofitandloss?: number; totalpnlpercentage?: number };
};

export type AccountRow = {
  id: string; label: string; client: string; apiKey: string; hasPin: boolean; totpAuto: boolean; main: boolean;
  loggedIn: boolean; since: string | null; wsConnected: boolean;
  proxy: { set: boolean; address: string; user: string; hasPass: boolean; ip: string; base: string; all: boolean; status: { ip: string; problem: string; checked: boolean } | null };
};
export type AccountForm = {
  id?: string; label: string; client: string; api_key: string; pin: string; totp_secret: string;
  proxy: { address: string; user: string; pass: string; ip: string; base: string; all: boolean };
};
export type MultiRow = { account: string; label: string; ok: boolean; data?: PlaceResult; error?: ApiError };
export type MultiResult = { results: MultiRow[]; sent: number; failed: number };

/** After 3:25 PM: what is still open in any account, and which accounts could not be read. */
export type SquareOff = {
  due: boolean; checked: number;
  open: { account: string; label: string; exchange: string; symbol: string; product: string; net: number }[];
  unchecked: { account: string; label: string; reason: string }[];
};

export const api = {
  squareOff: () => call<SquareOff>("/api/squareoff"),
  accounts:() => call<AccountRow[]>("/api/accounts"),
  saveAccount: (b: AccountForm) => call<AccountRow>("/api/accounts", b),
  removeAccount: (id: string) => call<{ removed: string }>(`/api/accounts/${encodeURIComponent(id)}/remove`, {}),
  /** Log one account in, whichever account the page is showing. */
  loginAccount: (id: string, totp: string) => call<{ loggedIn: boolean }>("/api/login", { totp }, id),
  multiPlace: (b: { accounts: string[]; order: unknown; sl?: unknown; qty?: Record<string, number>; allow_duplicate?: boolean }) => call<MultiResult>("/api/multi/place", b),
  session: () => call<Session>("/api/session"),
  login: (b: { api_key: string; client: string; pin: string; totp: string }) => call<{ loggedIn: boolean }>("/api/login", b),
  logout: () => call("/api/logout", {}),
  funds: () => call<Funds>("/api/funds"),
  book: () => call<Book>("/api/book"),
  trades: () => call<Trade[]>("/api/trades"),
  holdings: () => call<Holdings>("/api/holdings"),
  search: (q: string) => call<Instr[]>("/api/search?q=" + encodeURIComponent(q)),
  ltp: (i: Instr) => call<{ ltp: string | number }>(`/api/ltp?exchange=${i.exchange}&symbol=${encodeURIComponent(i.symbol)}&token=${i.token}`),
  check: (o: unknown) => call("/api/order/check", o),
  margin: (o: unknown) => call<{ required: number }>("/api/margin", o),
  place: (o: unknown) => call<PlaceResult>("/api/order/place", o),
  modify: (o: unknown, account?: string) => call("/api/order/modify", o, account),
  cancel: (variety: string, orderid: string, account?: string) => call("/api/order/cancel", { variety, orderid }, account),
  cancelAll: (account?: string) => call<{ results: { ok: boolean; orderid: string; error?: ApiError }[]; app_only?: number }>("/api/order/cancel_all", {}, account),
  exit: (key: string, qty?: number, trim_sl = true, account?: string) =>
    call<{ results: { ok: boolean; symbol: string; error?: ApiError; exited?: number; trimmed?: number; unsent?: number; oco_left?: number }[] }>("/api/exit", { key, qty, trim_sl }, account),
  stoploss: (b: { key: string; trigger: string; price: string; qty?: number; allow_extra?: boolean }, account?: string) => call<{ orders: { orderid: string; qty: number }[]; error: ApiError | null; unsent: number }>("/api/stoploss", b, account),
  gtt: () => call<Gtt[]>("/api/gtt"),
  gttCreate: (b: unknown) => call<{ id: string; warning: string | null }>("/api/gtt/create", b),
  gttModify: (b: unknown) => call<{ id: string; warning: string | null }>("/api/gtt/modify", b),
  gttCancel: (b: { id: string; symboltoken: string; exchange: string }) => call("/api/gtt/cancel", b),
  convert: (key: string, account?: string) => call<{ product: string }>("/api/convert", { key }, account),
  watch: (items: { exchange: string; token: string }[]) => call("/api/feed/watch", { items }),
};

// ---- formatting
export const num = (v: unknown): number => {
  const n = parseFloat(String(v ?? "").replace(/,/g, ""));
  return Number.isNaN(n) ? 0 : n;
};
export const inr = (x: number, d = 2) => Number(x || 0).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
/** A quantity with Indian grouping: 2,34,000. */
export const units = (x: number) => x.toLocaleString("en-IN").replace("-", "−");
// a true minus sign is as wide as a plus, so gains and losses line up
export const sgn = (x: number) => (x > 0 ? "+" : "") + inr(x).replace("-", "\u2212");
export const dash = (x: unknown) => (Math.abs(num(x)) < 0.005 ? "-" : inr(num(x)));

export const KIND: Record<string, string> = { MARKET: "Market", LIMIT: "Limit", STOPLOSS_LIMIT: "SL-L", STOPLOSS_MARKET: "SL-M", OCO_LIMIT: "OCO" };

/** Shown after an exit when an OCO made in the Angel One app is still waiting there. */
export const ocoLeft = (units: number): ApiError => ({
  code: "OCO_LEFT", title: "Check the OCO order in Angel One",
  message: `Make sure the OCO order for ${units} units is gone there. Executor cannot cancel it.`,
  hint: "If it is still there and triggers, it can open a new position.", broker: "",
});
export const PRODUCT: Record<string, string> = { CARRYFORWARD: "Carry forward", INTRADAY: "Intraday", DELIVERY: "Delivery", MARGIN: "Margin" };
export const isDeriv = (ex: string) => ["NFO", "BFO", "MCX"].includes(ex);
export const productPairs = (ex: string): [string, string][] =>
  isDeriv(ex) ? [["Intraday", "INTRADAY"], ["Carry forward", "CARRYFORWARD"]] : [["Intraday", "INTRADAY"], ["Delivery", "DELIVERY"]];

/** Does every typed word appear in the text? So "nifty 25800 ce" finds NIFTY 25800 CE. */
export const found = (query: string, text: string) => query.toLowerCase().split(/\s+/).every((w) => text.toLowerCase().includes(w));

// ---- readable instrument names and dates
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** "08DEC2026" -> sortable number 20261208 */
export const expiryKey = (e?: string) => {
  const m = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(e ?? "");
  return m ? +m[3] * 10000 + (MON.indexOf(m[2]) + 1) * 100 + +m[1] : 0;
};
/** whole days from today in India to "08DEC2026": 0 on expiry day, null when unknown or past */
export const daysLeft = (e?: string, now = Date.now()) => {
  const k = expiryKey(e);
  if (!k) return null;
  const t = new Date(now + 5.5 * 3600_000);
  const days = Math.round((Date.UTC(Math.floor(k / 10000), (Math.floor(k / 100) % 100) - 1, k % 100) - Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())) / 86_400_000);
  return days >= 0 ? days : null;
};
/** "08DEC2026" -> "08 Dec 26" */
export const expiryShort = (e?: string) => {
  const m = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(e ?? "");
  return m ? `${m[1]} ${m[2][0]}${m[2].slice(1).toLowerCase()} ${m[3].slice(2)}` : e || "";
};
type Row = { tradingsymbol?: string; symbol?: string; _under: string; _strike?: number; _opt: string };
/** "NIFTY 25800 CE", "BANKNIFTY FUT" or the plain symbol */
export const niceName = (r: Row) =>
  r._opt === "CE" || r._opt === "PE" ? `${r._under} ${r._strike ? +r._strike : ""} ${r._opt}` : r._opt === "FUT" ? `${r._under} FUT` : (r.tradingsymbol ?? r.symbol ?? "");

/** The pieces of an instrument's name, so the underlying can be emphasised and the rest kept light. */
export const nameParts = (r: Row) => {
  const opt = r._opt === "CE" || r._opt === "PE";
  return opt ? { under: r._under, strike: r._strike ? String(+r._strike) : "", kind: r._opt }
    : r._opt === "FUT" ? { under: r._under, strike: "", kind: "FUT" }
    : { under: r.tradingsymbol ?? r.symbol ?? "", strike: "", kind: "" };
};
