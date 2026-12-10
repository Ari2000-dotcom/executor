import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, asError, getAccount, setAccount, type AccountForm, type AccountRow, type ApiError } from "../api";
import { useApp } from "../store";
import { useAccounts } from "../hooks";
import { Badge, Empty, ErrorBox, PageHeader } from "../components/ui";

const BLANK: AccountForm = { label: "", client: "", api_key: "", pin: "", totp_secret: "", proxy: { address: "", user: "", pass: "", ip: "", base: "", all: false } };

const Dot = ({ on, title }: { on: boolean; title: string }) => <span title={title} className={`inline-block h-2 w-2 rounded-full ${on ? "bg-up" : "bg-[#555]"}`} />;

export default function AccountsPage() {
  const { good, fail } = useApp();
  const qc = useQueryClient();
  const list = useAccounts();
  const active = getAccount();
  const [form, setForm] = useState<(AccountForm & { editing?: string }) | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<Record<string, string>>({});
  const [loginBusy, setLoginBusy] = useState<string | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["accounts"] });
  const edit = (a: AccountRow) =>
    setForm({ editing: a.id, id: a.id, label: a.label, client: a.client, api_key: "", pin: "", totp_secret: "",
      proxy: { address: a.proxy.address, user: a.proxy.user, pass: "", ip: a.proxy.ip, base: a.proxy.base, all: a.proxy.all } });

  const save = async () => {
    if (!form) return;
    setBusy(true); setErr(null);
    try {
      const { editing, ...body } = form;
      const r = await api.saveAccount(body);
      good(editing ? "Account saved" : "Account added", `${r.label} (${r.client}). ${r.totpAuto ? "It logs in by itself." : "Log it in with a TOTP code."}`);
      setForm(null); refresh();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };
  const remove = async (a: AccountRow) => {
    if (!confirm(`Remove ${a.label}? Its saved login details are deleted from this computer. Orders already placed stay at Angel One.`)) return;
    try {
      await api.removeAccount(a.id);
      if (a.id === active) setAccount("main"); else refresh();
    } catch (e) { fail(e); }
  };
  const login = async (a: AccountRow) => {
    setLoginBusy(a.id);
    try { await api.loginAccount(a.id, code[a.id] ?? ""); good("Logged in", a.label); setCode((c) => ({ ...c, [a.id]: "" })); refresh(); }
    catch (e) { fail(e); } finally { setLoginBusy(null); }
  };

  const rows = list.data ?? [];
  const setP = (p: Partial<AccountForm["proxy"]>) => setForm((f) => (f ? { ...f, proxy: { ...f.proxy, ...p } } : f));
  const keep = (what: string) => (form?.editing ? `Leave blank to keep the saved ${what}` : "");

  return (
    <div className="page mx-auto max-w-[1100px] px-6 pb-10">
      <PageHeader title="Accounts" sub="Every Angel One account Executor can trade. Each one has its own login and its own proxy, and sends orders on its own, so one account failing never stops another."
        right={<button className="btn-primary" onClick={() => { setErr(null); setForm({ ...BLANK }); }}>Add account</button>} />

      {!list.data ? <Empty>Loading...</Empty> : (
        <div className="space-y-3">
          {rows.map((a) => (
            <div key={a.id} className={`card flex flex-wrap items-center gap-x-6 gap-y-3 ${a.id === active ? "ring-1 ring-focus/60" : ""}`}>
              <div className="min-w-[180px]">
                <div className="flex items-center gap-2 text-[15px] text-bright">{a.label}{a.id === active && <Badge tone="up">showing</Badge>}{a.main && <span className="text-[11px] text-muted">from .env</span>}</div>
                <div className="num text-xs text-muted">{a.client || "no client code yet"} · key {a.apiKey || "-"}</div>
              </div>
              <div className="flex items-center gap-4 text-xs text-muted">
                <span className="flex items-center gap-1.5"><Dot on={a.loggedIn} title="Logged in" />{a.loggedIn ? `Logged in ${a.since ?? ""}` : "Not logged in"}</span>
                <span className="flex items-center gap-1.5"><Dot on={a.wsConnected} title="Order updates" />Orders {a.wsConnected ? "live" : "off"}</span>
                <span className="flex items-center gap-1.5" title={a.proxy.status?.problem || ""}>
                  <Dot on={a.proxy.set && !!a.proxy.status?.checked && !a.proxy.status?.problem} title="Proxy" />
                  {!a.proxy.set ? "No proxy: orders leave from this computer"
                    : a.proxy.status?.problem ? <span className="text-down">Proxy problem: {a.proxy.status.problem}</span>
                    : a.proxy.status?.checked ? `Proxy ${a.proxy.status.ip}` : "Checking the proxy"}
                </span>
              </div>
              <div className="flex-1" />
              {!a.loggedIn && (
                <div className="flex items-center gap-2">
                  {!a.totpAuto && <input className="input num !w-[110px]" placeholder="TOTP code" inputMode="numeric" maxLength={6} value={code[a.id] ?? ""} onChange={(e) => setCode((c) => ({ ...c, [a.id]: e.target.value }))} />}
                  <button className="btn-primary !py-1.5 text-xs" disabled={loginBusy === a.id || (!a.totpAuto && (code[a.id] ?? "").length !== 6)} onClick={() => login(a)}>{loginBusy === a.id ? "Logging in..." : "Log in"}</button>
                </div>
              )}
              <div className="flex items-center gap-2">
                {a.id !== active && <button className="btn-ghost !py-1.5 text-xs" onClick={() => setAccount(a.id)}>Show this account</button>}
                {!a.main && <button className="btn-ghost !py-1.5 text-xs" onClick={() => edit(a)}>Edit</button>}
                {!a.main && <button className="btn-ghost !py-1.5 text-xs text-down" onClick={() => remove(a)}>Remove</button>}
              </div>
            </div>
          ))}
          {rows.length === 1 && <p className="text-[13px] text-muted">Add your other Angel One accounts here. Then pick several of them on the Trade page to send one order to all of them at once.</p>}
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/50 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) setForm(null); }}>
          <div className="card w-full max-w-[560px] space-y-4">
            <div className="text-[16px] text-bright">{form.editing ? "Edit account" : "Add an Angel One account"}</div>
            <label className="block"><span className="label">Name you will recognise</span>
              <input className="input" value={form.label} placeholder="for example Rahul" onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label><span className="label">Client code</span><input className="input num" value={form.client} placeholder="A123456" onChange={(e) => setForm({ ...form, client: e.target.value })} /></label>
              <label><span className="label">PIN</span><input className="input num" type="password" autoComplete="off" value={form.pin} placeholder={keep("PIN")} onChange={(e) => setForm({ ...form, pin: e.target.value })} /></label>
              <label><span className="label">SmartAPI key</span><input className="input num" type="password" autoComplete="off" value={form.api_key} placeholder={keep("key")} onChange={(e) => setForm({ ...form, api_key: e.target.value })} /></label>
              <label><span className="label">TOTP secret (optional)</span><input className="input num" type="password" autoComplete="off" value={form.totp_secret} placeholder={keep("secret") || "lets it log in by itself"} onChange={(e) => setForm({ ...form, totp_secret: e.target.value })} /></label>
            </div>
            <div className="border-t border-line pt-3">
              <div className="sect mb-2">Proxy for this account's orders (optional)</div>
              <p className="mb-3 text-xs text-muted">Angel One accepts orders only from the static IP registered on the API key. If that IP belongs to a proxy you bought, enter it here. With a proxy set, an order either goes through it or is not sent: there is no fallback.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="sm:col-span-2"><span className="label">Proxy address</span><input className="input num" value={form.proxy.address} placeholder="https://proxy.example.com:443" onChange={(e) => setP({ address: e.target.value })} /></label>
                <label><span className="label">Proxy user</span><input className="input" autoComplete="off" value={form.proxy.user} onChange={(e) => setP({ user: e.target.value })} /></label>
                <label><span className="label">Proxy password</span><input className="input" type="password" autoComplete="off" value={form.proxy.pass} placeholder={form.editing ? "Blank keeps the saved one" : ""} onChange={(e) => setP({ pass: e.target.value })} /></label>
                <label className="sm:col-span-2"><span className="label">Static IP registered with Angel One</span><input className="input num" value={form.proxy.ip} placeholder="so Executor can warn if the proxy uses another address" onChange={(e) => setP({ ip: e.target.value })} /></label>
              </div>
              <label className="mt-3 flex cursor-pointer items-center gap-2 text-[13px]">
                <input type="checkbox" className="accent-[#3794ff]" checked={form.proxy.all} onChange={(e) => setP({ all: e.target.checked })} />
                Send every call for this account through the proxy, not only orders
              </label>
            </div>
            <ErrorBox error={err} />
            <p className="text-xs text-muted">PINs and secrets are saved in accounts.json on this computer only. They are never shown again.</p>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy} onClick={save}>{busy ? "Saving..." : "Save"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
