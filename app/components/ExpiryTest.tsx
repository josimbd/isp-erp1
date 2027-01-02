import { useState } from "react";
import { useFetcher } from "react-router";
import type { TestResult } from "../lib/expiry-test.server";
import { ExpiredPortal } from "./ExpiredPortal";
import { ExpiryDesigner } from "./ExpiryDesigner";
import type { Template } from "../lib/expired-portal";

export function ExpiryTest({
  template,
  canSearch,
  lookup,
}: {
  template: Template;
  canSearch: boolean;
  lookup: boolean;
}) {
  const search = useFetcher<TestResult>(),
    customer = useFetcher<TestResult>();
  const [mode, setMode] = useState<"demo" | "blank" | "customer">("demo");
  return (
    <section className="ep-test">
      <h2>Portal Test · সেভ করা ডিজাইন</h2>
      <p>শুধু প্রিভিউ। কোনো টাকা কাটা বা লাইন পরিবর্তন করা হবে না।</p>
      <div className="ep-row">
        <button type="button" aria-pressed={mode === "demo"} onClick={() => setMode("demo")}>
          Demo গ্রাহক
        </button>
        <button type="button" aria-pressed={mode === "blank"} onClick={() => setMode("blank")}>
          খালি পাতা
        </button>
        {canSearch && (
          <button
            type="button"
            aria-pressed={mode === "customer"}
            onClick={() => {
              setMode("customer");
              search.submit({ op: "search" }, { method: "post" });
            }}
          >
            গ্রাহক বাছুন
          </button>
        )}
      </div>
      {mode !== "customer" ? (
        <ExpiryDesigner key={mode} template={template} sampleOnly={mode} lookup={lookup} />
      ) : (
        canSearch && (
          <>
            <search.Form method="post" className="ep-row">
              <input type="hidden" name="op" value="search" />
              <input
                type="search"
                name="query"
                autoComplete="off"
                maxLength={80}
                placeholder="নাম, কোড, মোবাইল বা PPPoE username"
                aria-label="গ্রাহক খুঁজুন"
              />
              <button disabled={search.state !== "idle"}>খুঁজুন</button>
            </search.Form>
            <small>খালি রেখে খুঁজলে বিলের জন্য বন্ধ করা সর্বশেষ ২০টি লাইন দেখাবে।</small>
            {search.state !== "idle" ? (
              <p>খোঁজা হচ্ছে…</p>
            ) : (
              <div className="ep-results">
                {search.data?.error || (!search.data?.customers?.length ? "কোনো গ্রাহক পাওয়া যায়নি।" : null)}
                {search.data?.customers?.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() =>
                      customer.submit({ op: "preview", customer: String(c.id) }, { method: "post" })
                    }
                  >
                    {c.name} · {c.code} · {c.mobile} · {c.expiry} {c.paused ? "· লাইন বন্ধ" : ""}
                  </button>
                ))}
              </div>
            )}
            {customer.state !== "idle" ? (
              <p>প্রিভিউ আসছে…</p>
            ) : (
              customer.data?.error ||
              (customer.data?.portal && <ExpiredPortal preview portal={customer.data.portal} />)
            )}
          </>
        )
      )}
    </section>
  );
}
