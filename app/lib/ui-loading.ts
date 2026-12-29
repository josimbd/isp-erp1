import {createEventBus} from "../../src/core/eventBus";

export type LoadingSource = "navigation" | "submission" | "action";
export type SkeletonKind = "dashboard" | "list";
export type EndLoading = () => void;
const noop = () => {};

/** One store per mounted UI scope; no request payloads, credentials or user ids. */
export function createUiLoadingStore() {
  const scope = Symbol("erp-ui-loading");
  const bus = createEventBus(scope);
  const active = new Map<symbol, LoadingSource>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  bus.on("loading:start", "UI_PORTAL", ({operation, source}) => {
    if (!active.has(operation)) {
      active.set(operation, source);
      notify();
    }
  });
  bus.on("loading:end", "UI_PORTAL", ({operation}) => {
    if (active.delete(operation)) notify();
  });
  function begin(source: LoadingSource, signal?: AbortSignal): EndLoading {
    if (signal?.aborted) return noop;
    const operation = Symbol();
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      signal?.removeEventListener("abort", end);
      // Listeners are called synchronously by createEventBus before it awaits.
      void bus.publish(scope, "loading:end", {operation});
    };
    void bus.publish(scope, "loading:start", {operation, source});
    signal?.addEventListener("abort", end, {once: true});
    if (signal?.aborted) end();
    return end;
  }
  async function run<T>(source: LoadingSource, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const end = begin(source, signal);
    try { return await work(); } finally { end(); }
  }
  return {
    begin, run,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => active.size,
  };
}
export type UiLoadingStore = ReturnType<typeof createUiLoadingStore>;

export function isMutation(method: string | undefined): boolean {
  return !!method && /^(POST|PUT|PATCH|DELETE)$/i.test(method);
}

/** Only route-changing foreground reads get an overlay; search/filter revalidation,
 * mutations, hash changes and background polls retain the current valid content. */
export function routeSkeleton(currentPath: string, nextPath: string | undefined, method?: string): SkeletonKind | null {
  const normalize = (value: string) => value.replace(/\/+$/, "") || "/";
  if (!nextPath || isMutation(method) || normalize(nextPath) === normalize(currentPath)) return null;
  const path = normalize(nextPath);
  if (path === "/" || path === "/dashboard") return "dashboard";
  if (["/customers", "/customers/left", "/customers/inactive-pending", "/billing", "/billing/list",
    "/billing/collections", "/network/online-clients", "/network", "/modules/mikrotik", "/network/devices", "/network/olt-switch",
    "/network/olt-dashboard", "/network/olt-snmp-monitoring"].includes(path)) return "list";
  return null;
}

type Submission = {state: string; formMethod?: string; formAction?: string; formData?: FormData};
/** Match only this submitter's actual authorized route form, not another form
 * or a background refresh. The field discriminator is compared, never stored. */
export function matchesSubmission(navigation: Submission, path: string, field?: readonly [string, string]): boolean {
  if (navigation.state === "idle" || !isMutation(navigation.formMethod) || !navigation.formAction) return false;
  const normalize = (value: string) => value.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";
  if (normalize(navigation.formAction) !== normalize(path)) return false;
  return !field || navigation.formData?.get(field[0]) === field[1];
}
