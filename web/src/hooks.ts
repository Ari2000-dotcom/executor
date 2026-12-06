import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useApp } from "./store";

// One snapshot of orders, positions and the checker's findings. Polled only while logged in.
// The server spaces its calls so Angel One's per second limits are never crossed.
export function useBook() {
  const { loggedIn } = useApp();
  return useQuery({ queryKey: ["book"], queryFn: api.book, enabled: loggedIn, refetchInterval: 3000, retry: false });
}
export function useFunds() {
  const { loggedIn } = useApp();
  return useQuery({ queryKey: ["funds"], queryFn: api.funds, enabled: loggedIn, refetchInterval: 6000, retry: false });
}
