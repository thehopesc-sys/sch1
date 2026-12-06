import { NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { AuditLog, SchoolConfiguration, User } from "@/Models";
import { pruneAttendance } from "@/lib/retention";
import { getSchoolLocalTime, markScheduledAbsences } from "@/lib/attendance-qr";

const defaultAttendanceDays = ["monday", "tuesday", "wednesday", "thursday", "friday"];

export async function GET(request: Request) {
  const authorization = request.headers.get("authorization");
  const expected = process.env.CRON_SECRET;
  if (!expected || authorization !== `Bearer ${expected}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    await connectToDatabase();
    const now = new Date();
    const school = await SchoolConfiguration.findOne().select("schoolTimezone attendanceAbsentAfter attendanceDays").lean();
    let markedHoliday = 0;
    if (school) {
      const timeZone = school.schoolTimezone || "Asia/Karachi";
      const attendanceDays = school.attendanceDays ?? defaultAttendanceDays;
      const localTime = getSchoolLocalTime(now, timeZone);
      const isWeekend = ["saturday", "sunday"].includes(localTime.weekday);
      if (isWeekend && !attendanceDays.includes(localTime.weekday)) {
        const admin = await User.findOne({ school: school._id, role: "admin" }).select("_id").lean();
        if (!admin) {
          console.error("Weekend holiday automation skipped: no admin account found for the school");
        } else {
          const result = await markScheduledAbsences({
            now,
            timeZone,
            absentAfter: school.attendanceAbsentAfter || "09:00",
            attendanceDays,
            markedBy: String(admin._id),
          });
          markedHoliday = result.markedHoliday;
        }
      }
    }
    const deleted = await pruneAttendance();
    await AuditLog.create({ action: "attendance_cleanup", targetType: "Attendance", details: `Deleted ${deleted} attendance records older than twelve months` });
    return NextResponse.json({ success: true, deleted, markedHoliday });
  } catch (error) { console.error("Attendance cleanup error:", error); return NextResponse.json({ error: "Unable to clean attendance" }, { status: 500 }); }
}
