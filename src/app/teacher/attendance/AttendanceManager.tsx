"use client";

/* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

import { useEffect, useState } from "react";
import Pagination from "@/components/Pagination";
import { TableSkeleton } from "@/components/Loaders";

type Status = "unmarked" | "present" | "absent" | "late" | "leave" | "holiday";
type StudentAttendance = {
  id: string;
  name: string;
  rollNumber: string;
  status: Status;
  className: string;
  section: string;
  classSection: string;
};
type AttendanceResponse = {
  error?: string;
  students?: StudentAttendance[];
  pagination?: { page: number; pages: number; total: number };
};
type Props = { assignedClasses: string[]; today: string };
const statuses: Status[] = ["unmarked", "present", "absent", "late", "leave", "holiday"];
const pageSize = 20;

export default function AttendanceManager({ assignedClasses, today }: Props) {
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState("");
  const [classSearch, setClassSearch] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [classQuery, setClassQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<Status | "all">("all");
  const [students, setStudents] = useState<StudentAttendance[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [bulkStatus, setBulkStatus] = useState<Status | "">("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(search.trim());
      setClassQuery(classSearch.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, classSearch]);

  async function load(requestedPage = page, clearFeedback = true) {
    setLoading(true);
    if (clearFeedback) {
      setError("");
      setMessage("");
    }
    try {
      const params = new URLSearchParams({
        scope: "assigned",
        date,
        page: String(requestedPage),
        limit: String(pageSize),
        classSearch: classQuery,
        nameSearch: searchQuery,
        statusFilter,
      });
      const response = await fetch(`/api/attendance?${params}`);
      const result = await response.json() as AttendanceResponse;
      if (!response.ok) throw new Error(result.error ?? "Unable to load attendance");
      if (!Array.isArray(result.students) || !result.pagination) throw new Error("Invalid attendance response");
      setStudents(result.students);
      setPage(result.pagination.page);
      setPages(result.pagination.pages);
      setTotal(result.pagination.total);
      return true;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load attendance");
      return false;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(page); }, [date, page, searchQuery, classQuery, statusFilter]);

  function setStatus(id: string, status: Status) {
    setStudents((current) => current.map((student) => student.id === id ? { ...student, status } : student));
  }

  async function savePage() {
    const groups = new Map<string, StudentAttendance[]>();
    for (const student of students) {
      const key = `${student.className}\u0000${student.section}`;
      const group = groups.get(key) ?? [];
      group.push(student);
      groups.set(key, group);
    }
    if (!groups.size) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const results = await Promise.all([...groups.values()].map(async (entries) => {
        const first = entries[0];
        try {
          const response = await fetch("/api/attendance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              className: first.className,
              section: first.section,
              date,
              entries: entries.map((student) => ({ studentId: student.id, status: student.status })),
            }),
          });
          const result = await response.json() as { error?: string };
          return { classSection: first.classSection, error: response.ok ? "" : result.error ?? "Unable to save attendance" };
        } catch {
          return { classSection: first.classSection, error: "Unable to connect to the server" };
        }
      }));
      const failures = results.filter((result) => result.error);
      if (failures.length) {
        setError(`Could not save this page for: ${failures.map((result) => `${result.classSection}: ${result.error}`).join("; ")}`);
      } else if (await load(page, false)) {
        setMessage("Attendance changes on this page were saved.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function applyBulkStatus() {
    if (!bulkStatus || !total) return;
    const action = bulkStatus === "unmarked" ? "clear attendance for" : `mark ${bulkStatus} for`;
    if (!window.confirm(`Are you sure you want to ${action} all ${total} matching students across every page?`)) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/attendance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk",
          scope: "assigned",
          date,
          classSearch: classQuery,
          nameSearch: searchQuery,
          statusFilter,
          status: bulkStatus,
        }),
      });
      const result = await response.json() as { error?: string; updated?: number };
      if (!response.ok) throw new Error(result.error ?? "Unable to apply attendance to matching students");
      if (typeof result.updated !== "number") throw new Error("Invalid bulk attendance response");
      setBulkStatus("");
      const outcome = bulkStatus === "unmarked"
        ? `${result.updated} matching attendance records cleared.`
        : `${result.updated} matching students marked ${bulkStatus}.`;
      if (await load(page, false)) setMessage(outcome);
    } catch (bulkError) {
      setError(bulkError instanceof Error ? bulkError.message : "Unable to apply attendance");
    } finally {
      setSaving(false);
    }
  }

  if (!assignedClasses.length) return <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-16 text-center text-sm text-slate-500 sm:px-6 sm:py-20">No classes have been assigned to you yet.</div>;
  const filtersPending = search.trim() !== searchQuery || classSearch.trim() !== classQuery;

  return (
    <>
      <div className="mt-8 grid gap-4 rounded-2xl bg-white p-4 shadow-sm sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
        <label className="text-sm font-medium">Date<input type="date" value={date} onChange={(event) => { setDate(event.target.value); setPage(1); }} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Search student<input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Student name" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Class or section<input value={classSearch} onChange={(event) => { setClassSearch(event.target.value); setPage(1); }} placeholder="For example: 7-A or A" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Filter status<select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value as Status | "all"); setPage(1); }} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5"><option value="all">All students</option>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
      </div>
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
      <section className="mt-6 overflow-hidden rounded-2xl bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:p-5">
          <div>
            <h2 className="font-semibold">{students.length} students on this page · {total} match filters</h2>
            <p className="mt-1 text-xs text-slate-500">Bulk status changes apply to all matching students across every page.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="sr-only" htmlFor="attendance-bulk-status">Choose status for matching students</label>
            <select id="attendance-bulk-status" value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value as Status | "")} disabled={!total || loading || saving || filtersPending} className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold capitalize text-slate-700 sm:flex-none">
              <option value="">Choose bulk status</option>
              <option value="present">Mark all matching present</option>
              <option value="absent">Mark all matching absent</option>
              <option value="late">Mark all matching late</option>
              <option value="leave">Mark all matching leave</option>
              <option value="holiday">Mark all matching holiday</option>
              <option value="unmarked">Clear all matching</option>
            </select>
            <button onClick={() => void applyBulkStatus()} disabled={!bulkStatus || !total || loading || saving || filtersPending} className="flex-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 disabled:opacity-60 sm:flex-none">Apply to all {total}</button>
            <button onClick={() => void savePage()} disabled={loading || saving || !students.length || filtersPending} className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60 sm:flex-none">{saving ? "Saving…" : "Save page changes"}</button>
          </div>
        </div>
        {loading ? <TableSkeleton rows={5} className="rounded-none shadow-none" /> : students.length ? (
          <div className="divide-y divide-slate-100">
            {students.map((student) => (
              <div key={student.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div>
                  <p className="font-medium">{student.name}</p>
                  <p className="text-xs text-slate-400">{student.classSection} · Roll {student.rollNumber}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">{statuses.map((status) => <button key={status} onClick={() => setStatus(student.id, status)} className={`whitespace-nowrap rounded-lg px-2 py-1.5 text-[0.7rem] font-semibold capitalize ${student.status === status ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}>{status}</button>)}</div>
              </div>
            ))}
          </div>
        ) : <div className="px-4 py-16 text-center text-sm text-slate-400 sm:px-6 sm:py-20">{loading ? "Loading assigned students…" : "No students match these filters."}</div>}
        {!loading && pages > 1 && <div className="border-t border-slate-100 px-4 py-4 sm:px-5"><Pagination page={page} pages={pages} onPageChange={setPage} /></div>}
      </section>
    </>
  );
}
