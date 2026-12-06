"use client";

/* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

import { useEffect, useMemo, useState } from "react";
import Pagination from "@/components/Pagination";
import { TableSkeleton } from "@/components/Loaders";

type Status = "unmarked" | "present" | "absent" | "late" | "leave" | "holiday";
type StudentAttendance = { id: string; name: string; rollNumber: string; status: Status; classSection: string };
type AttendanceApiStudent = Omit<StudentAttendance, "classSection">;
type AttendanceResponse = {
  error?: string;
  students?: AttendanceApiStudent[];
  pagination?: { pages?: number };
};
type Props = { assignedClasses: string[]; today: string };
const statuses: Status[] = ["unmarked", "present", "absent", "late", "leave", "holiday"];
const pageSize = 20;

function parseClassSection(value: string) {
  const separator = value.lastIndexOf("-");
  if (separator <= 0 || separator === value.length - 1) return null;
  return {
    className: value.slice(0, separator).trim(),
    section: value.slice(separator + 1).trim().toUpperCase(),
  };
}

export default function AttendanceManager({ assignedClasses, today }: Props) {
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState("");
  const [classSearch, setClassSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<Status | "all">("all");
  const [students, setStudents] = useState<StudentAttendance[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(1);

  async function load() {
    const sections = [...new Set(assignedClasses)].flatMap((classSection) => {
      const parsed = parseClassSection(classSection);
      return parsed ? [{ classSection, ...parsed }] : [];
    });
    if (!sections.length) {
      setStudents([]);
      setError("Assigned classes must include both a class and section.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");
    setStudents([]);
    setPage(1);
    try {
      const classStudents = await Promise.all(sections.map(async ({ classSection, className, section }) => {
        const rows: StudentAttendance[] = [];
        let currentPage = 1;
        let totalPages = 1;
        do {
          const params = new URLSearchParams({
            class: className,
            section,
            date,
            page: String(currentPage),
            limit: "100",
          });
          const response = await fetch(`/api/attendance?${params}`);
          const result = await response.json() as AttendanceResponse;
          if (!response.ok) throw new Error(`${classSection}: ${result.error ?? "Unable to load attendance"}`);
          if (!result.students || typeof result.pagination?.pages !== "number") throw new Error(`${classSection}: Invalid attendance response`);
          rows.push(...result.students.map((student) => ({ ...student, classSection })));
          totalPages = result.pagination.pages;
          currentPage += 1;
        } while (currentPage <= totalPages);
        return rows;
      }));
      setStudents(classStudents.flat().sort((a, b) =>
        a.classSection.localeCompare(b.classSection, undefined, { numeric: true }) ||
        a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true }),
      ));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load attendance");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [date, assignedClasses]);
  useEffect(() => { setPage(1); }, [date, search, classSearch, statusFilter]);

  const filteredStudents = useMemo(() => students.filter((student) =>
    student.name.toLowerCase().includes(search.toLowerCase().trim()) &&
    student.classSection.toLowerCase().includes(classSearch.toLowerCase().trim()) &&
    (statusFilter === "all" || student.status === statusFilter),
  ), [students, search, classSearch, statusFilter]);
  const pages = Math.max(1, Math.ceil(filteredStudents.length / pageSize));
  const visibleStudents = filteredStudents.slice((page - 1) * pageSize, page * pageSize);

  function setStatus(id: string, status: Status) {
    setStudents((current) => current.map((student) => student.id === id ? { ...student, status } : student));
  }

  function markFilteredStudents(status: Status) {
    const visibleIds = new Set(filteredStudents.map((student) => student.id));
    setStudents((current) => current.map((student) => visibleIds.has(student.id) ? { ...student, status } : student));
  }

  async function save() {
    const groupedStudents = new Map<string, StudentAttendance[]>();
    for (const student of students) {
      const group = groupedStudents.get(student.classSection) ?? [];
      group.push(student);
      groupedStudents.set(student.classSection, group);
    }
    if (!groupedStudents.size) return;

    setSaving(true);
    setError("");
    setMessage("");
    try {
      const results = await Promise.all([...groupedStudents].map(async ([classSection, entries]) => {
        const parsed = parseClassSection(classSection);
        if (!parsed) return { classSection, error: "Invalid class or section" };
        try {
          const response = await fetch("/api/attendance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              className: parsed.className,
              section: parsed.section,
              date,
              entries: entries.map((student) => ({ studentId: student.id, status: student.status })),
            }),
          });
          const result = await response.json() as { error?: string };
          return { classSection, error: response.ok ? "" : result.error ?? "Unable to save attendance" };
        } catch {
          return { classSection, error: "Unable to connect to the server" };
        }
      }));
      const failures = results.filter((result) => result.error);
      const savedCount = results.length - failures.length;
      if (failures.length) {
        setError(`Saved ${savedCount} of ${results.length} class sections. ${failures.map((result) => `${result.classSection}: ${result.error}`).join("; ")}`);
      } else {
        setMessage(`Attendance saved for ${savedCount} class ${savedCount === 1 ? "section" : "sections"}.`);
      }
    } finally {
      setSaving(false);
    }
  }

  if (!assignedClasses.length) return <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-16 text-center text-sm text-slate-500 sm:px-6 sm:py-20">No classes have been assigned to you yet.</div>;
  return (
    <>
      <div className="mt-8 grid gap-4 rounded-2xl bg-white p-4 shadow-sm sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
        <label className="text-sm font-medium">Date<input type="date" value={date} onChange={(event) => setDate(event.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Search student<input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Student name" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Class or section<input value={classSearch} onChange={(event) => setClassSearch(event.target.value)} placeholder="For example: 7-A or A" className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Filter status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as Status | "all")} className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5"><option value="all">All students</option>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
      </div>
      {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p>}
      <section className="mt-6 overflow-hidden rounded-2xl bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:p-5">
          <div>
            <h2 className="font-semibold">{filteredStudents.length} of {students.length} students</h2>
            <p className="mt-1 text-xs text-slate-500">All assigned classes load automatically. Unmarked is not absent; holidays are excluded from absence totals.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="sr-only" htmlFor="attendance-bulk-status">Apply status to filtered students</label>
            <select id="attendance-bulk-status" defaultValue="present" onChange={(event) => markFilteredStudents(event.target.value as Status)} disabled={!filteredStudents.length || loading || saving} className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold capitalize text-slate-700 sm:flex-none">
              <option value="present">Mark filtered present</option>
              <option value="absent">Mark filtered absent</option>
              <option value="late">Mark filtered late</option>
              <option value="leave">Mark filtered leave</option>
              <option value="holiday">Mark filtered holiday</option>
              <option value="unmarked">Clear filtered</option>
            </select>
            <button onClick={() => void save()} disabled={loading || saving || !students.length} className="flex-1 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60 sm:flex-none">{saving ? "Saving…" : "Save attendance"}</button>
          </div>
        </div>
        {loading ? <TableSkeleton rows={5} className="rounded-none shadow-none" /> : visibleStudents.length ? (
          <div className="divide-y divide-slate-100">
            {visibleStudents.map((student) => (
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
        {!loading && filteredStudents.length > pageSize && <div className="border-t border-slate-100 px-4 py-4 sm:px-5"><Pagination page={page} pages={pages} onPageChange={setPage} /></div>}
      </section>
    </>
  );
}
