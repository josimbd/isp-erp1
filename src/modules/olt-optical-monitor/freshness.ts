export const isFresh = (s: string | null) => {
  if (!s) return false;
  const d = Date.parse(s.replace(" ", "T") + (/[zZ]|[+-]\d{2}:\d{2}$/.test(s) ? "" : "Z"));
  return Number.isFinite(d) && Date.now() - d <= 5 * 60_000 && Date.now() - d >= -60_000;
};
