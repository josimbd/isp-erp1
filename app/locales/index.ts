import { en } from "./en";
import { bn } from "./bn";

export type UiLanguage = "bn" | "en";
export type MessageKey = keyof typeof en;

/** Built-in, deterministic UI language lookup. No browser translation service is used. */
export function t(key: MessageKey, language: UiLanguage): string {
  return (language === "bn" ? bn[key] : en[key]) || en[key];
}

/** Compatibility bridge while screens are migrated to stable message keys. */
const keyByEnglish = new Map<string, MessageKey>(
  (Object.keys(en) as MessageKey[]).map((key) => [en[key], key])
);

const keyByBengali = new Map<string, MessageKey>(
  (Object.keys(bn) as MessageKey[]).map((key) => [bn[key], key])
);

export function translateText(sourceText: string, language: UiLanguage): string {
  if (Object.prototype.hasOwnProperty.call(en,sourceText)) return t(sourceText as MessageKey,language);
  if (language === "bn") {
    if(Object.prototype.hasOwnProperty.call(bn,sourceText)) return bn[sourceText as keyof typeof bn];
    const key = keyByEnglish.get(sourceText);
    return key ? t(key, language) : sourceText;
  }
  const englishKey = keyByEnglish.get(sourceText);
  if (englishKey) return t(englishKey, language);
  const bengaliKey = keyByBengali.get(sourceText);
  return bengaliKey ? t(bengaliKey, language) : sourceText;
}

export function messageKey(value:string):string {
  return Object.hasOwn(en,value)?value:keyByEnglish.get(value)??keyByBengali.get(value)??value;
}
