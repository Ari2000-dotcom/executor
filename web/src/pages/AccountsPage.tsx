import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleCheck, Eye, LogIn, Network, Pencil, Search, Trash2, TriangleAlert, UserPlus, Users } from "lucide-react";
import { api, getAccount, setAccount, type AccountRow } from "../api";
import { useApp } from "../store";
import { useAccounts } from "../hooks";
import AccountDialog, { BLANK, type Draft } from "../components/AccountForm";
import DataGrid, { type Col } from "../components/DataGrid";
import { ConfirmDialog } from "../components/Dialogs";
import { Empty } from "../components/ui";

type Tab = "all" | "in" | "out";

export default function AccountsPage() {
  const { good, fail } = useApp();
  const qc = useQueryClient();
  const list = useAccounts();
  const active = getAccount();
  const [form, setForm] = useState<Draft | null>(null);
  const [drop, setDrop] = useState<AccountRow | null>(null);
  const [code, setCode] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");

  const refresh = () => qc.invalidateQueries({ queryKey: ["accounts"] });
  const edit = (a: AccountRow) =>
    setForm({ editing: a.id, id: a.id, label: a.label, client: a.client, api_key: "", pin: "", totp_secret: "",
      proxy: { address: a.proxy.address, user: a.proxy.user, pass: "", ip: a.proxy.ip, base: a.proxy.base, all: a.proxy.all } });
  const remove = async (a: AccountRow) => {
    try {
      await api.removeAccount(a.id);
      if (a.id === active) setAccount("main"); else refresh();
    } catch (e) { fail(e); }
  };
  const login = async (a: AccountRow) => {
    setBusy(a.id);
    try { await api.loginAccount(a.id, code[a.id] ?? ""); good("Logged in", a.label); setCode((c) => ({ ...c, [a.id]: "" })); refresh(); }
    catch (e) { fail(e); } finally { setBusy(null); }
  };

  const all = list.data ?? [];
  const words = q.trim().toLowerCase();
  const rows = all.filter((a) => (tab === "all" || (tab === "in") === a.loggedIn) && (!words || `${a.label} ${a.client}`.toLowerCase().includes(words)));
  const logged = all.filter((a) => a.loggedIn).length;
  const tabs = [
    { id: "all" as const, label: "All accounts", n: all.length, icon: Users },
    { id: "in" as const, label: "Logged in", n: logged, icon: CircleCheck },
    { id: "out" as const, label: "Needs login", n: all.length - logged, icon: TriangleAlert },
  ];

  const cols: Col<AccountRow>[] = [
    { id: "instrument", head: "Account", size: 230, value: (a) => a.label, cell: (a) => (
      <>
        <span className="flex flex-col gap-1 leading-none">
          <span className="font-semibold text-bright">{a.label}{a.id === active && <span className="ml-2 text-[11px] font-medium text-buy">On screen</span>}</span>
          <span className="num text-[11px] text-muted">{a.client || "No client code"}{a.main ? " · from .env" : ""}</span>
        </span>
      </>
    ) },
    { id: "status", head: "Login", size: 150, value: (a) => (a.loggedIn ? "Logged in" : "Needs login"), cell: (a) => (
      a.loggedIn ? <span className="chip ok">Logged in{a.since ? ` ${a.since}` : ""}</span>
        : <span className="chip partly">Needs login</span>) },
    { id: "feed", head: "Order updates", size: 128, drop: 2, value: (a) => (a.wsConnected ? 1 : 0), cell: (a) => (
      <span className={a.wsConnected ? "text-up" : "text-muted"}>{a.wsConnected ? "Live" : "Off"}</span>) },
    { id: "proxy", head: "Orders go out from", size: 190, drop: 3, value: (a) => (a.proxy.set ? a.proxy.status?.ip || a.proxy.address : ""), cell: (a) => (
      !a.proxy.set ? <span className="text-muted">This computer</span>
        : a.proxy.status?.problem ? <span className="state text-down" title={a.proxy.status.problem}><TriangleAlert size={14} aria-hidden />Proxy problem</span>
        : <span className="state"><Network size={14} aria-hidden className="text-up" /><span className="num">{a.proxy.status?.checked ? a.proxy.status.ip : "Checking"}</span></span>) },
    { id: "key", head: "API key", size: 96, drop: 1, cell: (a) => <span className="num text-muted">{a.apiKey || "-"}</span> },
    { id: "act", head: "Actions", size: 376, compact: 276, pin: true, align: "right", cell: (a) => (
      <>
        {!a.loggedIn && !a.totpAuto && (
          <input className="num totp" placeholder="TOTP" aria-label={`TOTP code for ${a.label}`} inputMode="numeric" maxLength={6} value={code[a.id] ?? ""}
            onChange={(e) => setCode((c) => ({ ...c, [a.id]: e.target.value.replace(/\D/g, "") }))}
            onKeyDown={(e) => { if (e.key === "Enter" && (code[a.id] ?? "").length === 6) login(a); }} />
        )}
        {!a.loggedIn && (
          <button type="button" className="act act-edit" disabled={busy === a.id || (!a.totpAuto && (code[a.id] ?? "").length !== 6)} onClick={() => login(a)}><LogIn size={13} aria-hidden />{busy === a.id ? "Logging in" : "Log in"}</button>
        )}
        {a.id !== active && <button type="button" className="act act-conv" title="Show this account on every page" onClick={() => setAccount(a.id)}><Eye size={13} aria-hidden /><span className="lbl">Show</span></button>}
        {!a.main && <button type="button" className="act act-conv" title="Edit account" onClick={() => edit(a)}><Pencil size={13} aria-hidden /><span className="lbl">Edit</span></button>}
        {!a.main && <button type="button" className="act act-exit" title="Remove account" onClick={() => setDrop(a)}><Trash2 size={13} aria-hidden /></button>}
      </>
    ) },
  ];

  return (
    <div className="page flex h-full flex-col p-1.5">
      <section className="panel flex min-h-0 flex-1 flex-col overflow-hidden">
        <header className="pane-strip">
          <div className="pane-tabs" role="tablist">
            {tabs.map((t) => (
              <button type="button" role="tab" key={t.id} aria-selected={tab === t.id} className="pane-tab" onClick={() => setTab(t.id)}>
                <t.icon size={14} aria-hidden />{t.label}<span className={`count ${t.id === "out" && t.n ? "warn" : tab === t.id ? "" : "quiet"}`}>{t.n}</span>
              </button>
            ))}
          </div>
          <div className="flex-1" />
          <label className="field w-[220px]">
            <Search size={14} aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or client code" aria-label="Search accounts" />
          </label>
          <button type="button" className="btn-primary btn-sm" onClick={() => setForm(BLANK)}><UserPlus size={13} aria-hidden />Add account</button>
        </header>
        <div className="tall-rows min-h-0 flex-1 overflow-y-auto">
          {!list.data ? <Empty>Loading...</Empty> :
            <DataGrid id="accounts" rows={rows} cols={cols} rowId={(a) => a.id} empty="No account matches." />}
        </div>
      </section>
      {form && <AccountDialog start={form} onClose={() => setForm(null)} onSaved={refresh} />}
      {drop && <ConfirmDialog title={`Remove ${drop.label}`} action="Remove account" onClose={() => setDrop(null)} onYes={() => remove(drop)}
        body={"Its saved login details are deleted from this computer.\nOrders already placed stay at Angel One."} />}
    </div>
  );
}
