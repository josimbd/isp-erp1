import { createContext } from "react";
import type { UiLanguage } from "../locales";

export const UiLanguageContext = createContext<UiLanguage>("bn");

export const StudioDictionaryContext=createContext<Record<string,{en:string;bn:string}>|undefined>(undefined);
