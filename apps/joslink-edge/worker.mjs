/** Runs on the account that holds joslinkbd.com and passes each request to the
 * commercial ERP Worker on the paid account. It keeps nothing and decides
 * nothing; the ERP believes the visitor's address only with the shared secret. */
export default {
 async fetch(request, env) {
  const from = new URL(request.url), to = new URL(env.BACKEND_ORIGIN);
  to.pathname = from.pathname; to.search = from.search;
  const headers = new Headers(request.headers);
  headers.set("x-joslink-edge", env.EDGE_SECRET);
  headers.set("x-joslink-host", from.hostname);
  headers.set("x-joslink-ip", request.headers.get("CF-Connecting-IP") ?? "");
  return fetch(new Request(to, new Request(request, {headers, redirect: "manual"})));
 }
};
