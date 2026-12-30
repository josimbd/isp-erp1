export const themes = {
  "Modern Blue": ["#155ac7", "#6246be"],
  "Fresh Green": ["#08765d", "#125b66"],
  Sunset: ["#bb4511", "#b52256"],
  Dark: ["#7141c7", "#3157b6"],
  "Minimal White": ["#192841", "#334155"],
} as const;
export const tags = {
  name: "গ্রাহকের নাম",
  customer_code: "Customer Code",
  username: "PPPoE Username",
  package: "Package",
  monthly_bill: "মাসিক বিল",
  due: "পরিশোধযোগ্য টাকা",
  expiry_date: "মেয়াদ শেষের তারিখ",
  company: "কোম্পানির নাম",
  phone: "Support নম্বর",
};
export const textDefaults = {
  title: "আপনার সংযোগের মেয়াদ শেষ হয়েছে",
  message:
    "প্রিয় {name}, আপনার {package} প্যাকেজের মেয়াদ শেষ হয়েছে {expiry_date} তারিখে। বকেয়া বিল {due} টাকা।",
  payment:
    "বিল দেওয়ার সময় রেফারেন্সে আপনার গ্রাহক কোড {customer_code} দিন। পেমেন্ট যাচাইয়ের জন্য প্রয়োজনে সাপোর্টে যোগাযোগ করুন।",
  notice: "",
  footer: "",
};
export const visibility = {
  auto: "লগইন করা গ্রাহককে স্বয়ংক্রিয়ভাবে চিনুন",
  showPackage: "প্যাকেজের নাম",
  lastPaid: "শেষ পরিশোধের তারিখ",
  invoices: "বকেয়া ইনভয়েসের তালিকা",
  reseller: "রিসেলারের নাম ও নম্বর",
};
export function newDesign() {
  return {
    theme: "Modern Blue" as keyof typeof themes,
    custom: false,
    color: themes["Modern Blue"][0] as string,
    ...textDefaults,
    showNotice: false,
    phone: "",
    whatsapp: "",
    hours: "",
    auto: true,
    showPackage: true,
    lastPaid: true,
    invoices: true,
    reseller: false,
  };
}
export type Design = ReturnType<typeof newDesign>;
export type Facts = Partial<Record<keyof typeof tags, string>> & {
  lastPaid?: string;
  reseller?: string;
  invoices?: { number: string; amount: string }[];
};
export function parseDesign(input: unknown): Design {
  const reject = (): never => {
    throw new Response("Invalid expiry design", { status: 400 });
  };
  if (!input || typeof input !== "object") return reject();
  const result = newDesign();
  for (const [key, base] of Object.entries(result)) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== typeof base) return reject();
    if (typeof value === "string") {
      const limit = ["message", "payment", "notice"].includes(key) ? 1200 : 180;
      if (value.length > limit || /[<>\x00-\x09\x0b-\x1f\x7f]/.test(value)) return reject();
      if (["phone", "whatsapp"].includes(key) && value && !/^\+?[\d ()-]{6,25}$/.test(value)) return reject();
      for (const [, tag] of value.matchAll(/\{([^{}]+)\}/g)) if (!Object.hasOwn(tags, tag)) return reject();
    }
    Object.assign(result, { [key]: value });
  }
  if (!Object.hasOwn(themes, result.theme) || !/^#[\da-f]{6}$/i.test(result.color)) return reject();
  return result;
}
export function renderDesign(design: Design, facts: Facts, known: boolean) {
  const { theme, custom, color, showNotice, hours, phone, whatsapp } = design;
  const values = { ...facts, phone, package: design.showPackage ? facts.package : undefined };
  const fill = (text: string) =>
    text.replace(/\{(\w+)\}/g, (_, k: keyof typeof tags) =>
      Object.hasOwn(tags, k) ? values[k] || "—" : "—",
    );
  return {
    theme,
    accent: custom ? color : themes[theme][0],
    known,
    title: known ? fill(design.title) : "বিল ও সংযোগের তথ্য দেখুন",
    message: known
      ? fill(design.message)
      : "নিজের বিল দেখতে অ্যাকাউন্টে প্রবেশ করুন অথবা বিল অনুসন্ধান ব্যবহার করুন।",
    notice: showNotice ? fill(design.notice) : "",
    payment: fill(design.payment),
    footer: fill(design.footer),
    hours,
    phone,
    whatsapp,
    lastPaid: known && design.lastPaid ? facts.lastPaid : undefined,
    reseller: known && design.reseller ? facts.reseller : undefined,
    invoices: known && design.invoices ? facts.invoices : undefined,
  };
}
export type DesignView = ReturnType<typeof renderDesign>;
