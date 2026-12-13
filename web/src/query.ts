// A thin layer between TanStack Query's core and Solid's signals. Unchanged rows keep the same object from one
// poll to the next (structural sharing), so only what really changed is drawn again.
import { QueriesObserver, QueryClient, QueryObserver, type QueryKey } from "@tanstack/query-core";
import { createComputed, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";

export const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 1500 } } });
queryClient.mount();

export type QueryOptions<T> = {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  enabled?: boolean;
  /** false: keep what is there and stop asking, as for a screen that is not showing */
  subscribed?: boolean;
  refetchInterval?: number;
  refetchIntervalInBackground?: boolean;
  retry?: boolean;
  staleTime?: number;
};

export function createQuery<T>(options: () => QueryOptions<T>) {
  const settle = () => queryClient.defaultQueryOptions<T>(options() as never);
  const obs = new QueryObserver<T>(queryClient, settle() as never);
  const [result, setResult] = createSignal(obs.getCurrentResult(), { equals: false });
  const listening = createMemo(() => options().subscribed !== false);
  createComputed(() => {
    const o = settle();
    obs.setOptions(o as never);
    setResult(() => obs.getOptimisticResult(o as never));
  });
  createEffect(() => {
    if (!listening()) return;
    const stop = obs.subscribe((r) => setResult(() => r));
    setResult(() => obs.getCurrentResult());
    onCleanup(stop);
  });
  const data = createMemo(() => result().data as T | undefined);
  const error = createMemo(() => result().error as unknown);
  return {
    get data() { return data(); },
    get error() { return error(); },
    get isError() { return result().isError; },
    get isLoading() { return result().isLoading; },
  };
}

type Answer<T> = { data?: T; error: unknown; isLoading: boolean };

/** A list of queries that can grow and shrink, one for each chosen account. */
export function createQueries<T>(list: () => QueryOptions<T>[]) {
  const settle = () => list().map((o) => queryClient.defaultQueryOptions<T>(o as never));
  const obs = new QueriesObserver(queryClient, []);
  const [results, setResults] = createSignal<Answer<T>[]>([], { equals: false });
  const listening = createMemo(() => list().every((o) => o.subscribed !== false));
  const take = () => setResults(obs.getOptimisticResult(settle() as never, undefined)[0] as unknown as Answer<T>[]);
  createComputed(on(list, () => { obs.setQueries(settle() as never); take(); }));
  createEffect(() => {
    if (!listening()) return;
    const stop = obs.subscribe((r) => setResults(r as unknown as Answer<T>[]));
    take();
    onCleanup(stop);
  });
  return results;
}
