import { createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import CircleCheck from "lucide-solid/icons/circle-check";
import Eye from "lucide-solid/icons/eye";
import LogIn from "lucide-solid/icons/log-in";
import Network from "lucide-solid/icons/network";
import Pencil from "lucide-solid/icons/pencil";
import Repeat from "lucide-solid/icons/repeat";
import Search from "lucide-solid/icons/search";
import Trash2 from "lucide-solid/icons/trash-2";
import TriangleAlert from "lucide-solid/icons/triangle-alert";
import UserPlus from "lucide-solid/icons/user-plus";
import Users from "lucide-solid/icons/users";
import { api, getAccount, setAccount, type AccountRow } from "../api";
import { useApp } from "../store";
import { queryClient as qc } from "../query";
import { useAccounts } from "../hooks";
import { typed } from "../ext";
import AccountDialog, { BLANK, type Draft } from "../components/AccountForm";
import MarketRuleDialog from "../components/MarketRule";
import DataGrid, { type Col } from "../components/DataGrid";
import { ConfirmDialog } from "../components/Dialogs";
import { Empty } from "../components/ui";

type Tab = "all" | "in" | "out";

export default function AccountsPage() {
  const app = useApp();
  const list = useAccounts();
  const active = getAccount();
  const [form, setForm] = createSignal<Draft | null>(null);
  // whose market order setting is open
  const [rule, setRule] = createSignal<AccountRow | null>(null);
  const [drop, setDrop] = createSignal<AccountRow | null>(null);
  const [code, setCode] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal<string | null>(null);
  const [tab, setTab] = createSignal<Tab>("all");
  const [q, setQ] = createSignal("");

  const refresh = () => qc.invalidateQueries({ queryKey: ["accounts"] });
  const edit = (a: AccountRow) =>
    setForm({ editing: a.id, id: a.id, label: a.label, client: a.client, api_key: "", pin: "", totp_secret: "", broker: a.broker ?? "angel", api_secret: "", mobile: a.mobile ?? "",
      proxy: { address: a.proxy.address, user: a.proxy.user, pass: "", ip: a.proxy.ip, base: a.proxy.base, all: a.proxy.all } });
  const remove = async (a: AccountRow) => {
    try {
      await api.removeAccount(a.id);
      if (a.id === active) setAccount("main"); else refresh();
    } catch (e) { app.fail(e); }
  };
  const login = async (a: AccountRow) => {
    setBusy(a.id);
    try {
      const r = await api.loginAccount(a.id, code()[a.id] ?? "");
      if (r.loginUrl) { location.href = r.loginUrl; return; } // Zerodha signs in on its own page
      app.good("Logged in", a.label); setCode((c) => ({ ...c, [a.id]: "" })); refresh();
    }
    catch (e) { app.fail(e); } finally { setBusy(null); }
  };

  const all = createMemo(() => list.data ?? []);
  const rows = createMemo(() => {
    const words = q().trim().toLowerCase();
    return all().filter((a) => (tab() === "all" || (tab() === "in") === a.loggedIn) && (!words || `${a.label} ${a.client}`.toLowerCase().includes(words)));
  });
  // a long list is shown a hundred at a time
  const [page, setPage] = createSignal(0);
  const pages = () => Math.max(1, Math.ceil(rows().length / 100));
  const at = () => Math.min(page(), pages() - 1);
  const logged = () => all().filter((a) => a.loggedIn).length;
  const tabs = [
    { id: "all" as const, label: "All accounts", n: () => all().length, icon: Users },
    { id: "in" as const, label: "Logged in", n: logged, icon: CircleCheck },
    { id: "out" as const, label: "Needs login", n: () => all().length - logged(), icon: TriangleAlert },
  ];

  const cols: Col<AccountRow>[] = [
    { id: "instrument", head: "Account", size: 230, value: (a) => a.label, cell: (a) => (
      <span class="flex flex-col gap-1 leading-none">
        <span class="font-semibold text-bright">{a().label}{a().id === active && <span class="ml-2 text-[11px] font-medium text-buy">On screen</span>}</span>
        <span class="num text-[11px] text-muted">{a().client || "No client code"}{a().broker === "kite" ? " · Zerodha" : a().broker === "kotak" ? " · Kotak Neo" : ""}{a().main ? " · from .env" : ""}</span>
      </span>
    ) },
    { id: "status", head: "Login", size: 150, value: (a) => (a.loggedIn ? "Logged in" : "Needs login"), cell: (a) => (
      <>{a().loggedIn ? <span class="chip ok">Logged in{a().since ? ` ${a().since}` : ""}</span> : <span class="chip partly">Needs login</span>}</>) },
    { id: "feed", head: "Order updates", size: 128, drop: 2, value: (a) => (a.wsConnected ? 1 : 0), cell: (a) => (
      <span class={a().wsConnected ? "text-up" : "text-muted"}>{a().wsConnected ? "Live" : "Off"}</span>) },
    { id: "proxy", head: "Orders go out from", size: 190, drop: 3, value: (a) => (a.proxy.set ? a.proxy.status?.ip || a.proxy.address : ""), cell: (a) => (
      <>{!a().proxy.set ? <span class="text-muted">This computer</span>
        : a().proxy.status?.problem ? <span class="state text-down" title={a().proxy.status!.problem!}><TriangleAlert size={14} />Proxy problem</span>
        : <span class="state"><Network size={14} class="text-up" /><span class="num">{a().proxy.status?.checked ? a().proxy.status!.ip : "Checking"}</span></span>}</>) },
    { id: "key", head: "API key", size: 96, drop: 1, cell: (a) => <span class="num text-muted">{a().apiKey || "-"}</span> },
    { id: "act", head: "Actions", size: 376, compact: 276, pin: true, align: "right", cell: (a) => (
      <>
        {!a().loggedIn && !a().totpAuto && a().broker !== "kite" && (
          <input class="num totp" placeholder="TOTP" aria-label={`TOTP code for ${a().label}`} inputmode="numeric" maxlength={6} value={code()[a().id] ?? ""}
            onInput={(e) => { const v = typed(e.currentTarget, e.currentTarget.value.replace(/\D/g, "")); setCode((c) => ({ ...c, [a().id]: v })); }}
            onKeyDown={(e) => { if (e.key === "Enter" && (code()[a().id] ?? "").length === 6) login(a()); }} />
        )}
        {!a().loggedIn && (
          <button type="button" class="act act-edit" disabled={busy() === a().id || (a().broker !== "kite" && !a().totpAuto && (code()[a().id] ?? "").length !== 6)} onClick={() => login(a())}><LogIn size={13} />{busy() === a().id ? "Logging in" : "Log in"}</button>
        )}
        {a().id !== active && <button type="button" class="act act-conv" title="Show this account on every page" onClick={() => setAccount(a().id)}><Eye size={13} /><span class="lbl">Show</span></button>}
        <button type="button" class="act act-conv" title="How this account's market orders are sent: as limit orders, chased until filled" onClick={() => setRule(a())}><Repeat size={13} /><span class="lbl">Market orders</span></button>
        {!a().main && <button type="button" class="act act-conv" title="Edit account" onClick={() => edit(a())}><Pencil size={13} /><span class="lbl">Edit</span></button>}
        {!a().main && <button type="button" class="act act-exit" title="Remove account" onClick={() => setDrop(a())}><Trash2 size={13} /></button>}
      </>
    ) },
  ];

  return (
    <div class="page flex h-full flex-col p-1.5">
      <section class="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header class="pane-strip">
          <div class="pane-tabs" role="tablist">
            <For each={tabs}>
              {(t) => (
                <button type="button" role="tab" aria-selected={tab() === t.id} class="pane-tab" onClick={() => setTab(t.id)}>
                  <Dynamic component={t.icon} size={14} />{t.label}<span class={`count ${t.id === "out" && t.n() ? "warn" : tab() === t.id ? "" : "quiet"}`}>{t.n()}</span>
                </button>
              )}
            </For>
          </div>
          <div class="flex-1" />
          <label class="field w-[220px]">
            <Search size={14} />
            <input value={q()} onInput={(e) => setQ(e.currentTarget.value)} placeholder="Search name or client code" aria-label="Search accounts" />
          </label>
          <button type="button" class="btn-primary btn-sm" onClick={() => setForm(BLANK)}><UserPlus size={13} />Add account</button>
        </header>
        <div class="tall-rows min-h-0 flex-1 overflow-y-auto">
          <Show when={list.data} fallback={<Empty>Loading...</Empty>}>
            <DataGrid id="accounts" rows={rows().slice(at() * 100, at() * 100 + 100)} cols={cols} rowId={(a) => a.id} empty="No account matches." />
          </Show>
        </div>
        <Show when={pages() > 1}>
          <footer class="flex items-center justify-end gap-3 border-t border-line px-3 py-1.5 text-[12px]">
            <span class="num text-muted">{at() * 100 + 1} to {Math.min(rows().length, at() * 100 + 100)} of {rows().length}</span>
            <button type="button" class="btn-ghost btn-sm" disabled={at() === 0} onClick={() => setPage(at() - 1)}>Previous</button>
            <button type="button" class="btn-ghost btn-sm" disabled={at() >= pages() - 1} onClick={() => setPage(at() + 1)}>Next</button>
          </footer>
        </Show>
      </section>
      <Show when={rule()} keyed>{(a) => <MarketRuleDialog id={a.id} label={a.label} all={all().map((x) => x.id)} onClose={() => setRule(null)} />}</Show>
      <Show when={form()} keyed>{(start) => <AccountDialog start={start} onClose={() => setForm(null)} onSaved={refresh} />}</Show>
      <Show when={drop()} keyed>
        {(a) => <ConfirmDialog title={`Remove ${a.label}`} action="Remove account" onClose={() => setDrop(null)} onYes={() => remove(a)}
          body={"Its saved login details are deleted from this computer.\nOrders already placed stay at Angel One."} />}
      </Show>
    </div>
  );
}
