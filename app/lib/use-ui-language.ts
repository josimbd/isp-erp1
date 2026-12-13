import {requestLanguage} from "./language-preference";
import { useContext, useSyncExternalStore } from "react";
import { messageKey, translateText, type UiLanguage } from "../locales";
import { StudioDictionaryContext, UiLanguageContext } from "./ui-language-context";

const storageKey="jupiter-ui-language";
const notification="jupiter-language-change";
function currentLanguage():UiLanguage {
  try{const saved=localStorage.getItem(storageKey);if(saved==="bn"||saved==="en")return saved;}catch{}
  return requestLanguage(document.cookie);
}
function subscribe(notify:()=>void){
  function changed(event:StorageEvent){if(event.key===storageKey||event.key===null)notify();}
  window.addEventListener(notification,notify);
  window.addEventListener("storage",changed);
  return ()=>{window.removeEventListener(notification,notify);window.removeEventListener("storage",changed);};
}
export function selectLanguage(language:UiLanguage){
  try{localStorage.setItem(storageKey,language);}catch{}
  document.cookie=storageKey+"="+language+"; Path=/; SameSite=Lax; Max-Age=31536000"+(location.protocol==="https:"?"; Secure":"");
  document.documentElement.lang=language;
  window.dispatchEvent(new Event(notification));
}
export function useUiLanguage() {
  const initial=useContext(UiLanguageContext);
  const language=useSyncExternalStore(subscribe,currentLanguage,()=>initial);
  const words=useContext(StudioDictionaryContext);
  const word=(value:string)=>{const key=messageKey(value);return words&&Object.hasOwn(words,key)?words[key][language]:undefined;};
  return {language,word,t:(value:string)=>word(value)??translateText(value,language),toggle:()=>selectLanguage(language==="bn"?"en":"bn"),select:selectLanguage};
}

