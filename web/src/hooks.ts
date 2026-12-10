import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useApp } from "./store";
import { useShown } from "./screen";

// One snapshot of orders, positions and the checker's findings. Polled only while logged in.
// The server spaces its calls so Angel One's per second limits are never crossed.
export function useBook() {
  const { loggedIn } = useApp();
  return useQuery({ queryKey: ["book"], queryFn: api.book, subscribed: useShown(), enabled: loggedIn, refetchInterval: 2000, retry: false });
}
export function useFunds() {
  const { loggedIn } = useApp();
  return useQuery({ queryKey: ["funds"], queryFn: api.funds, subscribed: useShown(), enabled: loggedIn, refetchInterval: 6000, retry: false });
}

/** The 3:25 PM square off check over all accounts. It keeps running while the tab is in the background. */
export function useSquareOff() {
  return useQuery({ queryKey: ["squareoff"], queryFn: api.squareOff, refetchInterval: 10000, refetchIntervalInBackground: true, retry: false });
}

/** Every saved account with its login and proxy state. */
export function useAccounts() {
  return useQuery({ queryKey: ["accounts"], queryFn: api.accounts, subscribed: useShown(), refetchInterval: 5000, retry: false });
}
