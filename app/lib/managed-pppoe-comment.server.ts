import type { Rest, CascadeEnv } from "./mikrotik-cascade.server";
const authorized = new WeakSet<object>();
const encode = new TextEncoder();
export function managedPatch(body?: Record<string, string>) {
  return (
    !!body &&
    authorized.has(body) &&
    Object.keys(body).length === 1 &&
    typeof body.comment === "string"
  );
}
export const customerMarker = (id: number) => "JupiterBD ERP customer " + id;
export type Account = {
  tenant: string;
  routerId: number;
  customerId: number;
  username: string;
};
async function signedComment(env: CascadeEnv, account: Account, text: string) {
  if (!env.PPPOE_ENCRYPTION_KEY) throw Error("No signing key");
  const seed = Uint8Array.from(atob(env.PPPOE_ENCRYPTION_KEY), (c) =>
    c.charCodeAt(0),
  );
  if (seed.length !== 32) throw Error("Invalid signing key");
  const material = await crypto.subtle.importKey("raw", seed, "HKDF", false, [
    "deriveKey",
  ]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encode.encode(account.tenant),
      info: encode.encode("erp-pppoe-comment-v1"),
    },
    material,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    encode.encode(
      JSON.stringify([
        account.routerId,
        account.customerId,
        account.username,
        text,
      ]),
    ),
  );
  const value =
    customerMarker(account.customerId) +
    " | " +
    text +
    " | " +
    btoa(String.fromCharCode(...new Uint8Array(sig)));
  if (
    !text ||
    encode.encode(value).length > 512 ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw Error("Invalid comment");
  return value;
}
export async function ownedComment(
  env: CascadeEnv,
  a: Account,
  value: unknown,
) {
  const marker = customerMarker(a.customerId);
  if (value === marker) return true;
  if (typeof value !== "string" || !value.startsWith(marker + " | "))
    return false;
  const text = value.slice(marker.length + 3, value.lastIndexOf(" | "));
  return value === (await signedComment(env, a, text));
}
export async function writeComment(
  call: Rest,
  env: CascadeEnv,
  a: Account,
  text: string,
  guard: () => Promise<void>,
) {
  const read = async () => {
    const rows = await call(
      "/ppp/secret?.proplist=.id,name,service,comment&name=" +
        encodeURIComponent(a.username),
    );
    const row = rows?.[0];
    if (
      !Array.isArray(rows) ||
      rows.length !== 1 ||
      row?.name !== a.username ||
      row.service !== "pppoe" ||
      !/^\*[0-9a-f]+$/i.test(row[".id"]) ||
      !(await ownedComment(env, a, row.comment))
    )
      throw Error("Unverified PPPoE ownership");
    return row;
  };
  const before = await read(),
    comment = await signedComment(env, a, text);
  if (before.comment === comment) return "unchanged";
  await guard();
  const current = await read();
  if (current[".id"] !== before[".id"] || current.comment !== before.comment)
    throw Error("Account changed");
  const patch = Object.freeze({ comment });
  authorized.add(patch);
  try {
    await call(
      "/ppp/secret/" + encodeURIComponent(before[".id"]),
      "PATCH",
      patch,
    );
  } finally {
    authorized.delete(patch);
  }
  const after = await read();
  if (after[".id"] !== before[".id"] || after.comment !== comment)
    throw Error("Unconfirmed comment");
  return "updated";
}
