// Run the real component and formatter with deterministic React effect, clock
// and viewport boundaries. No DOM package or real browser is needed by CI.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import * as realJsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function compile(path) {
 const result = ts.transpileModule(fs.readFileSync(path, "utf8"), { fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true });
 assert.equal(result.diagnostics?.length || 0, 0, path + " compiles");
 return result.outputText;
}
const component = compile("app/components/connection-duration.tsx");
const formatter = compile("app/lib/connection-duration.ts");
function fixture({ intersection = true, server = false } = {}) {
 let now = Date.parse("2026-11-23T00:10:00Z"), rendering, timerId = 0;
 const timers = new Map(), listeners = new Map(), observers = [], rows = new Set();
 class Clock extends Date { static now() { return now; } }
 const document = { visibilityState: "visible", addEventListener(event, fn) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(fn); }, removeEventListener(event, fn) { listeners.get(event)?.delete(fn); if (!listeners.get(event)?.size) listeners.delete(event); } };
 const window = { setInterval(fn, ms) { timers.set(++timerId, { fn, ms }); return timerId; }, clearInterval(id) { timers.delete(id); } };
 class Viewport {
  constructor(callback) { this.callback = callback; this.elements = new Set(); this.disconnected = false; observers.push(this); }
  observe(element) { this.elements.add(element); }
  unobserve(element) { this.elements.delete(element); }
  disconnect() { this.elements.clear(); this.disconnected = true; }
 }
 const react = {
  useState(initial) {
   const row = rendering, index = row.cursor++;
   if (!(index in row.hooks)) row.hooks[index] = typeof initial === "function" ? initial() : initial;
   return [row.hooks[index], value => { const next = typeof value === "function" ? value(row.hooks[index]) : value; if (!Object.is(next, row.hooks[index])) { row.hooks[index] = next; row.dirty = true; } }];
  },
  useRef(initial) { const row = rendering, index = row.cursor++; return row.hooks[index] ||= { current: initial }; },
  useEffect(callback, dependencies) {
   const row = rendering, index = row.cursor++, previous = row.effects.get(index);
   if (!previous || dependencies.some((value, i) => !Object.is(value, previous.dependencies[i]))) row.nextEffects.push({ index, callback, dependencies });
  },
 };
 const jsx = (type, props) => ({ type, props });
 const formatExports = {};
 vm.runInNewContext(formatter, { exports: formatExports, Date: Clock, console });
 const imports = { react, "react/jsx-runtime": { jsx, jsxs: jsx }, "../lib/connection-duration": formatExports };
 const exports = {};
 const context = { exports, require: name => { assert.ok(imports[name], "unexpected import " + name); return imports[name]; }, Date: Clock, console };
 if (!server) Object.assign(context, { window, document, ...(intersection ? { IntersectionObserver: Viewport } : {}) });
 vm.runInNewContext(component, context);
 function render(row) {
  row.cursor = 0; row.nextEffects = []; row.dirty = false; row.renders++;
  rendering = row; row.output = exports.ConnectionDuration(row.props); rendering = null;
  if (row.output?.props.ref) row.output.props.ref.current = row.node;
  else for (const hook of row.hooks) if (hook && typeof hook === "object" && "current" in hook) hook.current = null;
  if (!server) for (const effect of row.nextEffects) {
   row.effects.get(effect.index)?.cleanup?.();
   row.effects.set(effect.index, { ...effect, cleanup: effect.callback() });
  }
 }
 function flush() { for (let pass = 0; [...rows].some(row => row.dirty); pass++) { assert.ok(pass < 10, "state updates settle"); for (const row of rows) if (row.dirty) render(row); } }
 function mount(props) { const row = { props, hooks: [], effects: new Map(), node: {}, renders: 0 }; rows.add(row); render(row); flush(); return row; }
 function update(row, props) { row.props = props; render(row); flush(); }
 function unmount(row) { for (const effect of row.effects.values()) effect.cleanup?.(); rows.delete(row); }
 return { timers, listeners, observers, mount, update, unmount,
  advance(ms) { now += ms; for (const { fn, ms: interval } of [...timers.values()]) { assert.equal(interval, 1000, "display retains second precision"); fn(); } flush(); },
  visibility(state) { document.visibilityState = state; for (const fn of listeners.get("visibilitychange") || []) fn(); flush(); },
  viewport(selected, visible) { for (const observer of observers) { const entries = selected.filter(row => observer.elements.has(row.node)).map(row => ({ target: row.node, isIntersecting: visible })); if (entries.length) observer.callback(entries); } flush(); },
  now: () => now,
 };
}

const valid = { status: "online", since: "2026-11-23 00:00:00" };
const connected = {state:"connected",lastConnectedAt:valid.since,lastDisconnectedAt:null};
const never = {state:"never",lastConnectedAt:null,lastDisconnectedAt:null};
let f = fixture();
for (const props of [{ ...valid, status: "unknown" }, { ...valid, status: null }, { status: "online" }, { ...valid, since: "" }, { ...valid, since: "bad date" }, { ...valid, since: "2027-01-01" }]) {
 const row = f.mount(props); assert.equal(row.output, null); f.unmount(row);
}
assert.equal(f.timers.size, 0, "unknown or invalid transitions never start a timer");
assert.equal(f.observers.length, 0, "non-rendered rows never create viewport observers");
assert.equal(f.listeners.size, 0, "non-rendered rows add no document listeners");
const neverRow = f.mount({status:"offline",since:valid.since,history:never});
assert.equal(neverRow.output.props.children,"Never connected");
assert.equal(f.timers.size,0);assert.equal(f.observers.length,0,"Never connected needs no elapsed clock");
f.update(neverRow,{status:"offline",since:valid.since});
assert.equal(neverRow.output,null,"Redacted evidence must not keep a prior Never connected label");
f.update(neverRow,{status:"unknown",since:valid.since,history:never});
assert.equal(neverRow.output.props.children,"Never connected","Explicit historical absence stays separate from live status");
f.unmount(neverRow);

const rows = Array.from({ length: 100 }, () => f.mount(valid));
assert.equal(f.observers.length, 1, "all rows share one viewport observer");
assert.equal(f.timers.size, 0, "offscreen rows do not start clocks before viewport observation");
assert.equal(rows[0].output.props.children, "0d.00.10.00");
f.viewport(rows.slice(0, 10), true);
assert.equal(f.timers.size, 1, "one clock serves all visible rows");
const untouched = rows[50].renders;
f.advance(5_000);
assert.equal(rows[0].output.props.children, "0d.00.10.05", "elapsed time uses wall time rather than counting timer callbacks");
assert.equal(rows[50].renders, untouched, "offscreen rows do not re-render every second");
f.visibility("hidden");
assert.equal(f.timers.size, 0, "background tabs stop the shared timer");
const hiddenRenders = rows[0].renders;
f.advance(60_000);
assert.equal(rows[0].renders, hiddenRenders, "hidden tabs do not update row state");
f.visibility("visible");
assert.equal(f.timers.size, 1);
assert.equal(rows[0].output.props.children, "0d.00.11.05", "foreground resumes with the current duration immediately");
f.viewport(rows.slice(0, 10), false);
assert.equal(f.timers.size, 0, "scrolling all rows out of view stops the timer");
f.advance(30_000);
f.viewport([rows[50]], true);
assert.equal(rows[50].output.props.children, "0d.00.11.35", "newly visible rows catch up immediately");
f.update(rows[50], { ...valid, status: "unknown" });
assert.equal(rows[50].output, null);
assert.equal(f.timers.size, 0, "transition to unknown unsubscribes the visible row");
f.advance(20_000);
f.update(rows[50], { status: "offline", since: new Date(f.now() - 2_000).toISOString(), history: connected });
assert.equal(rows[50].output.props.children, "0d.00.00.02", "new props use current time after the row clock was paused");
f.viewport([rows[50]], true);
assert.equal(f.timers.size, 1);
const oldObserver = f.observers[0];
for (const row of rows) f.unmount(row);
assert.equal(f.timers.size, 0);
assert.equal(f.listeners.size, 0);
assert.equal(oldObserver.disconnected, true);
oldObserver.callback([{ target: rows[0].node, isIntersecting: true }]);
assert.equal(f.timers.size, 0, "late observer callbacks cannot resurrect an unmounted clock");
const replacement = f.mount(valid);
oldObserver.callback([{ target: replacement.node, isIntersecting: true }]);
assert.equal(f.timers.size, 0, "callbacks from a disposed observer cannot update a new route");
f.viewport([replacement], true); assert.equal(f.timers.size, 1); f.unmount(replacement);

f = fixture({ intersection: false });
const fallback = Array.from({ length: 100 }, () => f.mount(valid));
assert.equal(f.timers.size, 1, "browsers without IntersectionObserver still use only one timer");
f.advance(1_000); assert.equal(fallback[99].output.props.children, "0d.00.10.01");
f.visibility("hidden"); assert.equal(f.timers.size, 0);
f.advance(10_000); f.visibility("visible");
assert.equal(fallback[99].output.props.children, "0d.00.10.11");
for (const row of fallback) f.unmount(row);
assert.equal(f.timers.size, 0); assert.equal(f.listeners.size, 0);

f = fixture({ server: true });
const firstRequest = f.mount(valid); assert.equal(firstRequest.output.props.children, "0d.00.10.00");
f.advance(30_000);
const secondRequest = f.mount(valid); assert.equal(secondRequest.output.props.children, "0d.00.10.30");
assert.equal(f.timers.size, 0, "server rendering does not access browser globals or retain a request clock");

// The compact list status is the only status line below the control. Online
// without a current-session start, Never and unavailable history stay static.
const text = node => node == null ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : text(node.props.children);
const unavailable = { state: "unknown", lastConnectedAt: null, lastDisconnectedAt: null };
f = fixture();
const summaryCases = [
 { props: { status: "online" }, state: "online", label: "●Online" },
 { props: { status: "online", history: connected }, state: "online", label: "●Online" },
 { props: { status: "online", since: "bad date", history: never }, state: "online", label: "●Online" },
 { props: { status: "online", since: "2027-01-01", history: connected }, state: "online", label: "●Online" },
 { props: { status: "offline", since: valid.since, history: never }, state: "never", label: "○Never" },
 { props: { status: "offline", since: valid.since, history: unavailable }, state: "unknown", label: "○Unknown" },
 { props: { status: "offline", since: valid.since }, state: "unknown", label: "○Unknown" },
 { props: { status: "unknown", since: valid.since, history: connected }, state: "unknown", label: "○Unknown" },
 { props: { status: "unknown", since: valid.since, history: never }, state: "never", label: "○Never" },
];
const staticRows = summaryCases.map(({props,state,label}) => {
 const row = f.mount({ ...props, presentation: "status" });
 assert.equal(row.output.props["data-connection-status"], state);
 assert.equal(text(row.output), label, "Compact status has one exact visible label");
 assert.equal(row.output.props.role, "status");
 assert.equal(row.output.props["aria-live"], "off", "A ticking clock must not announce every second");
 return row;
});
assert.equal(f.timers.size, 0, "Fallback Online, Never and Unknown require no ticking clock");
assert.equal(f.observers.length, 0, "Static status lines require no viewport observer");
assert.equal(f.listeners.size, 0, "Static status lines add no visibility listener");
const staticRenderCounts = staticRows.map(row => row.renders);
f.advance(60_000);
assert.deepEqual(staticRows.map(row => row.renders), staticRenderCounts, "Static list statuses do not re-render every second");
for (const row of staticRows) f.unmount(row);

// A newly available current-session start activates green uptime. Online and
// offline rows share the same timer; polls and reconnects do not accumulate time.
const uptimeHistory = { state: "connected", lastConnectedAt: new Date(f.now() - 5_000).toISOString(), lastDisconnectedAt: null };
const onlineSummary = f.mount({ status: "online", history: uptimeHistory, presentation: "status" });
assert.equal(text(onlineSummary.output), "●Online", "A recent online observation cannot substitute for the current session start");
const currentStart = new Date(f.now() - 11_050_000).toISOString();
f.update(onlineSummary, { status: "online", since: currentStart, history: uptimeHistory, presentation: "status" });
assert.equal(text(onlineSummary.output), "●00.03.04.10", "Newly supplied current-session start produces green DD.HH.MM.SS uptime");
assert.equal(onlineSummary.output.props["data-connection-status"], "online");
assert.match(onlineSummary.output.props["aria-label"], /Online uptime: 00\.03\.04\.10 \(DD\.HH\.MM\.SS\)/);
assert.equal(f.timers.size, 0, "Known uptime waits for its row to become visible");
const concurrentOffline = f.mount({ status: "offline", since: new Date(f.now() - 123_000).toISOString(), history: { ...connected, lastConnectedAt: new Date(f.now() - 1000_000).toISOString() }, presentation: "status" });
f.viewport([onlineSummary, concurrentOffline], true);
assert.equal(f.timers.size, 1, "Green uptime and red downtime use one shared timer");
f.advance(1_000);
assert.equal(text(onlineSummary.output), "●00.03.04.11");
assert.equal(text(concurrentOffline.output), "●00.00.02.04");
f.visibility("hidden");
assert.equal(f.timers.size, 0);
const pausedUptimeRenders = onlineSummary.renders;
f.advance(62_000);
assert.equal(onlineSummary.renders, pausedUptimeRenders, "Background uptime does not render every second");
f.visibility("visible");
assert.equal(text(onlineSummary.output), "●00.03.05.13", "Foreground uptime catches up from wall time");
assert.equal(text(concurrentOffline.output), "●00.00.03.06");
f.viewport([onlineSummary, concurrentOffline], false);
assert.equal(f.timers.size, 0);
f.advance(7_000);f.viewport([onlineSummary], true);
assert.equal(text(onlineSummary.output), "●00.03.05.20", "Returning to the viewport catches uptime up immediately");
f.update(onlineSummary, { status: "online", since: new Date(f.now() - 2_000).toISOString(), history: uptimeHistory, presentation: "status" });
assert.equal(text(onlineSummary.output), "●00.00.00.02", "A changed current session resets uptime even when status stays online");
f.viewport([onlineSummary], true);f.advance(1_000);
assert.equal(text(onlineSummary.output), "●00.00.00.03");
f.update(onlineSummary, { status: "online", history: uptimeHistory, presentation: "status" });
assert.equal(text(onlineSummary.output), "●Online", "Missing current-session data cannot retain an old uptime");
assert.equal(f.timers.size, 0, "Static fallback does not keep the previous online clock alive");
f.unmount(onlineSummary);f.unmount(concurrentOffline);
assert.equal(f.timers.size, 0);assert.equal(f.listeners.size, 0);

const disconnect = new Date(f.now() - 86_399_000).toISOString();
const previousConnection = { state: "connected", lastConnectedAt: new Date(f.now() - 90_000_000).toISOString(), lastDisconnectedAt: disconnect };
const offlineSummary = f.mount({ status: "offline", since: valid.since, history: previousConnection, presentation: "status" });
assert.equal(text(offlineSummary.output), "●00.23.59.59", "Canonical disconnect, not a later poll, starts the compact clock");
assert.equal(offlineSummary.output.props["data-connection-status"], "offline");
assert.equal(f.timers.size, 0, "An offscreen offline status waits for viewport observation");
f.viewport([offlineSummary], true);
assert.equal(f.timers.size, 1);
f.advance(1_000);
assert.equal(text(offlineSummary.output), "●1d 00.00.00", "DD.HH.MM.SS rolls over correctly at one day");
f.advance(1_000);
assert.equal(text(offlineSummary.output), "●1d 00.00.01", "The real offline clock ticks after rollover");
assert.match(offlineSummary.output.props["aria-label"], /Offline duration: 01\.00\.00\.01 \(DD\.HH\.MM\.SS\)/);
assert.equal(offlineSummary.output.props.title,offlineSummary.output.props["aria-label"],"Day suffix preserves the full accessible time");
assert.equal(offlineSummary.output.props.tabIndex,undefined,"There is no added popup control");
f.update(offlineSummary, { status: "online", history: previousConnection, presentation: "status" });
assert.equal(text(offlineSummary.output), "●Online", "Reconnection shows Online even before uptime arrives");
assert.equal(f.timers.size, 0, "Reconnection unsubscribes the offline clock");
assert.equal(f.listeners.size, 0);
f.update(offlineSummary, { status: "offline", since: disconnect, history: unavailable, presentation: "status" });
assert.equal(text(offlineSummary.output), "○Unknown", "Unavailable evidence cannot retain the previous red timer");
f.update(offlineSummary, { status: "offline", since: disconnect, history: never, presentation: "status" });
assert.equal(text(offlineSummary.output), "○Never", "A default logout cannot invent a prior connection");
assert.equal(f.timers.size, 0);
f.unmount(offlineSummary);

// Also use actual React SSR, so nested dot/label markup and accessibility are
// verified independently of the deterministic hook fixture above.
const renderedAt = Date.parse("2026-11-23T00:10:00Z");
class RenderClock extends Date { static now() { return renderedAt; } }
const realFormat = {}, realComponent = {};
vm.runInNewContext(formatter, { exports: realFormat, Date: RenderClock, console });
const realImports = { react: React, "react/jsx-runtime": realJsx, "../lib/connection-duration": realFormat };
vm.runInNewContext(component, { exports: realComponent, Date: RenderClock, console, require: name => { assert.ok(realImports[name]); return realImports[name]; } });
const summaryHtml = props => renderToStaticMarkup(React.createElement(realComponent.ConnectionDuration, { ...props, presentation: "status" }));
for (const {props,state,label} of summaryCases) {
 const html = summaryHtml(props);
 assert.equal((html.match(/data-connection-status=/g) || []).length, 1, "SSR renders one combined status");
 assert.ok(html.includes(`data-connection-status="${state}"`));
 assert.equal(html.replace(/<[^>]*>/g, ""), label);
}
const uptimeHtml = summaryHtml({ status: "online", since: "2026-11-22T00:09:59Z", history: { ...connected, lastConnectedAt: "2026-11-23T00:09:58Z" } });
assert.equal(uptimeHtml.replace(/<[^>]*>/g, ""), "●1d 00.00.01", "Actual SSR uses current-session uptime instead of the recent last-connected observation");
assert.equal((uptimeHtml.match(/data-connection-status=/g) || []).length, 1);
assert.match(uptimeHtml, /data-connection-status="online"/);
assert.match(uptimeHtml, /aria-label="Online uptime: 01\.00\.00\.01 \(DD\.HH\.MM\.SS\)"/);
const defaultLogout = new Date(renderedAt - 11_050_000).toISOString();
assert.match(summaryHtml({ status: "offline", since: defaultLogout, history: never }), /aria-label="Never connected"/);
assert.equal(realFormat.formatConnectionDuration(defaultLogout, renderedAt, "clock"), "00.03.04.10");
assert.equal(realFormat.formatConnectionDuration(new Date(renderedAt - 100 * 86_400_000).toISOString(), renderedAt, "clock"), "100.00.00.00", "Large day counts do not wrap or truncate");
assert.equal(realFormat.formatConnectionDuration("2027-01-01", renderedAt, "clock"), null, "Future transitions do not produce a clock");
console.log("PASS connection duration clock: 100 rows share one timer/observer; green current-session uptime and red downtime tick together; fallback Online/Never/Unknown stay idle; real SSR, late start, reconnect reset, day rollover, viewport/background catch-up and cleanup.");
await import("./test-never-connected-history.mjs");
