import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/mongodb";
import { Attendance, ClassSection, Student, Teacher } from "@/Models";
import { clampPage, countPages, parsePageNumber, parsePageSize } from "@/lib/pagination";

const allowedStatuses = ["present", "absent", "late", "leave", "holiday", "unmarked"] as const;
type RosterAccess = {
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>["user"]>;
  assignedClasses: Set<string> | null;
};

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function accessFor(classSection: string) {
  const session = await getCurrentUser();
  if (!session.authenticated || !session.user) return { error: "Unauthorized", status: 401 };
  if (session.user.role === "admin") return { user: session.user };
  if (session.user.role !== "teacher") return { error: "Teacher or administrator access required", status: 403 };
  const teacher = await Teacher.findOne({ cnic: session.user.cnic }).lean();
  const assigned = (teacher?.assignedClasses ?? []).map((item: unknown) => String(item).toUpperCase());
  if (!assigned.includes(classSection.toUpperCase())) return { error: "You are not assigned to this class", status: 403 };
  return { user: session.user };
}

async function accessForRoster(scope: string) {
  const session = await getCurrentUser();
  if (!session.authenticated || !session.user) return { error: "Unauthorized", status: 401 as const };
  if (scope === "all" && session.user.role === "admin") {
    return { user: session.user, assignedClasses: null as Set<string> | null };
  }
  if (scope === "assigned" && session.user.role === "teacher") {
    const teacher = await Teacher.findOne({ cnic: session.user.cnic }).select("assignedClasses").lean();
    return {
      user: session.user,
      assignedClasses: new Set<string>((teacher?.assignedClasses ?? []).map((item: unknown) => String(item).toUpperCase())),
    };
  }
  return { error: "You do not have access to this attendance roster", status: 403 as const };
}

async function sectionsForRoster(date: string, access: RosterAccess, classSearch: string, sectionSearch: string) {
  const sections = await ClassSection.find({
    isActive: true,
    startDate: { $lte: date },
    endDate: { $gte: date },
  }).select("className sectionName academicYear").sort({ className: 1, sectionName: 1 }).lean();
  const classNeedle = classSearch.trim().toLowerCase();
  const sectionNeedle = sectionSearch.trim().toLowerCase();
  return sections.filter((section) => {
    const label = `${section.className}-${section.sectionName}`.toUpperCase();
    return (!access.assignedClasses || access.assignedClasses.has(label)) &&
      (!classNeedle || label.toLowerCase().includes(classNeedle)) &&
      (!sectionNeedle || section.sectionName.toLowerCase().includes(sectionNeedle));
  });
}

function rosterStudentQuery(
  sections: Array<{ className: string; sectionName: string }>,
  nameSearch: string,
) {
  const query: Record<string, unknown> = {
    accountStatus: { $in: ["active", "pending"] },
    $or: sections.map((section) => ({ class: section.className, section: section.sectionName })),
  };
  if (nameSearch.trim()) query.fullName = new RegExp(escapeRegex(nameSearch.trim()), "i");
  return query;
}

async function attendanceRecordsForSections(
  sections: Array<{ className: string; sectionName: string; academicYear: string }>,
  date: string,
) {
  if (!sections.length) return [];
  return Attendance.find({
    classSection: { $in: sections.map((section) => `${section.className}-${section.sectionName}`) },
    academicYear: { $in: [...new Set(sections.map((section) => section.academicYear))] },
    date: new Date(`${date}T00:00:00.000Z`),
  }).select("student status").lean();
}

function applyRosterStatusFilter(
  query: Record<string, unknown>,
  records: Array<{ student: unknown; status: string }>,
  statusFilter: string,
) {
  if (statusFilter === "all") return;
  if (statusFilter === "unmarked") {
    query._id = { $nin: records.map((record) => record.student) };
    return;
  }
  query._id = { $in: records.filter((record) => record.status === statusFilter).map((record) => record.student) };
}

async function getRoster(request: Request) {
  const params = new URL(request.url).searchParams;
  const date = params.get("date")?.trim() ?? "";
  const scope = params.get("scope") ?? "";
  const pageSize = parsePageSize(params.get("limit"), 20);
  const requestedPage = parsePageNumber(params.get("page"));
  const classSearch = params.get("classSearch") ?? "";
  const sectionSearch = params.get("sectionSearch") ?? "";
  const nameSearch = params.get("nameSearch") ?? "";
  const statusFilter = params.get("statusFilter") ?? "all";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "A valid attendance date is required" }, { status: 400 });
  if (!["all", "assigned"].includes(scope)) return NextResponse.json({ error: "Invalid attendance roster scope" }, { status: 400 });
  if (!["all", ...allowedStatuses].includes(statusFilter)) return NextResponse.json({ error: "Invalid attendance status filter" }, { status: 400 });

  const access = await accessForRoster(scope);
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
  const sections = await sectionsForRoster(date, access, classSearch, sectionSearch);
  if (!sections.length) {
    return NextResponse.json({ students: [], pagination: { page: 1, pages: 1, total: 0, limit: pageSize } });
  }
  const studentQuery = rosterStudentQuery(sections, nameSearch);
  const statusRecords = statusFilter === "all" ? [] : await attendanceRecordsForSections(sections, date);
  applyRosterStatusFilter(studentQuery, statusRecords, statusFilter);
  const total = await Student.countDocuments(studentQuery);
  const pages = countPages(total, pageSize);
  const page = clampPage(requestedPage, pages);
  const students = await Student.find(studentQuery)
    .sort({ class: 1, section: 1, rollNumber: 1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .select("fullName rollNumber class section")
    .lean();
  const sectionYears = [...new Set(sections.map((section) => section.academicYear))];
  const pageRecords = statusFilter === "all"
    ? await Attendance.find({
      student: { $in: students.map((student) => student._id) },
      academicYear: { $in: sectionYears },
      date: new Date(`${date}T00:00:00.000Z`),
    }).select("student status").lean()
    : statusRecords;
  const statusByStudent = new Map(pageRecords.map((record) => [String(record.student), record.status]));

  return NextResponse.json({
    students: students.map((student) => ({
      id: String(student._id),
      name: student.fullName,
      rollNumber: student.rollNumber,
      className: student.class,
      section: student.section,
      classSection: `${student.class}-${student.section}`,
      status: statusByStudent.get(String(student._id)) ?? "unmarked",
    })),
    pagination: { page, pages, total, limit: pageSize },
  });
}

async function bulkUpdateRoster(body: Record<string, unknown>) {
  const date = typeof body.date === "string" ? body.date.trim() : "";
  const scope = typeof body.scope === "string" ? body.scope : "";
  const status = typeof body.status === "string" ? body.status : "";
  const classSearch = typeof body.classSearch === "string" ? body.classSearch : "";
  const sectionSearch = typeof body.sectionSearch === "string" ? body.sectionSearch : "";
  const nameSearch = typeof body.nameSearch === "string" ? body.nameSearch : "";
  const statusFilter = typeof body.statusFilter === "string" ? body.statusFilter : "all";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "A valid attendance date is required" }, { status: 400 });
  if (!["all", "assigned"].includes(scope)) return NextResponse.json({ error: "Invalid attendance roster scope" }, { status: 400 });
  if (!(allowedStatuses as readonly string[]).includes(status)) return NextResponse.json({ error: "Invalid attendance status" }, { status: 400 });
  if (!["all", ...allowedStatuses].includes(statusFilter)) return NextResponse.json({ error: "Invalid attendance status filter" }, { status: 400 });

  const access = await accessForRoster(scope);
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
  const sections = await sectionsForRoster(date, access, classSearch, sectionSearch);
  if (!sections.length) return NextResponse.json({ success: true, updated: 0, status });
  const studentQuery = rosterStudentQuery(sections, nameSearch);
  const statusRecords = statusFilter === "all" ? [] : await attendanceRecordsForSections(sections, date);
  applyRosterStatusFilter(studentQuery, statusRecords, statusFilter);
  const students = await Student.find(studentQuery).select("_id class section").lean();
  const sectionByKey = new Map(sections.map((item) => [`${item.className}-${item.sectionName}`.toUpperCase(), item]));
  const groupedStudents = new Map<string, { section: (typeof sections)[number]; studentIds: string[] }>();
  for (const student of students) {
    const key = `${student.class}-${student.section}`.toUpperCase();
    const sectionRecord = sectionByKey.get(key);
    if (!sectionRecord) continue;
    const group = groupedStudents.get(key) ?? { section: sectionRecord, studentIds: [] };
    group.studentIds.push(String(student._id));
    groupedStudents.set(key, group);
  }

  const attendanceDate = new Date(`${date}T00:00:00.000Z`);
  const markedAt = new Date();
  const groups = [...groupedStudents.values()];
  if (!groups.length) return NextResponse.json({ success: true, updated: 0, status });
  let updated = groups.reduce((count, group) => count + group.studentIds.length, 0);
  if (status === "unmarked") {
    const result = await Attendance.deleteMany({
      date: attendanceDate,
      $or: groups.map(({ section, studentIds }) => ({
        student: { $in: studentIds },
        classSection: `${section.className}-${section.sectionName}`,
        academicYear: section.academicYear,
      })),
    });
    updated = result.deletedCount;
  } else {
    const operations = groups.flatMap(({ section, studentIds }) => {
      const classSection = `${section.className}-${section.sectionName}`;
      return studentIds.map((studentId) => ({
        updateOne: {
          filter: { student: studentId, academicYear: section.academicYear, date: attendanceDate },
          update: {
            $set: { classSection, status, markedBy: access.user.id, markedAt },
            $setOnInsert: { student: studentId, academicYear: section.academicYear, date: attendanceDate },
          },
          upsert: true,
        },
      }));
    });
    if (operations.length) await Attendance.bulkWrite(operations, { ordered: false });
  }
  return NextResponse.json({ success: true, updated, status });
}

export async function GET(request: Request) {
  try {
    await connectToDatabase();
    const params = new URL(request.url).searchParams;
    if (params.has("scope")) return await getRoster(request);
    const className = params.get("class")?.trim() ?? "";
    const section = params.get("section")?.trim().toUpperCase() ?? "";
    const date = params.get("date")?.trim() ?? new Date().toISOString().slice(0, 10);
    if (!className || !section) return NextResponse.json({ error: "Class and section are required" }, { status: 400 });
    const classSection = `${className}-${section}`;
    const sectionRecord = await ClassSection.findOne({ className, sectionName: section }).select("academicYear startDate endDate").lean();
    if (!sectionRecord) return NextResponse.json({ error: "Class section session is not configured" }, { status: 400 });
    if (date < sectionRecord.startDate || date > sectionRecord.endDate) return NextResponse.json({ error: "This date is outside the section academic session" }, { status: 400 });
    const access = await accessFor(classSection);
    if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
    if (params.get("export") === "csv") {
      if (access.user.role !== "admin") return NextResponse.json({ error: "Only administrators can export attendance" }, { status: 403 });
      const records = await Attendance.find({ classSection, academicYear: sectionRecord.academicYear, date: { $gte: new Date(`${date}T00:00:00.000Z`), $lt: new Date(`${date}T23:59:59.999Z`) } }).populate("student", "fullName studentId rollNumber").lean();
      const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, "\"\"")}"`;
      const rows = ["Student,Student ID,Roll number,Class section,Date,Status", ...records.map((record) => {
        const student = record.student as { fullName?: string; studentId?: string; rollNumber?: string } | null;
        return [student?.fullName, student?.studentId, student?.rollNumber, record.classSection, date, record.status].map(escape).join(",");
      })];
      return new Response(rows.join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="attendance-${classSection}-${date}.csv"` } });
    }
    const studentQuery = { class: className, section, accountStatus: { $in: ["active", "pending"] } };
    const paginated = params.has("page");
    const limit = paginated ? parsePageSize(params.get("limit"), 20) : 200;
    const total = await Student.countDocuments(studentQuery);
    const pages = countPages(total, limit);
    const page = paginated ? clampPage(parsePageNumber(params.get("page")), pages) : 1;
    const students = await Student.find(studentQuery).sort({ rollNumber: 1 }).skip((page - 1) * limit).limit(limit).lean();
    const records = await Attendance.find({ classSection, academicYear: sectionRecord.academicYear, date: { $gte: new Date(`${date}T00:00:00.000Z`), $lt: new Date(`${date}T23:59:59.999Z`) } }).lean();
    const statusByStudent = new Map(records.map((record) => [String(record.student), record.status]));
      return NextResponse.json({ students: students.map((student) => ({ id: String(student._id), name: student.fullName, rollNumber: student.rollNumber, status: statusByStudent.get(String(student._id)) ?? "unmarked" })), pagination: { page, pages, total, limit } });
  } catch (error) {
    console.error("Attendance load error:", error);
    return NextResponse.json({ error: "Unable to load attendance" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    await connectToDatabase();
    const body = await request.json() as Record<string, unknown>;
    if (body.action === "bulk") return await bulkUpdateRoster(body);
    const className = String(body.className ?? "").trim();
    const section = String(body.section ?? "").trim().toUpperCase();
    const date = String(body.date ?? "").trim();
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!className || !section || !/^\d{4}-\d{2}-\d{2}$/.test(date) || entries.length === 0) return NextResponse.json({ error: "Class, section, date, and attendance entries are required" }, { status: 400 });
    const classSection = `${className}-${section}`;
    const sectionRecord = await ClassSection.findOne({ className, sectionName: section }).select("academicYear startDate endDate").lean();
    if (!sectionRecord) return NextResponse.json({ error: "Class section session is not configured" }, { status: 400 });
    if (date < sectionRecord.startDate || date > sectionRecord.endDate) return NextResponse.json({ error: "This date is outside the section academic session" }, { status: 400 });
    const access = await accessFor(classSection);
    if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });
    const allowed = new Set(["present", "absent", "late", "leave", "holiday", "unmarked"]);
    const students = await Student.find({ _id: { $in: entries.map((entry: { studentId: string }) => entry.studentId) }, class: className, section, accountStatus: { $in: ["active", "pending"] } }).select("_id").lean();
    const validStudents = new Set(students.map((student) => String(student._id)));
    await Promise.all(entries.filter((entry: { studentId: string; status: string }) => validStudents.has(entry.studentId) && allowed.has(entry.status)).map((entry: { studentId: string; status: string }) => entry.status === "unmarked" ? Attendance.deleteOne({ student: entry.studentId, academicYear: sectionRecord.academicYear, date: new Date(`${date}T00:00:00.000Z`) }) : Attendance.findOneAndUpdate({ student: entry.studentId, academicYear: sectionRecord.academicYear, date: new Date(`${date}T00:00:00.000Z`) }, { student: entry.studentId, classSection, academicYear: sectionRecord.academicYear, date: new Date(`${date}T00:00:00.000Z`), status: entry.status, markedBy: access.user.id }, { upsert: true, new: true })));
    return NextResponse.json({ success: true, message: "Attendance saved" });
  } catch (error) {
    console.error("Attendance save error:", error);
    return NextResponse.json({ error: "Unable to save attendance" }, { status: 500 });
  }
}
