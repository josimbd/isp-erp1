import {useUiLanguage} from "../lib/use-ui-language";
import type {RouterActionFeedback as Feedback} from "../lib/router-workspace-display";

export function RouterActionFeedback({feedback}:{feedback:Feedback|undefined|null}){
  const {t}=useUiLanguage();
  if(!feedback)return null;
  return <div className="router-action-feedback" data-tone={feedback.tone} role={feedback.tone==="error"?"alert":"status"} data-section-key="network.router.action-result">
    <span aria-hidden="true">{feedback.tone==="success"?"✓":feedback.tone==="error"?"!":"i"}</span><div><strong>{t(feedback.title)}</strong>{feedback.detail&&feedback.detail!==feedback.title&&<details><summary>{t("Connection details")}</summary><p>{feedback.detail}</p></details>}</div>
  </div>;
}
export function RouterActionSpinner(){return <span className="router-action-spinner" aria-hidden="true"/>;}
