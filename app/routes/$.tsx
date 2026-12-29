import {useUiLanguage} from "../lib/use-ui-language";
import { Link } from "react-router";

export function loader() {
  throw new Response("Not Found", { status: 404, statusText: "Not Found" });
}

export function ErrorBoundary() {
  const {t}=useUiLanguage();
  return <main role="alert" style={{maxWidth:640,margin:"10vh auto",padding:24,fontFamily:"sans-serif"}}><h1>{t("404 — Page not found")}</h1><p>{t("The page you requested does not exist.")}</p><Link to="/">{t("Return to Dashboard")}</Link></main>;
}

export default function NotFound() {
  const {t}=useUiLanguage();
  return <main style={{maxWidth:640,margin:"10vh auto",padding:24,fontFamily:"sans-serif"}}><h1>{t("404 — Page not found")}</h1><p>{t("The page you requested does not exist.")}</p><Link to="/">{t("Return to Dashboard")}</Link></main>;
}
