"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatMoney } from "@/components/charts/palette";

type Props = {
  studentId: string;
  outstandingMonths: number;
  outstandingAmount: number;
};

export default function StudentFeesBulkAction({ studentId, outstandingMonths, outstandingAmount }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function markAllOutstandingPaid() {
    if (outstandingMonths === 0) return;
    const confirmed = window.confirm(
      `Mark ${outstandingMonths} outstanding month${outstandingMonths === 1 ? "" : "s"} paid for ${formatMoney(outstandingAmount)}?\n\n` +
        "This records the remaining balances as payments and adds them to Finance.",
    );
    if (!confirmed) return;

    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/fees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "student-paid-all", studentId }),
      });
      const result = await response.json() as { error?: string; updated?: number };
      if (!response.ok) {
        setError(result.error ?? "Unable to update student fees");
        return;
      }

      setMessage(`${result.updated ?? 0} month${result.updated === 1 ? "" : "s"} marked paid.`);
      router.refresh();
    } catch {
      setError("Unable to connect to the server");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => void markAllOutstandingPaid()}
        disabled={saving || outstandingMonths === 0}
        className="whitespace-nowrap rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? "Marking…" : outstandingMonths ? `Mark all due paid (${outstandingMonths})` : "No balance due"}
      </button>
      {error ? <p role="alert" className="text-xs text-rose-600">{error}</p> : null}
      {message ? <p role="status" className="text-xs text-slate-500">{message}</p> : null}
    </div>
  );
}
