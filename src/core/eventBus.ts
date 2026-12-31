/** One bus per verified installation or authorized UI subscription. No global subscribers. */
export const modules = ["AUTH", "CLIENT_POP", "BILLING", "MIKROTIK_API", "OLT_SNMP",
  "SMS_SWITCH", "ATTENDANCE", "UI_PORTAL"] as const
export type ModuleName = typeof modules[number]
export type Failure = Readonly<{module: ModuleName, timestamp: string, tag: string}>
export function failure(module: ModuleName): Failure {
  return Object.freeze({module, timestamp: new Date().toISOString(), tag: "[" + module + "]"})
}
export function report(entry: Failure) {
  // Never log provider responses, subscriber identifiers or raw exception text.
  console.error(entry.tag, entry.timestamp)
}

// These observation-only events carry no customer, POP, invoice or provider
// identifiers. No financial or device action may subscribe to this lane.
const committedPhases = {
  BILL_PAID: "invoice_paid",
  CLIENT_CREATED: "record_committed",
  PPPOE_EXPIRED: "off_requested",
} as const
type CommittedEvents = { [K in keyof typeof committedPhases]: {phase: typeof committedPhases[K]} }
export type CommittedEvent = keyof CommittedEvents
const observerDeadlineMs = 3000

export type Events<Optics = unknown, Metrics = unknown> = {
  // Browser-only lifecycle events: the UI uses its own Symbol-scoped bus.
  // Never publish form data, identities, URLs or provider responses here.
  "loading:start": {operation: symbol, source: "navigation" | "submission" | "action"}
  "loading:end": {operation: symbol}
  "ui:refresh": {reason:"timer"|"customer"|"manual"}
  CLIENT_UPDATED: Record<string,never>
  SETTINGS_SAVED: Record<string,never>
  PACKAGE_UPDATED: Record<string,never>
  MENU_PUBLISHED: Record<string,never>
  CIRCUIT_OPEN: {module:"MIKROTIK_API"|"OLT_SNMP"|"SMS_SWITCH"}
  BILLING_PAYMENT_SUCCESS: {paymentId: number, customerId: number, invoiceId: number}
  CLIENT_CONNECTED: {customerId: number}
  BILLING_DUE: {customerId: number, invoiceId: number}
  MONTHLY_BILL_QUEUED: {noticeId: number}
  TICKET_UPDATE_QUEUED: {noticeId: number}
  CLIENT_EXPIRED: {customerId: number, routerId?: number}
  OLT_TELEMETRY_UPDATED: {samples: Optics}
  ROUTER_LIVE_METRICS: {routerId: number, readings: Metrics}
}
type Handler<P> = (value: Readonly<P>, signal?: AbortSignal) => void | Promise<void>
export function createEventBus<Optics = unknown, Metrics = unknown>(
  scope: string | symbol,
  observe: Handler<Failure> = report,
) {
  if (!scope || (typeof scope === "string" && !scope.trim())) throw Error("Missing event scope")
  type E = Events<Optics, Metrics> & CommittedEvents
  const subscriptions = new Map<keyof E, Map<ModuleName, Handler<never>>>()
  function on<K extends keyof E>(event: K, module: ModuleName, listener: Handler<E[K]>) {
    if (Object.hasOwn(committedPhases,event)&&module!=="UI_PORTAL") throw Error("Observation is restricted to summary projections")
    const group = subscriptions.get(event) ?? new Map<ModuleName, Handler<never>>()
    if (group.has(module)) throw Error("Duplicate event subscriber " + module)
    group.set(module, listener)
    subscriptions.set(event, group)
    return () => { if (group.get(module) === listener) group.delete(module) }
  }
  async function publish<K extends keyof E>(source: string | symbol, event: K, value: E[K]) {
    if (scope !== source) throw Error("Invalid event scope")
    const handlers = Array.from(subscriptions.get(event) ?? [])
    if (Object.hasOwn(committedPhases,event)) {
      const phase=committedPhases[event as CommittedEvent]
      if (!value || Object.keys(value).length!==1 || !("phase" in value) || value.phase!==phase) throw Error("Invalid observation")
      const safe=Object.freeze({phase}) as Readonly<E[K]>
      return Promise.all(handlers.map(async ([module, handler]) => {
        const controller=new AbortController()
        let timer:ReturnType<typeof setTimeout>|undefined
        const task=Promise.resolve().then(()=>(handler as Handler<E[K]>)(safe,controller.signal)).then(()=>true,()=>false)
        const deadline=new Promise<boolean>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(false)},observerDeadlineMs)})
        const ok=await Promise.race([task,deadline])
        clearTimeout(timer)
        if(!ok){
          const entry=failure(module)
          // Diagnostics never extend the observation deadline. An uncooperative
          // listener may finish later; this lane is not a delivery receipt.
          void Promise.resolve().then(()=>observe(entry)).catch(()=>report(entry))
        }
        return {module,ok}
      }))
    }
    return Promise.all(handlers.map(async ([module, handler]) => {
      try {
        await (handler as Handler<E[K]>)(Object.freeze({...value}))
        return {module, ok: true}
      } catch {
        const entry = failure(module)
        try { await observe(entry) } catch { report(entry) }
        return {module, ok: false}
      }
    }))
  }
  return {on, publish}
}

/** Scope is tied to one mounted RBAC-filtered view and discarded on access changes. */
export function liveState<O, R>() {
  const scope = Symbol()
  const bus = createEventBus<O, R>(scope)
  let optics: O | undefined
  let router: Events<O, R>["ROUTER_LIVE_METRICS"] | undefined
  bus.on("OLT_TELEMETRY_UPDATED", "OLT_SNMP", value => { optics = value.samples })
  bus.on("ROUTER_LIVE_METRICS", "MIKROTIK_API", value => { router = value })
  return {
    on: bus.on,
    optics: (samples: O) => bus.publish(scope, "OLT_TELEMETRY_UPDATED", {samples}),
    metrics: (routerId: number, readings: R) => bus.publish(scope, "ROUTER_LIVE_METRICS", {routerId, readings}),
    snapshot: () => ({optics, router}),
  }
}
