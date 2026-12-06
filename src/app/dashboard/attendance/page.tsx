"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import { useEffect, useMemo, useState } from "react";
import Pagination from "@/components/Pagination";
import BackLink from "@/components/BackLink";

type Status = "unmarked" | "present" | "absent" | "late" | "leave" | "holiday";
type Entry = {
  id: string;
  name: string;
  rollNumber: string;
  status: Status;
  className: string;
  section: string;
};
type ClassSection = { className: string; sectionName: string; startDate: string; endDate: string };
type ClassListResponse = { error?: string; classes?: ClassSection[] };
type AttendanceResponse = {
  error?: string;
  students?: Array<Omit<Entry, "className" | "section">>;
  pagination?: { pages?: number };
};
type SaveResult = { className: string; section: string; error: string };

const pageSize = 20;

export default function AdminAttendancePage() {
  const [className, setClassName] = useState("");
  const [section, setSection] = useState("");
  const [search, setSearch] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [students, setStudents] = useState<Entry[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(1);
  const [bulkStatus, setBulkStatus] = useState<Status | "">("");

  async function loadStudents(targetDate: string) {
    setLoading(true);
    setError("");
    setMessage("");
    setStudents([]);
    setPage(1);
    try {
      const classResponse = await fetch("/api/classes");
      const classResult = await classResponse.json() as ClassListResponse;
      if (!classResponse.ok) throw new Error(classResult.error ?? "Unable to load class sections");
      if (!Array.isArray(classResult.classes)) throw new Error("Invalid class list response");
      const activeSections = classResult.classes.filter((item) =>
        item.startDate <= targetDate && item.endDate >= targetDate,
      );

      const sectionResults = await Promise.all(activeSections.map(async (classSection) => {
        const rows: Entry[] = [];
        let currentPage = 1;
        let totalPages = 1;
        do {
          const params = new URLSearchParams({
            class: classSection.className,
            section: classSection.sectionName,
            date: targetDate,
            page: String(currentPage),
            limit: "100",
          });
          const response = await fetch(`/api/attendance?${params}`);
          const result = await response.json() as AttendanceResponse;
          if (!response.ok) throw new Error(result.error ?? `Unable to load ${classSection.className}-${classSection.sectionName}`);
          if (!result.students || typeof result.pagination?.pages !== "number") throw new Error("Invalid attendance response");
          rows.push(...result.students.map((student) => ({
            ...student,
            className: classSection.className,
            section: classSection.sectionName,
          })));
          totalPages = result.pagination.pages;
          currentPage += 1;
        } while (currentPage <= totalPages);
        return rows;
      }));

      setStudents(sectionResults.flat().sort((a, b) =>
        `${a.className}-${a.section}`.localeCompare(`${b.className}-${b.section}`, undefined, { numeric: true }) ||
        a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true }),
      ));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load students");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadStudents(date);
  }, [date]);

  const filteredStudents = useMemo(() => students.filter((student) =>
    student.name.toLowerCase().includes(search.toLowerCase().trim()) &&
    student.className.toLowerCase().includes(className.toLowerCase().trim()) &&
    student.section.toLowerCase().includes(section.toLowerCase().trim()),
  ), [students, search, className, section]);
  const pages = Math.max(1, Math.ceil(filteredStudents.length / pageSize));
  const visibleStudents = filteredStudents.slice((page - 1) * pageSize, page * pageSize);

  function setStatus(id: string, status: Status) {
    setStudents((current) => current.map((student) => student.id === id ? { ...student, status } : student));
  }

  function markFilteredStudents(status: Status) {
    const filteredIds = new Set(filteredStudents.map((student) => student.id));
    setStudents((current) => current.map((student) => filteredIds.has(student.id) ? { ...student, status } : student));
  }

  async function saveAttendance() {
    const groups = new Map<string, { className: string; section: string; entries: Entry[] }>();
    for (const student of students) {
      const key = `${student.className}\u0000${student.section}`;
      const group = groups.get(key) ?? { className: student.className, section: student.section, entries: [] };
      group.entries.push(student);
      groups.set(key, group);
    }
    if (!groups.size) return;

    setSaving(true);
    setError("");
    setMessage("");
    try {
      const results = await Promise.all([...groups.values()].map(async (group): Promise<SaveResult> => {
        try {
          const response = await fetch("/api/attendance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              className: group.className,
              section: group.section,
              date,
              entries: group.entries.map((student) => ({ studentId: student.id, status: student.status })),
            }),
          });
          const result = await response.json() as { error?: string };
          return {
            className: group.className,
            section: group.section,
            error: response.ok ? "" : result.error ?? "Unable to save attendance",
          };
        } catch {
          return { className: group.className, section: group.section, error: "Unable to connect to the server" };
        }
      }));
      const failures = results.filter((result) => result.error);
      const savedCount = results.length - failures.length;
      if (failures.length) {
        setError(`Saved ${savedCount} of ${results.length} class sections. ${failures.map((item) => `${item.className}-${item.section}: ${item.error}`).join("; ")}`);
      } else {
        setMessage(`Attendance saved for ${savedCount} class ${savedCount === 1 ? "section" : "sections"}.`);
      }
    } finally {
      setSaving(false);
    }
  }

  const exactSectionIsLoaded = students.some((student) =>
    student.className.toLowerCase() === className.trim().toLowerCase() &&
    student.section.toLowerCase() === section.trim().toLowerCase(),
  );
  const exportUrl = className.trim() && section.trim() && exactSectionIsLoaded
    ? `/api/attendance?class=${encodeURIComponent(className.trim())}&section=${encodeURIComponent(section.trim().toUpperCase())}&date=${date}&export=csv`
    : "";

  return (
    <main className="app-page bg-slate-100 px-4 py-6 text-slate-900 sm:px-6 lg:px-10 lg:py-8">
      <div className="mx-auto max-w-6xl">
        <BackLink />
        <h1 className="mt-6 text-2xl font-bold sm:text-3xl">Attendance</h1>
        <p className="mt-2 text-slate-500">All students in active class sections for the selected date load automatically. Search or filter by class and section.</p>
        <div className="mt-6 flex flex-wrap items-center gap-2 text-xs font-semibold">
          <span className="mr-1 text-slate-500">Status guide:</span>
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-emerald-700">Present</span>
          <span className="rounded-full bg-rose-50 px-3 py-1 text-rose-700">Absent</span>
          <span className="rounded-full bg-amber-50 px-3 py-1 text-amber-700">Late</span>
          <span className="rounded-full bg-violet-50 px-3 py-1 text-violet-700">Leave</span>
          <span className="rounded-full bg-slate-200 px-3 py-1 text-slate-700">Holiday</span>
        </div>
        <div className="mt-8 grid gap-4 rounded-2xl bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-5 sm:p-5">
          <label className="text-sm font-medium">Date<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
          <label className="text-sm font-medium">Search student<input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Student name" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
          <label className="text-sm font-medium">Class<input value={className} onChange={(event) => { setClassName(event.target.value); setPage(1); }} placeholder="Any class" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
          <label className="text-sm font-medium">Section<input value={section} onChange={(event) => { setSection(event.target.value.toUpperCase()); setPage(1); }} placeholder="Any section" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
          {exportUrl && <a href={exportUrl} className="w-full self-end rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-center text-sm font-semibold text-blue-700">Export CSV</a>}
        </div>
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        {message && <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
        <section className="mt-6 overflow-hidden rounded-2xl bg-white shadow-sm">
          <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:p-5">
            <div>
              <h2 className="font-semibold">{filteredStudents.length} of {students.length} students</h2>
              <p className="mt-1 text-xs text-slate-500">Bulk changes apply to all students matching the current filters.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <label className="sr-only" htmlFor="admin-attendance-bulk-status">Apply status to filtered students</label>
              <select id="admin-attendance-bulk-status" value={bulkStatus} onChange={(event) => {
                const status = event.target.value as Status | "";
                setBulkStatus("");
                if (status) markFilteredStudents(status);
              }} disabled={!filteredStudents.length || loading || saving} className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold capitalize text-slate-700 sm:flex-none">
                <option value="">Apply status to filtered</option>
                <option value="present">Mark filtered present</option>
                <option value="absent">Mark filtered absent</option>
                <option value="late">Mark filtered late</option>
                <option value="leave">Mark filtered leave</option>
                <option value="holiday">Mark filtered holiday</option>
                <option value="unmarked">Clear filtered</option>
              </select>
              <button onClick={() => void saveAttendance()} disabled={loading || saving || !students.length} className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60 sm:flex-none">{saving ? "Saving…" : "Save attendance"}</button>
            </div>
          </div>
          {loading ? <div className="p-8 text-center text-sm text-slate-500">Loading all class sections…</div> : visibleStudents.length ? (
            <div className="divide-y divide-slate-100">
              {visibleStudents.map((student) => (
                <div key={student.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div>
                    <p className="font-medium">{student.name}</p>
                    <p className="text-xs text-slate-400">{student.className}-{student.section} · Roll {student.rollNumber}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(["present", "absent", "late", "leave", "holiday"] as const).map((status) => (
                      <button key={status} onClick={() => setStatus(student.id, status)} className={`whitespace-nowrap rounded-lg px-2 py-1.5 text-[0.7rem] font-semibold capitalize ${student.status === status ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"}`}>{status}</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : <div className="px-4 py-16 text-center text-sm text-slate-400 sm:px-6 sm:py-20">{students.length ? "No students match these filters." : "No active students are available for this date."}</div>}
          {!loading && filteredStudents.length > pageSize && <div className="border-t border-slate-100 px-4 py-4 sm:px-5"><Pagination page={page} pages={pages} onPageChange={setPage} /></div>}
        </section>
      </div>
    </main>
  );
}
