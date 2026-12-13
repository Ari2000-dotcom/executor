// Reads Angel One's contract code into its parts, for lines that carry only the code (order updates, warnings).
//   NSE          NIFTY 08DEC26 25800 CE       BANKNIFTY 29DEC26 FUT
//   BSE weekly   SENSEX 26 1 08 84200 PE      (year, month as 1-9 O N D, day)
//   BSE monthly  SENSEX 26DEC 84200 PE        (no day in the code)

import { isKite, isKotak } from "./api";

export type Contract = { under: string; expiry: string; strike: string; kind: "CE" | "PE" | "FUT" };

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MON = MONTHS.join("|");
const YY = "(2[4-9]|3\\d)";
const NSE = new RegExp(`^([A-Z&-]+?)(\\d{2})(${MON})${YY}(?:([1-9]\\d*(?:\\.\\d+)?)(CE|PE)|(FUT))$`);
const BSE_MONTH = new RegExp(`^(SENSEX50|SENSEX|BANKEX)${YY}(${MON})(?:([1-9]\\d{3,5})(CE|PE)|(FUT))$`);
const BSE_WEEK = new RegExp(`^(SENSEX50|SENSEX|BANKEX)${YY}([1-9OND])(0[1-9]|[12]\\d|3[01])([1-9]\\d{3,5})(CE|PE)$`);

const month = (m: string) => m[0] + m.slice(1).toLowerCase();

// Zerodha: NIFTY 26DEC 25800 CE (monthly) and NIFTY 26 1 08 25800 CE (weekly: year, month as 1-9 O N D, day)
const KITE_MONTH = new RegExp(`^([A-Z&-]+?)${YY}(${MON})(?:([1-9]\\d*(?:\\.\\d+)?)(CE|PE)|(FUT))$`);
const KITE_WEEK = new RegExp(`^([A-Z&-]+?)${YY}([1-9OND])(0[1-9]|[12]\\d|3[01])([1-9]\\d*(?:\\.\\d+)?)(CE|PE)$`);

function kiteContract(symbol: string): Contract | null {
  let m = KITE_MONTH.exec(symbol);
  if (m) {
    const [, under, year, mm, strike, kind, fut] = m;
    return { under, expiry: `${month(mm)} 20${year}`, strike: strike ?? "", kind: (fut ?? kind) as Contract["kind"] };
  }
  m = KITE_WEEK.exec(symbol);
  if (m) {
    const [, under, year, mm, day, strike, kind] = m;
    return { under, expiry: `${day} ${month(MONTHS["123456789OND".indexOf(mm)])} 20${year}`, strike, kind: kind as "CE" | "PE" };
  }
  return null;
}

export function contractOf(symbol: string): Contract | null {
  // Kotak Neo writes its option codes the way Zerodha does
  if (isKite || isKotak) return kiteContract(symbol);
  let m = BSE_WEEK.exec(symbol);
  if (m) {
    const [, under, year, mm, day, strike, kind] = m;
    const i = "123456789OND".indexOf(mm);
    return { under, expiry: `${day} ${month(MONTHS[i])} 20${year}`, strike, kind: kind as "CE" | "PE" };
  }
  m = BSE_MONTH.exec(symbol);
  if (m) {
    const [, under, year, mm, strike, kind, fut] = m;
    return { under, expiry: `${month(mm)} 20${year}`, strike: strike ?? "", kind: (fut ?? kind) as Contract["kind"] };
  }
  m = NSE.exec(symbol);
  if (m) {
    const [, under, day, mm, year, strike, kind, fut] = m;
    return { under, expiry: `${day} ${month(mm)} 20${year}`, strike: strike ?? "", kind: (fut ?? kind) as Contract["kind"] };
  }
  return null;
}

/** NIFTY 25800 CE · 08 Dec 2026 */
export const contractWords = (c: Contract) => `${[c.under, c.strike, c.kind].filter(Boolean).join(" ")} · ${c.expiry}`;
