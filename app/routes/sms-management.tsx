import {redirect} from "react-router";
// Historical bookmark: there is only one authorized SMS workspace.
export function loader(){return redirect("/modules/sms",302);}
export default function SmsManagementPage(){return null;}
