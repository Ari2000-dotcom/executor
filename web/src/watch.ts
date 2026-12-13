// Extra instruments whose live price the screen needs. The server keeps ONE such list and each call replaces it, so
// everyone who needs a price asks here and the whole list is sent together.
import { api } from "./api";

type Item = { exchange: string; token: string };
const wants = new Map<string, Item[]>();
let sent = "";
let allowed = false;

function send(again = false) {
  if (!allowed) return;
  const list = [...new Map([...wants.values()].flat().map((i) => [`${i.exchange}|${i.token}`, { exchange: i.exchange, token: i.token }])).values()].slice(0, 150);
  const key = JSON.stringify(list);
  if (!again && key === sent) return;
  if (!list.length && !sent) return;
  sent = key;
  api.watch(list).catch(() => { sent = ""; });
}
// asked again now and then, so a restarted server or a second browser tab does not leave an alert without prices
setInterval(() => send(true), 30_000);

export function want(owner: string, items: Item[]) { wants.set(owner, items); send(); }
/** nothing is asked for until there is a login to ask with */
export function watching(on: boolean) { if (on !== allowed) { allowed = on; sent = ""; send(); } }
