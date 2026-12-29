import { useEffect, useRef, useState } from "react";
import {deviceMac,onuIdentifier} from "../lib/device-barcode";

type BarcodeHit = { rawValue?: string };
type Detector = { detect(source: HTMLVideoElement): Promise<BarcodeHit[]> };
type DetectorConstructor = new (options?: { formats?: string[] }) => Detector;

export default function CustomerMacScanner({ targetName = "device_serial", mode="mac", compactLabel }: { compactLabel?: string; targetName?: string;mode?:"mac"|"onu" }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const activeRef = useRef(false);
  const mountedRef = useRef(true);
  const label=mode==="onu"?"ONU serial number or MAC":"MAC address";

  const stop = () => {
    activeRef.current = false;
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setOpen(false);
  };

  useEffect(() => {mountedRef.current=true;return () => {
    mountedRef.current=false;
    activeRef.current = false;
    streamRef.current?.getTracks().forEach(track => track.stop());
  }}, []);

  const start = async () => {
    const BarcodeDetector = (window as unknown as { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStatus("Camera scanning needs HTTPS and browser camera permission.");
      return;
    }
    if (!BarcodeDetector) {
      setStatus("This browser does not support live QR/barcode scanning. Enter the "+label+" manually.");
      return;
    }
    try {
      const detector = new BarcodeDetector({ formats: ["qr_code", "code_128", "code_39", "ean_13", "upc_a", "upc_e"] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if(!mountedRef.current){stream.getTracks().forEach(track=>track.stop());return}
      streamRef.current = stream;
      setOpen(true);
      setStatus("Point the back camera at the device label.");
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (streamRef.current !== stream || !videoRef.current) return;
      videoRef.current.srcObject = stream;
      try { await videoRef.current.play(); }
      catch { setStatus("Camera could not start. Check browser camera permission."); stop(); return; }
      activeRef.current = true;
      const scan = async () => {
        if (!activeRef.current) return;
        const video = videoRef.current;
        if (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          try {
            const hits = await detector.detect(video);
            for (const hit of hits) {
              const raw=String(hit.rawValue||""),identifier=mode==="onu"?onuIdentifier(raw):null;
              const value=mode==="onu"?(identifier?(identifier.kind==="serial"?"SN:":"MAC:")+identifier.value:""):deviceMac(raw);
              if (!value) continue;
              const form = video.closest("form") || (mode==="mac"?document.querySelector("form[enctype='multipart/form-data']"):null);
              const input = form?.elements.namedItem(targetName);
              if (input instanceof HTMLInputElement) {
                input.value = value;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                input.dispatchEvent(new Event("change", { bubbles: true }));
              }else{setStatus("Scan field unavailable. Enter the label manually.");stop();return}
              setStatus("Label scanned: " + value);
              stop();
              return;
            }
          } catch { /* Continue scanning if a frame is temporarily unreadable. */ }
        }
        if (activeRef.current) requestAnimationFrame(() => { void scan(); });
      };
      requestAnimationFrame(() => { void scan(); });
    } catch {
      setStatus("Camera permission was denied or the camera is unavailable. Enter the "+label+" manually.");
      stop();
    }
  };

  return <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
    <button type="button" onClick={() => { setStatus(""); void start(); }} style={{ padding: "9px 12px", border: "1px solid #21465e", borderRadius: 8, background: "#fff", color: "#21465e", fontWeight: 700 }}>
      {compactLabel ?? "Scan device QR / barcode"}
    </button>
    {status && <small role="status" style={{ color: "#475569" }}>{status}</small>}
    {open && <div role="dialog" aria-label={"Scan device "+label} style={{ position: "fixed", inset: 0, zIndex: 3000, background: "rgba(15,23,42,.85)", display: "grid", placeItems: "center", padding: 18 }}>
      <div style={{ width: "min(100%, 520px)", background: "#fff", borderRadius: 14, padding: 14, display: "grid", gap: 10 }}>
        <strong>Scan a QR code or barcode containing the {label}</strong>
        <video ref={videoRef} playsInline muted style={{ width: "100%", maxHeight: "65vh", objectFit: "cover", background: "#0f172a", borderRadius: 10 }} />
        <small>{status}</small>
        <button type="button" onClick={stop} style={{ minHeight: 44, border: 0, borderRadius: 8, background: "#21465e", color: "#fff", fontWeight: 700 }}>Close scanner</button>
      </div>
    </div>}
  </div>;
}
