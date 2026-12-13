import { createSignal, Show } from "solid-js";
import Globe from "lucide-solid/icons/globe";
import Hash from "lucide-solid/icons/hash";
import KeyRound from "lucide-solid/icons/key-round";
import Lock from "lucide-solid/icons/lock";
import Network from "lucide-solid/icons/network";
import ShieldCheck from "lucide-solid/icons/shield-check";
import Tag from "lucide-solid/icons/tag";
import User from "lucide-solid/icons/user";
import UserRound from "lucide-solid/icons/user-round";
import { api, asError, type AccountForm, type ApiError } from "../api";
import { useApp } from "../store";
import Field, { FieldGroup } from "./Field";
import { ErrorBox, Modal, Seg } from "./ui";

export type Draft = AccountForm & { editing?: string };
export const BLANK: Draft = { broker: "angel", api_secret: "", mobile: "", label: "", client: "", api_key: "", pin: "", totp_secret: "", proxy: { address: "", user: "", pass: "", ip: "", base: "", all: false } };

/** Add an Angel One, Zerodha or Kotak Neo account, or change one. */
export default function AccountDialog(props: { start: Draft; onClose: () => void; onSaved: () => void }) {
  const app = useApp();
  const start = props.start;
  const [form, setForm] = createSignal<Draft>(start);
  const [err, setErr] = createSignal<ApiError | null>(null);
  const [busy, setBusy] = createSignal(false);
  const set = (p: Partial<Draft>) => setForm((f) => ({ ...f, ...p }));
  const setProxy = (p: Partial<AccountForm["proxy"]>) => setForm((f) => ({ ...f, proxy: { ...f.proxy, ...p } }));
  const editing = !!start.editing;
  const saved = editing ? "Saved. Type to replace" : undefined;
  const kite = () => form().broker === "kite";
  const kotak = () => form().broker === "kotak";

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const { editing: was, ...body } = form();
      const r = await api.saveAccount(body);
      app.good(was ? "Account saved" : "Account added", `${r.label} (${r.client}). ${r.broker === "kite" ? "Log it in to Zerodha from the list." : r.totpAuto ? "It logs in by itself." : "Log it in with a TOTP code."}`);
      props.onSaved(); props.onClose();
    } catch (e) { setErr(asError(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title={editing ? `Edit ${start.label}` : "Add account"} onClose={props.onClose} width={580}>
      <form class="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div>
          <div class="mb-1.5 text-[12px] font-medium text-text">Broker</div>
          <Seg value={form().broker ?? "angel"} onChange={(v) => set({ broker: v })} items={[{ id: "angel", label: "Angel One" }, { id: "kite", label: "Zerodha (Kite)" }, { id: "kotak", label: "Kotak Neo" }]} />
        </div>
        <FieldGroup title="Account">
          <Field label="Name" icon={Tag} value={form().label} placeholder="Rahul" autoFocus onChange={(v) => set({ label: v })} />
          <Field label={kite() ? "Zerodha user ID" : kotak() ? "Client code (UCC)" : "Client code"} icon={Hash} mono value={form().client} placeholder={kite() ? "AB1234" : "A123456"} onChange={(v) => set({ client: v })} />
        </FieldGroup>
        <Show when={kotak()}>
          <FieldGroup title="Kotak Neo login" note="Saved in accounts.json on this computer only, and never shown again">
            <Field label="Access token" icon={KeyRound} mono secret value={form().api_key} placeholder={saved ?? "Neo app, More, Trade API"} onChange={(v) => set({ api_key: v })} />
            <Field label="Mobile number" icon={Hash} mono value={form().mobile ?? ""} placeholder="+91..." onChange={(v) => set({ mobile: v })} />
            <Field label="MPIN" icon={Lock} mono secret value={form().pin} placeholder={saved ?? "6 digits"} onChange={(v) => set({ pin: v })} />
            <Field label="TOTP secret" optional icon={ShieldCheck} mono secret value={form().totp_secret} placeholder={saved ?? "The key behind your authenticator code"}
              hint="With it the account logs in by itself." onChange={(v) => set({ totp_secret: v })} />
          </FieldGroup>
        </Show>
        <Show when={!kotak()}>
        <Show when={kite()} fallback={
          <FieldGroup title="Angel One login" note="Saved in accounts.json on this computer only, and never shown again">
            <Field label="SmartAPI key" icon={KeyRound} mono secret value={form().api_key} placeholder={saved ?? "From My Apps"} onChange={(v) => set({ api_key: v })} />
            <Field label="PIN" icon={Lock} mono secret value={form().pin} placeholder={saved ?? "4 digits"} onChange={(v) => set({ pin: v })} />
            <Field class="sm:col-span-2" label="TOTP secret" optional icon={ShieldCheck} mono secret value={form().totp_secret} placeholder={saved ?? "The key behind your authenticator code"}
              hint="With it the account logs in by itself every day." onChange={(v) => set({ totp_secret: v })} />
          </FieldGroup>
        }>
          <FieldGroup title="Kite Connect app" note="Saved in accounts.json on this computer only, and never shown again">
            <Field label="API key" icon={KeyRound} mono secret value={form().api_key} placeholder={saved ?? "From kite.trade"} onChange={(v) => set({ api_key: v })} />
            <Field label="API secret" icon={Lock} mono secret value={form().api_secret ?? ""} placeholder={saved ?? "From kite.trade"} onChange={(v) => set({ api_secret: v })} />
          </FieldGroup>
          <p class="text-[12px] text-muted">Redirect URL for the app on kite.trade: <b class="num text-text">{location.origin}/kite/callback</b>. You sign in to Zerodha once a day; it cannot log in by itself.</p>
        </Show>
        </Show>
        <details class="border-t border-line pt-3" open={!!start.proxy.address}>
          <summary class="cursor-pointer text-[13px] font-semibold text-bright">Order proxy <span class="font-normal text-muted">· optional</span></summary>
          <p class="mb-3 mt-1.5 text-[12px] text-muted">For a static IP that belongs to a proxy. With a proxy set, an order goes through it or is not sent.</p>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field class="sm:col-span-2" label="Proxy address" icon={Network} mono value={form().proxy.address} placeholder="https://proxy.example.com:443" onChange={(v) => setProxy({ address: v })} />
            <Field label="Proxy user" icon={User} value={form().proxy.user} onChange={(v) => setProxy({ user: v })} />
            <Field label="Proxy password" icon={Lock} secret value={form().proxy.pass} placeholder={editing ? "Saved. Type to replace" : ""} onChange={(v) => setProxy({ pass: v })} />
            <Field class="sm:col-span-2" label="Static IP on the API key" icon={Globe} mono value={form().proxy.ip} placeholder="203.0.113.7" hint="Executor warns if the proxy goes out from a different address." onChange={(v) => setProxy({ ip: v })} />
          </div>
          <label class="mt-3 flex cursor-pointer items-center gap-2 text-[13px]">
            <input type="checkbox" checked={form().proxy.all} onChange={(e) => setProxy({ all: e.currentTarget.checked })} />
            Send every call through the proxy, not only orders
          </label>
        </details>
        <ErrorBox error={err()} />
        <div class="flex items-center gap-2 border-t border-line pt-3">
          <span class="mr-auto flex items-center gap-1.5 text-[11px] text-muted"><UserRound size={13} />Stays on this computer</span>
          <button type="button" class="btn-ghost" onClick={() => props.onClose()}>Cancel</button>
          <button type="submit" class="btn-primary min-w-[96px]" disabled={busy()}>{busy() ? "Saving..." : editing ? "Save" : "Add account"}</button>
        </div>
      </form>
    </Modal>
  );
}
