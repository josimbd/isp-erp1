import { useContext } from "react";
import { messageKey, translateText } from "../locales";
import { StudioDictionaryContext, UiLanguageContext } from "../lib/ui-language-context";

type UiTextProps = { value: string; leadingSpace?: boolean; trailingSpace?: boolean };

export function UiText({ value, leadingSpace = false, trailingSpace = false }: UiTextProps) {
  const language=useContext(UiLanguageContext), words=useContext(StudioDictionaryContext);
  const key=messageKey(value);
  const translated=words&&Object.hasOwn(words,key)?words[key][language]:translateText(value,language);
  return `${leadingSpace ? " " : ""}${translated}${trailingSpace ? " " : ""}`;
}
