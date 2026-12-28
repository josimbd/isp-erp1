import {createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode} from "react";
import {useFetchers, useLocation, useNavigation} from "react-router";
import {createUiLoadingStore, isMutation, routeSkeleton, type EndLoading, type UiLoadingStore, type SkeletonKind} from "../lib/ui-loading";
import {useUiLanguage} from "../lib/use-ui-language";
import {LoadingSkeleton} from "./LoadingSkeleton";
import "../styles/loading-state.css";

const LoadingContext = createContext<{store: UiLoadingStore | null; route: SkeletonKind | null}>({store: null, route: null});
const idleSnapshot = () => 0;
const emptySubscribe = () => () => {};
const noop = () => {};
/** No singleton: public/staff identity changes discard the former scope. */
export function GlobalLoadingProvider({scope, children}: {scope: string; children: ReactNode}) {
  const store = useMemo(createUiLoadingStore, [scope]);
  const navigation = useNavigation(), location = useLocation(), fetchers = useFetchers();
  const moving = navigation.state !== "idle";
  const movingRef = useRef<{store: UiLoadingStore; end: EndLoading} | null>(null);
  const submitters = useRef(new Map<string, EndLoading>());
  useEffect(() => {
    if (moving && !movingRef.current) movingRef.current = {store, end: store.begin(isMutation(navigation.formMethod) ? "submission" : "navigation")};
    if (!moving && movingRef.current) { movingRef.current.end(); movingRef.current = null; }
  }, [store, moving, navigation.formMethod]);
  useEffect(() => {
    const current = new Set<string>();
    for (const fetcher of fetchers) {
      // Automatic GET fetchers and useRevalidator are also used by live polling.
      // Only observed mutation lifecycle is bridged globally; foreground custom
      // actions opt in explicitly, rather than wrapping window.fetch.
      if (fetcher.state === "idle" || (!isMutation(fetcher.formMethod) && !submitters.current.has(fetcher.key))) continue;
      current.add(fetcher.key);
      if (!submitters.current.has(fetcher.key)) submitters.current.set(fetcher.key, store.begin("submission"));
    }
    for (const [key, end] of submitters.current) if (!current.has(key)) {
      end(); submitters.current.delete(key);
    }
  }, [store, fetchers]);
  useEffect(() => () => {
    if (movingRef.current?.store === store) { movingRef.current.end(); movingRef.current = null; }
    for (const end of submitters.current.values()) end();
    submitters.current.clear();
  }, [store]);
  const route = moving ? routeSkeleton(location.pathname, navigation.location?.pathname, navigation.formMethod) : null;
  return <LoadingContext.Provider value={{store, route}}>{children}<GlobalLoadingProgress/></LoadingContext.Provider>;
}

export function useUiLoading() { return useContext(LoadingContext).store; }
/** Initiating components use their existing request guards; no extra API call is made. */
export function useBeginUiAction() {
  const store = useUiLoading();
  // A standalone preview/test without the root provider keeps its existing behavior.
  return () => store?.begin("action") ?? noop;
}
function useDelayedVisibility(active: boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), 120);
    return () => clearTimeout(timer);
  }, [active]);
  return active && shown;
}

function GlobalLoadingProgress() {
  const {store} = useContext(LoadingContext);
  const count = useSyncExternalStore(store?.subscribe ?? emptySubscribe, store?.getSnapshot ?? idleSnapshot, idleSnapshot);
  const visible = useDelayedVisibility(count > 0);
  const {t} = useUiLanguage();
  return visible ? <div className="erp-loading-progress" role="progressbar" aria-label={t("Loading…")}><span aria-hidden="true"/></div> : null;
}

/** A sibling of existing route contents; no new wrapper changes their selectors.
 * While visible, CSS hides outgoing content without unmounting it, so an aborted
 * navigation does not erase forms, filters or unsaved state. */
export function GlobalRouteSkeleton() {
  const {route} = useContext(LoadingContext);
  const visible = useDelayedVisibility(route !== null);
  return visible && route ? <LoadingSkeleton kind={route} overlay/> : null;
}
