import { useState } from "react";
import { Globe, Hash, KeyRound, Lock, Network, ShieldCheck, Tag, User, UserRound } from "lucide-react";
import { api, asError, type AccountForm, type ApiError } from "../api";
import { useApp } from "../store";
import Field, { FieldGroup } from "./Field";
import { ErrorBox, Modal } from "./ui";

export type Draft = AccountForm & { editing?: string };
export const BLANK: Draft = { label: "", client: "", api_key: "", pin: "", totp_secret: "", proxy: { address: "", user: "", pass: "", ip: "", base: "", all: false } };

/** Add an Angel One account, or change one. */
export default function AccountDialog({ start, onClose, onSaved }: { start: Draft; onClose: () => void; onSaved: () => void }) {
  const { good } = useApp();
  const [form, setForm] = useState<Draft>(start);
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => setForm((f) => ({ ...f, ...p }));
  const setProxy = (p: Partial<AccountForm["proxy"]>) => setForm((f) => ({ ...f, proxy: { ...f.proxy, ...p } }));
  const editing = !!form.editing;
  const saved = editing ? "Saved. Type to replace" : undefined;

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const { editing: was, ...body } = form;
      const r = await api.saveAccount(body);
      good(was ? "Account saved" : "Account added", `${r.label} (${r.client}). ${r.totpAuto ? "It logs in by itself." : "Log it in with a TOTP code."}`);
      onSaved(); onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title={editing ? `Edit ${start.label}` : "Add account"} onClose={onClose} width={580}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <FieldGroup title="Account">
          <Field label="Name" icon={Tag} value={form.label} placeholder="Rahul" autoFocus onChange={(e) => set({ label: e.target.value })} />
          <Field label="Client code" icon={Hash} mono value={form.client} placeholder="A123456" onChange={(e) => set({ client: e.target.value })} />
        </FieldGroup>
        <FieldGroup title="Angel One login" note="Saved in accounts.json on this computer only, and never shown again">
          <Field label="SmartAPI key" icon={KeyRound} mono secret value={form.api_key} placeholder={saved ?? "From My Apps"} onChange={(e) => set({ api_key: e.target.value })} />
          <Field label="PIN" icon={Lock} mono secret value={form.pin} placeholder={saved ?? "4 digits"} onChange={(e) => set({ pin: e.target.value })} />
          <Field className="sm:col-span-2" label="TOTP secret" optional icon={ShieldCheck} mono secret value={form.totp_secret} placeholder={saved ?? "The key behind your authenticator code"}
            hint="With it the account logs in by itself every day." onChange={(e) => set({ totp_secret: e.target.value })} />
        </FieldGroup>
        <details className="border-t border-line pt-3" open={!!start.proxy.address}>
          <summary className="cursor-pointer text-[13px] font-semibold text-bright">Order proxy <span className="font-normal text-muted">· optional</span></summary>
          <p className="mb-3 mt-1.5 text-[12px] text-muted">For a static IP that belongs to a proxy. With a proxy set, an order goes through it or is not sent.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field className="sm:col-span-2" label="Proxy address" icon={Network} mono value={form.proxy.address} placeholder="https://proxy.example.com:443" onChange={(e) => setProxy({ address: e.target.value })} />
            <Field label="Proxy user" icon={User} value={form.proxy.user} onChange={(e) => setProxy({ user: e.target.value })} />
            <Field label="Proxy password" icon={Lock} secret value={form.proxy.pass} placeholder={editing ? "Saved. Type to replace" : ""} onChange={(e) => setProxy({ pass: e.target.value })} />
            <Field className="sm:col-span-2" label="Static IP on the API key" icon={Globe} mono value={form.proxy.ip} placeholder="203.0.113.7" hint="Executor warns if the proxy goes out from a different address." onChange={(e) => setProxy({ ip: e.target.value })} />
          </div>
          <label className="mt-3 flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={form.proxy.all} onChange={(e) => setProxy({ all: e.target.checked })} />
            Send every call through the proxy, not only orders
          </label>
        </details>
        <ErrorBox error={err} />
        <div className="flex items-center gap-2 border-t border-line pt-3">
          <span className="mr-auto flex items-center gap-1.5 text-[11px] text-muted"><UserRound size={13} aria-hidden />Stays on this computer</span>
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary min-w-[96px]" disabled={busy}>{busy ? "Saving..." : editing ? "Save" : "Add account"}</button>
        </div>
      </form>
    </Modal>
  );
}
