import { createQuery } from "./query";
import { api } from "./api";
import { useApp } from "./store";
import { useShown } from "./screen";

// One snapshot of orders, positions and the checker's findings. Polled only while logged in.
// The server spaces its calls so Angel One's per second limits are never crossed.
export function useBook() {
  const app = useApp(), shown = useShown();
  return createQuery(() => ({ queryKey: ["book"], queryFn: api.book, subscribed: shown(), enabled: app.loggedIn, refetchInterval: 2000, retry: false }));
}
export function useFunds() {
  const app = useApp(), shown = useShown();
  return createQuery(() => ({ queryKey: ["funds"], queryFn: api.funds, subscribed: shown(), enabled: app.loggedIn, refetchInterval: 6000, retry: false }));
}

/** The 3:25 PM square off check over all accounts. It keeps running while the tab is in the background. */
export function useSquareOff() {
  return createQuery(() => ({ queryKey: ["squareoff"], queryFn: api.squareOff, refetchInterval: 10000, refetchIntervalInBackground: true, retry: false }));
}

/** Stop losses of every account, as the server last saw them. It keeps running while the tab is in the background. */
export function useScreener() {
  return createQuery(() => ({ queryKey: ["screener"], queryFn: api.screener, refetchInterval: 5000, refetchIntervalInBackground: true, retry: false }));
}

/** Every saved account with its login and proxy state. */
export function useAccounts() {
  const shown = useShown();
  return createQuery(() => ({ queryKey: ["accounts"], queryFn: api.accounts, subscribed: shown(), refetchInterval: 5000, retry: false }));
}
