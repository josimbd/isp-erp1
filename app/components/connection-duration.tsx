import { useEffect, useRef, useState } from "react";
import { connectionDurationDisplay, formatConnectionDuration, type ConnectionHistory } from "../lib/connection-duration";

type ClockSubscriber = { tick: (now: number) => void; visible: boolean };
// Register only from browser effects. SSR never starts a clock or shares a
// request's time with another request.
const subscribers = new Map<HTMLElement, ClockSubscriber>();
let timer: number | undefined;
let observer: IntersectionObserver | undefined;

function publishTime() {
 if (document.visibilityState === "hidden") return;
 const now = Date.now();
 for (const subscriber of subscribers.values()) if (subscriber.visible) subscriber.tick(now);
}
function syncClock() {
 const needed = document.visibilityState !== "hidden" && [...subscribers.values()].some(subscriber => subscriber.visible);
 if (needed && timer === undefined) timer = window.setInterval(publishTime, 1000);
 if (!needed && timer !== undefined) { window.clearInterval(timer); timer = undefined; }
}
function visibilityChanged() { syncClock(); publishTime(); }

function subscribeClock(element: HTMLElement, tick: (now: number) => void) {
 if (subscribers.size === 0) {
  document.addEventListener("visibilitychange", visibilityChanged);
  if (typeof IntersectionObserver !== "undefined") {
   const current = new IntersectionObserver(entries => {
    if (observer !== current) return;
    const now = Date.now();
    for (const entry of entries) {
     const subscriber = subscribers.get(entry.target as HTMLElement);
     if (!subscriber) continue;
     subscriber.visible = entry.isIntersecting;
     if (subscriber.visible && document.visibilityState !== "hidden") subscriber.tick(now);
    }
    syncClock();
   });
   observer = current;
  }
 }
 subscribers.set(element, { tick, visible: !observer });
 observer?.observe(element);
 syncClock();
 // A newly visible row must catch up after a background tab or route change.
 if (!observer && document.visibilityState !== "hidden") tick(Date.now());
 return () => {
  observer?.unobserve(element);
  subscribers.delete(element);
  syncClock();
  if (subscribers.size === 0) {
   observer?.disconnect();
   observer = undefined;
   document.removeEventListener("visibilitychange", visibilityChanged);
  }
 };
}

export function ConnectionDuration({ status, since, history, neverLabel = "Never connected", presentation = "duration" }: {status?: string | null; since?: string | null; history?: ConnectionHistory | null; neverLabel?: string; presentation?: "duration" | "status"}) {
 const [now, setNow] = useState(() => Date.now());
 const element = useRef<HTMLSpanElement>(null);
 // Props may change while this row's clock is paused. Use the current render's
 // time so a newly verified transition is not rejected against an old tick.
 const currentTime = Math.max(now, Date.now());
 const display = connectionDurationDisplay(status, since, history, currentTime);
 const summary = presentation === "status";
 // Uptime uses the supplied current-session start; downtime needs real prior
 // connection evidence. Both reuse one clock for visible rows. Missing start
 // data keeps a static Online label without inventing an uptime from history.
 const duration = display.kind === "duration" ? formatConnectionDuration(display.since, currentTime, summary ? "clock" : "duration") : null;
 const active = duration !== null;
 useEffect(() => {
  if (!active || !element.current) return;
  return subscribeClock(element.current, setNow);
 }, [active, status, since, presentation]);
 if (summary) {
  const state = status === "online" ? "online" : display.kind === "never" ? "never" : duration ? "offline" : "unknown";
  const clockParts = duration?.match(/^(\d{2,})\.(\d{2}\.\d{2}\.\d{2})$/);
  const days = clockParts ? Number(clockParts[1]) : 0;
  const visibleDuration = clockParts && days > 0 ? `${days}d ${clockParts[2]}` : duration;
  const label = state === "online" ? visibleDuration || "Online" : state === "never" ? "Never" : visibleDuration || "Unknown";
  const description = state === "never" ? neverLabel : state === "offline" ? `Offline duration: ${duration} (DD.HH.MM.SS)` : state === "online" ? duration ? `Online uptime: ${duration} (DD.HH.MM.SS)` : "Online" : "Connection history or current status unavailable";
  return <span ref={active ? element : undefined} className="connection-actual-status connection-status-badge connection-status-line" data-connection-status={state} data-connection-history={history?.state} data-day-digits={days > 0 ? String(days).length : undefined} role="status" aria-live="off" aria-label={description} title={description}><span aria-hidden="true">{state === "online" || state === "offline" ? "●" : "○"}</span><span>{label}</span></span>;
 }
 if (display.kind === "never") return <span data-connection-history="never" aria-label={neverLabel} style={{display:"block",fontSize:12,fontWeight:600,color:"var(--jos-muted,#64748b)"}}>{neverLabel}</span>;
 if (!duration) return null;
 return <span ref={element} aria-label={status === "online" ? "Online duration" : "Offline duration"} style={{display:"block",fontSize:12,fontWeight:800,fontVariantNumeric:"tabular-nums",color:status==="online"?"#15803d":"#dc2626"}}>{duration}</span>;
}
