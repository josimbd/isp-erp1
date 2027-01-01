type Entry = { revision: number; rows: unknown[] };
const ttlSeconds = 600;
const budgetMs = 250;
const maxBytes = 4_000_000;

// The Cache API needs a full URL as its key. The request's own origin is used,
// so no domain is written here. A named cache is separate from the site's
// public cache and no route serves it.
const keyFor = (origin: string, tenant: string) =>
  new Request(new URL("/__erp-shell-items/v1/" + encodeURIComponent(tenant), origin));

async function bounded<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const store = () => (typeof caches === "undefined" ? null : caches.open("erp-shell-items"));

/** Menu, theme, card and label rows before any role check. The caller must
 * compare `revision` with the live database value before using the rows, so a
 * saved change is visible at once in every data centre. */
export async function readShellItems(origin: string, tenant: string): Promise<Entry | null> {
  return bounded((async () => {
    const response = await (await store())?.match(keyFor(origin, tenant));
    if (!response) return null;
    const entry = (await response.json()) as Entry & { tenant?: string };
    return entry.tenant === tenant && Number.isSafeInteger(entry.revision) && Array.isArray(entry.rows) ? entry : null;
  })());
}

/** Optional: a cache failure never fails or changes the page. */
export async function writeShellItems(origin: string, tenant: string, entry: Entry): Promise<void> {
  await bounded((async () => {
    const body = JSON.stringify({ tenant, ...entry });
    if (body.length > maxBytes) return;
    await (await store())?.put(keyFor(origin, tenant), new Response(body, {
      headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + ttlSeconds },
    }));
  })());
}
