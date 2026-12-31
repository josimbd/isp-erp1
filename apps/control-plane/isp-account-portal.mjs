// Compose the public website with its account service. No ERP or database binding here.
const pages = new Set(["/register", "/login", "/account", "/account/systems", "/account/app.mjs"]);
const reads = new Set(["/trial/plans", "/trial/instances"]);
const writes = new Set(["/trial/otp", "/trial/verify", "/trial/instances", "/trial/logout"]);
const launch = /^\/account\/open\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function reject(status) {
  return new Response(null, {status, headers: {"Cache-Control": "private, no-store"}});
}

export function accountPortal(request, env) {
  if (env?.ACCOUNT_PORTAL_ENABLED !== "true" || typeof env.ACCOUNT_PORTAL?.fetch !== "function") return null;
  const url = new URL(request.url);
  return url.protocol === "https:" && url.origin === env.ACCOUNT_ORIGIN ? env.ACCOUNT_PORTAL : null;
}

export function mountAccountRoutes({landing, accountRouter}) {
  if (typeof landing?.fetch !== "function") throw new TypeError("Landing service required");
  return Object.freeze({
    async fetch(request, ...args) {
      const {pathname: path, origin, search} = new URL(request.url);
      if (!pages.has(path) && !path.startsWith("/account/") && !path.startsWith("/trial/")) {
        return landing.fetch(request, ...args);
      }
      if (typeof accountRouter?.fetch !== "function") return reject(503);
      if (search && !(path === "/account" && search === "?product=isp")) return reject(404);
      if (request.headers.has("Authorization")) return reject(403);
      if (request.method === "POST" && writes.has(path)) {
        if (request.headers.get("Origin") !== origin) return reject(403);
      } else if (request.method !== "GET" || !(pages.has(path) || reads.has(path) || launch.test(path))) {
        return reject(404);
      }
      try {
        const result = await accountRouter.fetch(request);
        if (!(result instanceof Response)) return reject(503);
        const response = new Response(result.body, result);
        response.headers.set("Cache-Control", "private, no-store");
        response.headers.set("Referrer-Policy", "no-referrer");
        return response;
      } catch {
        return reject(503);
      }
    }
  });
}
