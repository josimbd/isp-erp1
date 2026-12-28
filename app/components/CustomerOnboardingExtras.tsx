import { CustomerFieldMessage } from "./CustomerFieldIssues";
import { useEffect, useRef, useState } from "react";

const safeFields = [
  ["name", "Customer name"],
  ["phone", "Phone"],
  ["mobile_number", "Mobile"],
  ["district", "District"],
  ["upazila", "Thana / Upazila"],
  ["house_number", "House"],
  ["road_number", "Road"],
  ["present_address", "Address"],
  ["package_id", "Package"],
  ["client_profile", "Profile"],
  ["client_type", "Client type"],
  ["billing_status", "Billing status"],
  ["username", "PPPoE username"],
  ["device_serial", "Device MAC / serial"],
  ["latitude", "Latitude"],
  ["longitude", "Longitude"]
] as const;

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[char] || char));
}

function readSummary(form: HTMLFormElement) {
  const result: Record<string, string> = {};
  for (const [name, label] of safeFields) {
    const control = form.elements.namedItem(name);
    if (control instanceof HTMLSelectElement) {
      const value = control.selectedOptions[0]?.textContent?.trim() || "";
      if (value && !/^(select|no package|unassigned)/i.test(value)) result[label] = value;
    } else if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
      const value = control.value.trim();
      if (value) result[label] = value;
    }
  }
  return result;
}

function downloadSummary(form: HTMLFormElement, format: "print" | "json") {
  const customer = readSummary(form);
  const payload = {
    schema: "jupiterbd.customer-onboarding-summary.v1",
    generatedAt: new Date().toISOString(),
    customer
  };
  if (format === "json") {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "jupiterbd-onboarding-summary.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const rows = Object.entries(customer).map(([label, value]) =>
    "<tr><th>" + escapeHtml(label) + "</th><td>" + escapeHtml(value) + "</td></tr>"
  ).join("");
  const page = "<!doctype html><html><head><meta charset=\"utf-8\"><title>JupiterBD Customer Summary</title>" +
    "<style>body{font:14px Arial,sans-serif;color:#1e293b;margin:32px}h1{color:#21465e;font-size:22px}p{color:#64748b}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{text-align:left;border:1px solid #cbd5e1;padding:9px}th{width:32%;background:#f1f5f9}@media print{button{display:none}}</style>" +
    "</head><body><h1>JupiterBD Customer Onboarding Summary</h1><p>Generated " +
    escapeHtml(new Date().toLocaleString()) +
    "</p><table><tbody>" + rows + "</tbody></table><p>This summary contains no PPPoE password or document image.</p>" +
    "<button onclick=\"window.print()\">Print / Save as PDF</button></body></html>";
  const printWindow = window.open("", "_blank");
  if (!printWindow) {
    window.alert("Allow pop-ups for this site, then select Print / Save as PDF again.");
    return;
  }
  printWindow.document.open();
  printWindow.document.write(page);
  printWindow.document.close();
}

export default function CustomerOnboardingExtras({phoneField="phone",compact=false}:{compact?:boolean;phoneField?:"phone"|"mobile_number"}={}) {
  const [enabled, setEnabled] = useState(false);
  const [customerType, setCustomerType] = useState("home");
  const [hasSignature, setHasSignature] = useState(false);
  const [termsData, setTermsData] = useState<{version:string;body:string}|null>(null);
  const [termsLoading, setTermsLoading] = useState(false);
  const [termsError, setTermsError] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpChallenge, setOtpChallenge] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpMessage, setOtpMessage] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hiddenSignatureRef = useRef<HTMLInputElement>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setTermsLoading(true);
    setTermsData(null);
    setTermsError("");
    fetch("/api/customer-onboarding-terms", { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as {success?:boolean;error?:string;terms?:{version:string;body:string};challengeId?:string;verified?:boolean};
        if (!response.ok || !data.success) throw new Error(data.error || "Could not load current service terms.");
        setTermsData(data.terms || null);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setTermsData(null);
        setTermsError(error instanceof Error ? error.message : "Could not load current service terms.");
      })
      .finally(() => { if (!controller.signal.aborted) setTermsLoading(false); });
    return () => controller.abort();
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const field = document.querySelector<HTMLInputElement>(`form[enctype="multipart/form-data"] input[name="${phoneField}"]`);
    if (!field) return;
    const resetProof = () => {
      setOtpChallenge("");
      setOtpCode("");
      setOtpVerified(false);
      setOtpMessage("Phone changed. Send a fresh OTP for this number.");
    };
    field.addEventListener("input", resetProof);
    return () => field.removeEventListener("input", resetProof);
  }, [enabled,phoneField]);

  async function sendOnboardingOtp() {
    const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
    const field = form?.elements.namedItem(phoneField);
    const phone = field instanceof HTMLInputElement ? field.value.trim() : "";
    if (!phone) { setOtpMessage("Enter the customer phone number above first."); return; }
    setOtpBusy(true);
    setOtpMessage("");
    setOtpVerified(false);
    setOtpChallenge("");
    try {
      const response = await fetch("/api/customer-onboarding-otp", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "send", phone })
      });
      const data = await response.json() as {success?:boolean;error?:string;terms?:{version:string;body:string};challengeId?:string;verified?:boolean};
      if (!response.ok || !data.success) throw new Error(data.error || "SMS OTP could not be sent.");
      setOtpChallenge(String(data.challengeId || ""));
      setOtpMessage("A 4-digit code was sent. It expires in 5 minutes.");
    } catch (error) {
      setOtpMessage(error instanceof Error ? error.message : "SMS OTP could not be sent.");
    } finally {
      setOtpBusy(false);
    }
  }

  async function verifyOnboardingOtp() {
    const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
    const field = form?.elements.namedItem(phoneField);
    const phone = field instanceof HTMLInputElement ? field.value.trim() : "";
    if (!otpChallenge || !/^[0-9]{4}$/.test(otpCode)) { setOtpMessage("Enter the 4-digit code sent to this phone."); return; }
    setOtpBusy(true);
    setOtpMessage("");
    try {
      const response = await fetch("/api/customer-onboarding-otp", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "verify", phone, challengeId: otpChallenge, code: otpCode })
      });
      const data = await response.json() as {success?:boolean;error?:string;terms?:{version:string;body:string};challengeId?:string;verified?:boolean};
      if (!response.ok || !data.success || !data.verified) throw new Error(data.error || "OTP verification failed.");
      setOtpVerified(true);
      setOtpMessage("Phone number verified. মোবাইল নম্বর যাচাই হয়েছে।");
    } catch (error) {
      setOtpVerified(false);
      setOtpMessage(error instanceof Error ? error.message : "OTP verification failed.");
    } finally {
      setOtpBusy(false);
    }
  }

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * canvas.width / rect.width,
      y: (event.clientY - rect.top) * canvas.height / rect.height
    };
  };
  const begin = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const p = point(event);
    if (!canvas || !ctx || !p) return;
    canvas.setPointerCapture(event.pointerId);
    ctx.strokeStyle = "#102a43";
    ctx.lineWidth = 5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    drawingRef.current = true;
    setHasSignature(true);
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext("2d");
    const p = point(event);
    if (!ctx || !p) return;
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };
  const finish = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    const hidden = hiddenSignatureRef.current;
    if (canvas && hidden) {
      hidden.value = canvas.toDataURL("image/webp", 0.9);
      hidden.dispatchEvent(new Event("input",{bubbles:true}));
    }
  };
  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (hiddenSignatureRef.current) hiddenSignatureRef.current.value = "";
    setHasSignature(false);
  };

  return <section className="client-onboarding-panel" style={{ background: "#fff", border: "1px solid #e6e8eb", borderRadius: 15, overflow: "hidden", marginBottom: 16, boxShadow: "0 1px 3px rgba(15,35,55,.04)" }}>
    {!compact && <header style={{ background: "#21465e", color: "#fff", padding: "12px 16px" }}>
      <strong style={{ fontSize: 13 }}>▣ Paperless e-KYC & Onboarding</strong>
      <div style={{ fontSize: 10, opacity: .85, marginTop: 3 }}>Optional signed onboarding record · existing staff client creation remains available</div>
    </header>}
    <div style={{ padding: 15, display: "grid", gap: 14 }}>
      <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, color: "#243448", fontWeight: 700 }}>
        <input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
        Use signed paperless e-KYC for this customer
      </label>
      <input type="hidden" name="onboarding_ekyc" value={enabled ? "1" : "0"} />
      {enabled && <>
        <label style={{ display: "grid", gap: 6, maxWidth: 420, fontSize: 11, color: "#64748b", fontWeight: 700 }}>
          <span>CUSTOMER CATEGORY <em className="client-required" aria-hidden="true">*</em></span>
          <select name="onboarding_type" required value={customerType} onChange={event => setCustomerType(event.target.value)} style={{ padding: 11, border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" }}>
            <option value="home">Home User</option>
            <option value="corporate_sme">Corporate / SME</option>
          </select>
        </label>
        <CustomerFieldMessage name="onboarding_type"/>
        <input type="hidden" name="onboarding_terms_version" value={termsData?.version || ""} />
        <input type="hidden" name="onboarding_otp_challenge_id" value={otpVerified ? otpChallenge : ""} />
        <section style={{ display: "grid", gap: 9, padding: 12, border: "1px solid #dbe5ec", borderRadius: 10, background: "#f8fbfd" }}>
          <strong style={{ fontSize: 13 }}>Mobile OTP verification · মোবাইল OTP যাচাই <em className="client-required" aria-hidden="true">*</em></strong>
          <p style={{ margin: 0, color: "#526777", fontSize: 12, lineHeight: 1.55 }}>An SMS is sent only when staff presses the button. Limits: 3 codes per phone per hour, 30 per staff per hour, and 15 per network address per hour.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
            <button type="button" disabled={otpBusy || !termsData} onClick={() => void sendOnboardingOtp()} style={{ padding: "10px 13px", border: 0, borderRadius: 8, background: "#116c8c", color: "#fff", fontWeight: 700, opacity: otpBusy || !termsData ? .55 : 1 }}>{otpBusy ? "Please wait…" : "Send OTP · OTP পাঠান"}</button>
            <label style={{ display: "grid", gap: 4, fontSize: 11, fontWeight: 700, color: "#334155" }}>4-digit code · ৪ সংখ্যার কোড
              <input inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={otpCode} onChange={event => setOtpCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 4))} style={{ width: 140, padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, fontSize: 16, letterSpacing: 4 }} />
            </label>
            <button type="button" disabled={otpBusy || !otpChallenge || otpCode.length !== 4} onClick={() => void verifyOnboardingOtp()} style={{ padding: "10px 13px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", color: "#183b50", fontWeight: 700, opacity: otpBusy || !otpChallenge || otpCode.length !== 4 ? .55 : 1 }}>Verify · যাচাই</button>
          </div>
          <CustomerFieldMessage name="onboarding_otp_challenge_id" value={otpVerified?otpChallenge:""}/>
          {otpMessage && <div role="status" style={{ color: otpVerified ? "#166534" : "#9a3412", fontSize: 12 }}>{otpMessage}</div>}
        </section>
        <section style={{ display: "grid", gap: 8, padding: 12, border: "1px solid #dbe5ec", borderRadius: 10 }}>
          <CustomerFieldMessage name="onboarding_terms_version" value={termsData?.version}/>
          <strong style={{ fontSize: 13 }}>Current service terms · বর্তমান সেবার শর্ত</strong>
          <p style={{ margin: 0, color: "#526777", fontSize: 12, lineHeight: 1.55 }}>BTRC’s ISP licensing guideline is a regulatory reference; it is not a substitute for JupiterBD’s own customer agreement. BTRC নির্দেশিকা নিয়ন্ত্রক সূত্র; এটি JupiterBD-এর নিজস্ব গ্রাহক চুক্তির বিকল্প নয়।</p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12 }}>
            <a href="https://lims.btrc.gov.bd/uploads/service_guideline/Regulatory%20and%20Licensing%20Guideline%20for%20Internet%20Service%20Provider%20%28ISP%29%20in%20Bangladesh.pdf" target="_blank" rel="noreferrer">Official BTRC ISP guideline</a>
            <a href="https://btrc.gov.bd/pages/notices/6922ed7fdbfbab28ce0c1e0c" target="_blank" rel="noreferrer">BTRC amendment notice</a>
            <a href="/settings/customer-service-terms" target="_blank" rel="noreferrer">Admin: manage JupiterBD terms · শর্ত পরিচালনা</a>
          </div>
          {termsLoading && <p style={{ margin: 0, fontSize: 12 }}>Loading current terms…</p>}
          {termsError && <p role="alert" style={{ margin: 0, color: "#9a3412", fontSize: 12 }}>{termsError}</p>}
          {termsData ? <div style={{ maxHeight: 260, overflow: "auto", padding: 10, border: "1px solid #dbe5ec", borderRadius: 8, background: "#fbfdff" }}>
            <strong>JupiterBD service terms · Version {termsData.version}</strong>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", font: "inherit", margin: "8px 0 0", lineHeight: 1.55 }}>{termsData.body}</pre>
          </div> : !termsLoading && !termsError ? <p style={{ margin: 0, color: "#9a3412", fontSize: 12 }}>No approved JupiterBD service terms are published. Signed e-KYC is unavailable until an administrator publishes them. অনুমোদিত সেবার শর্ত প্রকাশ না হওয়া পর্যন্ত e-KYC সম্পন্ন হবে না।</p> : null}
        </section>
        <label style={{ display: "flex", gap: 9, alignItems: "flex-start", color: "#334155", fontSize: 12, lineHeight: 1.65, opacity: termsData && otpVerified ? 1 : .55 }}>
          <input name="onboarding_consent" value="1" type="checkbox" required disabled={!termsData || !otpVerified} style={{ marginTop: 3 }} />
          <span><em className="client-required" aria-hidden="true">*</em> I confirm the information is accurate, have reviewed the displayed JupiterBD service terms, agree to them, and consent to processing these details for customer onboarding. আমি তথ্যের সঠিকতা নিশ্চিত করছি, দেখানো সেবার শর্ত পড়ে সম্মতি দিচ্ছি এবং গ্রাহক নিবন্ধনের জন্য তথ্য ব্যবহারে সম্মত হচ্ছি।</span>
        </label>
        <CustomerFieldMessage name="onboarding_consent"/>
        <div style={{ display: "grid", gap: 7 }}>
          <strong style={{ fontSize: 12, color: "#334155" }}>Customer signature · draw with finger or mouse <em className="client-required" aria-hidden="true">*</em></strong>
          <canvas ref={canvasRef} width={800} height={220} onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} style={{ width: "100%", maxWidth: 700, height: 180, border: "1px solid #94a3b8", borderRadius: 10, background: "#fff", touchAction: "none" }} aria-label="Customer signature pad" />
          <CustomerFieldMessage name="onboarding_signature"/>
          <input ref={hiddenSignatureRef} name="onboarding_signature" type="hidden" />
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={clear} style={{ padding: "9px 13px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", color: "#334155" }}>Clear signature</button>
            <span style={{ fontSize: 11, color: hasSignature ? "#166534" : "#64748b" }}>{hasSignature ? "Signature captured; it will be stored privately after the customer is saved." : "Signature required for signed e-KYC."}</span>
          </div>
        </div>
      </>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 9, borderTop: "1px solid #e2e8f0", paddingTop: 12 }}>
        <button type="button" onClick={() => {
          const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
          if (form) downloadSummary(form, "print");
        }} style={{ padding: "9px 12px", border: "1px solid #21465e", borderRadius: 8, background: "#fff", color: "#21465e", fontWeight: 700 }}>Print / Save Summary as PDF</button>
        {!compact && <button type="button" onClick={() => {
          const form = document.querySelector<HTMLFormElement>('form[enctype="multipart/form-data"]');
          if (form) downloadSummary(form, "json");
        }} style={{ padding: "9px 12px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", color: "#334155", fontWeight: 700 }}>Download safe JSON summary</button>}
      </div>
      <small style={{ color: "#64748b", lineHeight: 1.5 }}>Summary export excludes passwords, document numbers, images and signatures. Payment confirmation and router provisioning continue through the ERP’s existing server-side flows.</small>
    </div>
  </section>;
}
