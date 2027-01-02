import { Form } from "react-router";
import { UnifiedSearchBar, SearchButton } from "./UnifiedSearchBar";

export function ExpiryLookupForm() {
  return (
    <Form method="post" action="/billing/lookup" className="ep-lookup" autoComplete="off" reloadDocument>
      <label>
        গ্রাহক কোড · Client code
        <UnifiedSearchBar name="code" required separateButton maxLength={80} />
      </label>
      <label>
        নিবন্ধিত মোবাইল · Registered mobile
        <input type="password" inputMode="tel" autoComplete="off" name="mobile" required maxLength={25} />
      </label>
      <SearchButton />
    </Form>
  );
}
