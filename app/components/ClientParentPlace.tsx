import {useUiLanguage} from "../lib/use-ui-language";
import type {RouterPlaces} from "../lib/customer-onboarding-options.server";
/** Read-only: changing the router or package server changes the parent. */
export function ClientParentPlace({places={},routerId}:{places?:RouterPlaces;routerId:unknown}){
 const {t}=useUiLanguage();
 return <label className="client-form-field" data-client-parent-place><span className="jos-field-caption">{t("Parent Branch / POP")}</span>
  <input readOnly value={places[String(routerId??"")]??""} placeholder={t(routerId?"No branch or POP is set for this server":"Select Package")}/></label>;
}
