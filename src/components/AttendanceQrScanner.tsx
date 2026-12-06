"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";

type ScanResult = {
  success?: boolean;
  error?: string;
  duplicate?: boolean;
  status?: "present" | "late" | "absent" | "leave" | "holiday";
  checkInAt?: string;
  schoolTime?: string;
  schoolTimezone?: string;
  student?: { name: string; classSection: string; rollNumber: string };
};

type QueuedScan = { token: string; focusInput: boolean };

const statusStyles: Record<string, string> = {
  present: "bg-emerald-50 text-emerald-700",
  late: "bg-amber-50 text-amber-700",
  absent: "bg-rose-50 text-rose-700",
  leave: "bg-violet-50 text-violet-700",
  holiday: "bg-slate-100 text-slate-700",
};

export default function AttendanceQrScanner() {
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const processingRef = useRef(false);
  const lastScannedRef = useRef({ token: "", at: 0 });
  const scanQueueRef = useRef<QueuedScan[]>([]);
  const scanTimerRef = useRef<number | null>(null);
  const tokenInputRef = useRef<HTMLInputElement>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [lastResult, setLastResult] = useState<ScanResult | null>(null);

  async function submitToken(value: string, fromQueue = false, focusInput = true) {
    const token = value.trim();
    if (!token) return;
    const now = Date.now();
    if (!fromQueue && lastScannedRef.current.token === token && now - lastScannedRef.current.at < 3000) return;
    if (!fromQueue) lastScannedRef.current = { token, at: now };
    if (processingRef.current) {
      scanQueueRef.current.push({ token, focusInput });
      setTokenInput("");
      return;
    }
    processingRef.current = true;
    setProcessing(true);
    setTokenInput("");
    setError("");
    setMessage("Checking the QR code and marking attendance…");
    try {
      const response = await fetch("/api/attendance/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const result = await response.json() as ScanResult;
      if (!response.ok) {
        setLastResult(null);
        setMessage("");
        setError(result.error ?? "Unable to record attendance");
        return;
      }
      setLastResult(result);
      const statusText = result.status ?? "recorded";
      if (result.duplicate) {
        setMessage(`Already recorded today as ${statusText}${result.student?.name ? ` for ${result.student.name}` : ""}.`);
      } else if (result.status === "absent") {
        setMessage(`Marked absent${result.student?.name ? ` for ${result.student.name}` : ""} because the absence cutoff has passed.`);
      } else {
        setMessage(`Marked ${statusText}${result.student?.name ? ` for ${result.student.name}` : ""}.`);
      }
    } catch {
      setMessage("");
      setError("Unable to connect to the attendance server");
    } finally {
      processingRef.current = false;
      setProcessing(false);
      if (focusInput) tokenInputRef.current?.focus();
      const nextScan = scanQueueRef.current.shift();
      if (nextScan) void submitToken(nextScan.token, true, nextScan.focusInput);
    }
  }

  function updateUsbToken(value: string) {
    setTokenInput(value);
    if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
    if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.trim())) {
      scanTimerRef.current = window.setTimeout(() => void submitToken(value), 200);
    }
  }

  function cameraErrorName(error: unknown) {
    if (error && typeof error === "object" && "name" in error && typeof error.name === "string") return error.name;
    if (typeof error === "string") {
      if (/permission|denied/i.test(error)) return "NotAllowedError";
      if (/not found|no camera/i.test(error)) return "NotFoundError";
    }
    return "";
  }

  function cameraErrorMessage(error: unknown) {
    const name = cameraErrorName(error);
    const detail = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    if (name === "SecureContextRequired") return "Camera access requires HTTPS or localhost. You can still scan with a USB QR reader.";
    if (name === "MediaDevicesUnavailable") return "This browser does not provide camera access. Use a supported browser or a USB QR reader.";
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError" || /permission denied|access denied/i.test(detail)) {
      return "The browser blocked camera access. Open this site’s permissions from the camera or lock icon beside the address bar, set Camera to Allow, reload this page, then try again. If prompted, choose Allow.";
    }
    if (name === "NoCameraAvailable" || name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
      return "No usable camera was found. Try the built-in laptop or mobile camera, or use a USB QR reader.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "The camera is busy or unavailable. Close other apps using it and try again, or use a USB QR reader.";
    }
    return "Could not start the camera. Check camera permission and use HTTPS or localhost; a USB QR reader is also supported.";
  }

  const clearScanner = useCallback(async (scanner: Html5Qrcode) => {
    let cleanupError: unknown;
    try {
      if (scanner.isScanning) await scanner.stop();
    } catch (stopError) {
      console.error("Attendance camera cleanup error:", stopError);
      cleanupError = stopError;
    }
    try {
      scanner.clear();
    } catch (clearError) {
      console.error("Attendance camera clear error:", clearError);
      cleanupError ??= clearError;
    }
    if (scannerRef.current === scanner) scannerRef.current = null;
    if (cleanupError) throw cleanupError;
  }, []);

  async function startCamera() {
    if (cameraStarting || cameraActive) return;
    setCameraStarting(true);
    setError("");
    setMessage("");
    let scanner: Html5Qrcode | null = null;
    try {
      if (!window.isSecureContext) {
        const secureContextError = new Error("Camera access requires HTTPS or localhost.");
        secureContextError.name = "SecureContextRequired";
        throw secureContextError;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        const unavailableError = new Error("Camera access is not available in this browser.");
        unavailableError.name = "MediaDevicesUnavailable";
        throw unavailableError;
      }
      const cameras = await Html5Qrcode.getCameras();
      const camera = cameras.find((device) => /back|rear|environment|world/i.test(device.label)) ?? cameras[0];
      if (!camera) {
        const noCameraError = new Error("No camera was found.");
        noCameraError.name = "NoCameraAvailable";
        throw noCameraError;
      }

      scanner = new Html5Qrcode("attendance-qr-reader", {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        useBarCodeDetectorIfSupported: false,
        verbose: false,
      });
      scannerRef.current = scanner;
      const config = {
        fps: 10,
        qrbox: (width: number, height: number) => {
          const size = Math.floor(Math.min(width, height, 300) * 0.8);
          return { width: size, height: size };
        },
      };
      const onScan = (decodedText: string) => void submitToken(decodedText, false, false);
      await scanner.start(camera.id, config, onScan, () => undefined);
      setCameraActive(true);
      setMessage("Camera is ready. Hold the student QR code inside the frame.");
    } catch (cameraError) {
      console.error("Attendance camera start error:", cameraError);
      if (scanner) {
        try {
          await clearScanner(scanner);
        } catch (cleanupError) {
          console.error("Attendance camera cleanup after start failure:", cleanupError);
        }
      }
      setCameraActive(false);
      setError(cameraErrorMessage(cameraError));
      tokenInputRef.current?.focus();
    } finally {
      setCameraStarting(false);
    }
  }

  async function stopCamera() {
    const scanner = scannerRef.current;
    if (!scanner) return;
    try {
      await clearScanner(scanner);
      setCameraActive(false);
    } catch (cameraError) {
      console.error("Attendance camera stop error:", cameraError);
      setError("Unable to stop the camera cleanly. Please reload this page.");
    } finally {
      setCameraActive(false);
    }
  }

  useEffect(() => {
    let active = true;
    if (window.matchMedia("(pointer: fine)").matches) tokenInputRef.current?.focus();
    async function finalizeAttendance() {
      try {
        const response = await fetch("/api/attendance/finalize", { method: "POST" });
        const result = await response.json() as { error?: string; markedAbsent?: number; markedHoliday?: number; skipped?: string | null };
        if (!response.ok) throw new Error(result.error ?? "Unable to finalize attendance");
        if (active && (result.markedAbsent || result.markedHoliday)) {
          const updates = [];
          if (result.markedAbsent) updates.push(`${result.markedAbsent} student${result.markedAbsent === 1 ? "" : "s"} marked absent after the cutoff`);
          if (result.markedHoliday) updates.push(`${result.markedHoliday} student${result.markedHoliday === 1 ? "" : "s"} marked holiday for the weekend`);
          setMessage(`${updates.join(". ")}.`);
        }
      } catch (finalizeError) {
        console.error("Attendance finalization error:", finalizeError);
        if (active) setError(finalizeError instanceof Error ? finalizeError.message : "Unable to finalize attendance");
      }
    }
    void finalizeAttendance();
    const interval = window.setInterval(() => void finalizeAttendance(), 60_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
      const scanner = scannerRef.current;
      if (scanner) void clearScanner(scanner).catch((cameraError) => console.error("Attendance camera cleanup error:", cameraError));
    };
  }, [clearScanner]);

  function submitUsbScan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
    void submitToken(tokenInput);
  }

  return (
    <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)]">
      <section className="rounded-2xl bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">QR reader ready</h2>
            <p className="mt-1 text-sm text-slate-500">Connect a USB or wireless keyboard-style scanner and scan a student card.</p>
          </div>
          {cameraActive
            ? <button type="button" onClick={() => void stopCamera()} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700">Stop camera</button>
            : <button type="button" disabled={cameraStarting} onClick={() => void startCamera()} className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-wait disabled:opacity-60">{cameraStarting ? "Starting camera…" : "Start camera"}</button>}
        </div>
        <div id="attendance-qr-reader" className="mt-4 min-h-64 overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50" />
        <p className="mt-3 text-xs leading-5 text-slate-500">Choose Start camera to request browser permission. The rear camera is preferred when available. Camera access requires HTTPS (or localhost); hold the student QR code steady inside the frame in good light.</p>
        <form onSubmit={submitUsbScan} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="attendance-qr-token">USB QR reader input</label>
          <input
            id="attendance-qr-token"
            ref={tokenInputRef}
            autoComplete="off"
            value={tokenInput}
            onChange={(event) => updateUsbToken(event.target.value)}
            onFocus={() => {
              if (scanTimerRef.current !== null) window.clearTimeout(scanTimerRef.current);
            }}
            placeholder="Scanner input — ready for the next card"
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-3 text-sm"
          />
          <div className="flex gap-2">
            <button type="button" onClick={() => tokenInputRef.current?.focus()} className="flex-1 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700">Focus USB reader</button>
            <button type="submit" disabled={!tokenInput.trim() || processing} className="flex-1 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{processing ? "Marking…" : "Record manually"}</button>
          </div>
        </form>
        <p className="mt-2 text-xs text-slate-400">A USB QR scanner that works like a keyboard types into the focused box and usually sends Enter. Click “Focus USB reader” first; no special driver or camera permission is needed.</p>
        {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
        {message && <p role="status" aria-live="polite" className={`mt-4 rounded-xl px-4 py-3 text-sm ${processing || !lastResult ? "bg-blue-50 text-blue-700" : lastResult.status === "absent" ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>{processing && <span className="mr-2 inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent align-[-2px]" />}{message}</p>}
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm sm:p-6">
        <h2 className="font-semibold">Latest scan</h2>
        {lastResult?.student ? (
          <div className="mt-4 rounded-xl border border-slate-100 p-4">
            <p className="text-lg font-bold text-slate-900">{lastResult.student.name}</p>
            <p className="mt-1 text-sm text-slate-500">{lastResult.student.classSection} · Roll {lastResult.student.rollNumber}</p>
            <span className={`mt-4 inline-flex rounded-full px-3 py-1 text-sm font-semibold capitalize ${statusStyles[lastResult.status ?? ""] ?? "bg-slate-100 text-slate-700"}`}>
              {lastResult.status === "absent" ? "absent · after cutoff" : lastResult.status ?? "recorded"}
            </span>
            {lastResult.checkInAt && <p className="mt-3 text-sm text-slate-500">Scanned at {lastResult.schoolTime ?? new Date(lastResult.checkInAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{lastResult.schoolTimezone ? ` (${lastResult.schoolTimezone})` : ""}</p>}
          </div>
        ) : (
          <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-500">A student’s name and attendance result will appear here after scanning.</p>
        )}
        <p className="mt-5 text-xs leading-5 text-slate-400">Keep this page open at the school entrance. It checks the absence cutoff once per minute, marks students without a scan absent on scheduled school days, and marks non-scheduled Saturdays and Sundays as holidays.</p>
      </section>
    </div>
  );
}
