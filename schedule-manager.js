/*
  SCHEDULE & MEMBER PERFORMANCE MANAGER
  Interactive team work calendar, Firestore realtime sync (`schedule_tasks`),
  14-metric member measurement, Chart.js analytics, and Excel import/export.
*/

import {
    db, collection, addDoc, doc, updateDoc, deleteDoc,
    onSnapshot, serverTimestamp
} from "./firebase-service.js";
import { checkPermission, getCurrentUser } from "./auth-service.js";
import { showToast } from "./ui-service.js";
import { escapeJsStr, stripHtmlToText, isCompletedOnTimeLocal } from "./security-utils.js";

export const SCHEDULE_CATEGORIES = [
    "Hình ảnh AI",
    "Quay video",
    "Dựng video",
    "Thiết kế",
    "Chụp ảnh",
    "Hậu kỳ ảnh",
    "Styling mixmatch",
    "Nội dung / kịch bản",
    "Họp / điều phối",
    "Khác"
];

export const SCHEDULE_SOURCES = ["Trong KH tháng", "Việc phát sinh"];

export const SCHEDULE_TIME_SLOTS = [
    "08:00–10:00",
    "10:00–12:00",
    "13:00–15:00",
    "15:00–17:00",
    "08:00–12:00",
    "13:00–17:00",
    "08:00–17:00",
    "Cả ngày",
    "Linh hoạt"
];

export const SCHEDULE_PRIORITIES = ["Cao", "Trung bình", "Thấp"];

export const SCHEDULE_COMPLEXITIES = [
    { code: "S", points: 1, shortLabel: "S (1đ)", label: "S · Đơn giản (1đ)" },
    { code: "M", points: 2, shortLabel: "M (2đ)", label: "M · Tiêu chuẩn (2đ)" },
    { code: "L", points: 4, shortLabel: "L (4đ)", label: "L · Phức tạp (4đ)" },
    { code: "XL", points: 8, shortLabel: "XL (8đ)", label: "XL · Chiến dịch (8đ)" }
];

const COMPLEXITY_POINTS_MAP = { S: 1, M: 2, L: 4, XL: 8 };

function inferComplexityFromHours(plannedHours, category = "") {
    const h = Number(plannedHours) || 0;
    if (h > 6) return "XL";
    if (h > 3) return "L";
    if (h > 1) return "M";
    if (h > 0) return "S";
    return category === "Họp / điều phối" ? "S" : "M";
}

function resolveTaskComplexity(rawVal, plannedHours = 0, category = "") {
    const up = String(rawVal || "").trim().toUpperCase();
    if (COMPLEXITY_POINTS_MAP[up]) return up;
    return inferComplexityFromHours(plannedHours, category);
}

function getComplexityPoints(code) {
    return COMPLEXITY_POINTS_MAP[String(code || "").toUpperCase()] || 2;
}

export const SCHEDULE_UNITS = [
    "Ảnh",
    "Video",
    "Thiết kế / ấn phẩm",
    "Bài viết / kịch bản",
    "Trang / slide",
    "Việc",
    "Khác"
];

export const SCHEDULE_STATUSES = [
    "Chưa bắt đầu",
    "Đang làm",
    "Hoàn thành",
    "Chưa xong — dời sang ngày khác",
    "Tạm dừng / chờ duyệt"
];

export const SCHEDULE_APPROVALS = ["Chưa duyệt", "Đạt", "Cần sửa lại"];

const WEEKDAY_NAMES = ["Chủ Nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];

const NAME_ALIAS_MAP = {
    "khánh duy": "Duy Khánh",
    "duy khánh": "Duy Khánh",
    "khánh thu": "Khánh Thu",
    "thuận": "Thuận Design",
    "thuận design": "Thuận Design"
};

const CATEGORY_COLORS = {
    "Hình ảnh AI": { bar: "bg-indigo-500", borderLeft: "border-l-indigo-500", badge: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800" },
    "Quay video": { bar: "bg-rose-500", borderLeft: "border-l-rose-500", badge: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800" },
    "Dựng video": { bar: "bg-orange-500", borderLeft: "border-l-orange-500", badge: "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800" },
    "Quay / dựng video": { bar: "bg-rose-500", borderLeft: "border-l-rose-500", badge: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800" },
    "Thiết kế": { bar: "bg-amber-500", borderLeft: "border-l-amber-500", badge: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800" },
    "Chụp ảnh": { bar: "bg-sky-500", borderLeft: "border-l-sky-500", badge: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800" },
    "Hậu kỳ ảnh": { bar: "bg-teal-500", borderLeft: "border-l-teal-500", badge: "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800" },
    "Chụp / hậu kỳ ảnh": { bar: "bg-sky-500", borderLeft: "border-l-sky-500", badge: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800" },
    "Styling mixmatch": { bar: "bg-pink-500", borderLeft: "border-l-pink-500", badge: "bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-950/50 dark:text-pink-300 dark:border-pink-800" },
    "Nội dung / kịch bản": { bar: "bg-emerald-500", borderLeft: "border-l-emerald-500", badge: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800" },
    "Họp / điều phối": { bar: "bg-violet-500", borderLeft: "border-l-violet-500", badge: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800" },
    "Khác": { bar: "bg-slate-400", borderLeft: "border-l-slate-400", badge: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700" }
};

const MAX_VISIBLE_COMPACT_TASKS = 5;

const state = {
    tasks: [],
    currentView: "week",
    anchorDate: new Date(),
    myTasksOnly: false,
    density: (() => { try { return localStorage.getItem("nevo_schedule_density") === "comfortable" ? "comfortable" : "compact"; } catch (_) { return "compact"; } })(),
    collapsedMembers: new Set(),
    expandedDayCells: new Set(),
    inboxExpanded: false,
    mobileWeekDay: null, // null: tự chọn hôm nay / ngày có việc; "all": Cả tuần
    mobileMonthDay: null, // YYYY-MM-DD đang chọn ở Lịch Tháng (mobile)
    charts: { workload: null, daily: null },
    unsubTasks: null,
    dialogsInitialized: false,
    activeScorecardMember: ""
};

const inFlightTaskToggle = new Set();

window.allScheduleTasks = [];
window.currentScheduleView = "week";

// ===== PURE HELPERS & PARSERS =====

/** Escape HTML special characters before interpolating user strings. */
function escapeHtml(val) {
    return String(val ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Validate URL uses http(s) before rendering anchor hrefs. */
function safeUrl(raw) {
    const str = String(raw || "").trim();
    if (!str) return "";
    try {
        const parsed = new URL(str);
        return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
    } catch {
        return "";
    }
}

/** Format a local Date object as YYYY-MM-DD. */
function toYMD(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/** Format YYYY-MM-DD as DD/MM/YYYY for Vietnamese display and Excel export. */
function formatDisplayDate(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
    const [y, m, d] = ymd.split("-");
    return `${d}/${m}/${y}`;
}

/** Normalize Date, DD/MM/YYYY, YYYY-MM-DD, Excel serial, or Timestamp to YYYY-MM-DD. */
function normalizeDateYMD(val) {
    if (!val && val !== 0) return "";
    if (typeof val === "object" && typeof val.toDate === "function") {
        return toYMD(val.toDate());
    }
    if (val instanceof Date && !isNaN(val.getTime())) {
        return toYMD(val);
    }
    if (typeof val === "number" && val > 20000 && val < 80000) {
        const utcDays = Math.floor(val - 25569);
        const dt = new Date(utcDays * 86400 * 1000);
        return toYMD(new Date(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
    }
    const str = String(val).trim();
    if (!str) return "";
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
        return str.slice(0, 10);
    }
    const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
        return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    }
    return "";
}

/** Return Vietnamese weekday name for a YYYY-MM-DD date string. */
function getWeekdayLabel(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
    const [y, m, d] = ymd.split("-").map(Number);
    return WEEKDAY_NAMES[new Date(y, m - 1, d).getDay()] || "";
}

// ===== MULTI-DAY TASK HELPERS (date -> endDate, optional skipSunday) =====

const MAX_TASK_SPAN_DAYS = 60;

/** Parse YYYY-MM-DD into a local Date (never via new Date("YYYY-MM-DD") to avoid UTC shifts). */
function parseLocalYMD(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d);
}

/** Whole-day difference (toYmd - fromYmd), DST-safe. */
function diffYmdDays(fromYmd, toYmd) {
    const a = parseLocalYMD(fromYmd);
    const b = parseLocalYMD(toYmd);
    if (!a || !b) return 0;
    return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
}

function shiftYmdByDays(ymd, deltaDays) {
    const norm = normalizeDateYMD(ymd);
    if (!norm) return "";
    const [y, m, d] = norm.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return toYMD(dt);
}

/** Return a valid end date (> start) or "" for single-day tasks; clamps to MAX_TASK_SPAN_DAYS. */
function normalizeEndDate(startYmd, rawEndDate) {
    const start = normalizeDateYMD(startYmd);
    const end = normalizeDateYMD(rawEndDate);
    if (!start || !end || end <= start) return "";
    if (diffYmdDays(start, end) >= MAX_TASK_SPAN_DAYS) return shiftYmdByDays(start, MAX_TASK_SPAN_DAYS - 1);
    return end;
}

function rangeContainsSunday(startYmd, endYmd) {
    const s = parseLocalYMD(startYmd);
    const e = parseLocalYMD(endYmd);
    if (!s || !e || e < s) return false;
    const cur = new Date(s);
    for (let i = 0; i < MAX_TASK_SPAN_DAYS && cur <= e; i++) {
        if (cur.getDay() === 0) return true;
        cur.setDate(cur.getDate() + 1);
    }
    return false;
}

/** All working dates (YYYY-MM-DD) a task occupies. Single-day tasks return [date]. */
function getTaskSpanDates(task) {
    if (!task?.date) return [];
    const end = normalizeEndDate(task.date, task.endDate);
    if (!end) return [task.date];
    const result = [];
    const cur = parseLocalYMD(task.date);
    const last = parseLocalYMD(end);
    const skipSun = Boolean(task.skipSunday);
    for (let i = 0; i < MAX_TASK_SPAN_DAYS && cur <= last; i++) {
        if (!(skipSun && cur.getDay() === 0)) result.push(toYMD(cur));
        cur.setDate(cur.getDate() + 1);
    }
    return result.length > 0 ? result : [task.date];
}

/** Position of a day inside a task span, or null when the task does not occur that day. */
function getTaskDaySpanInfo(task, ymd) {
    if (!task?.date) return null;
    if (!task.endDate || task.endDate <= task.date) {
        return task.date === ymd
            ? { dayIndex: 1, totalDays: 1, isMultiDay: false, isStart: true, isEnd: true }
            : null;
    }
    if (ymd < task.date || ymd > task.endDate) return null;
    const dates = getTaskSpanDates(task);
    const idx = dates.indexOf(ymd);
    if (idx === -1) return null;
    return {
        dayIndex: idx + 1,
        totalDays: dates.length,
        isMultiDay: dates.length > 1,
        isStart: idx === 0,
        isEnd: idx === dates.length - 1
    };
}

function taskOccursOnDate(task, ymd) {
    return Boolean(getTaskDaySpanInfo(task, ymd));
}

function taskOverlapsRange(task, rangeStartYmd, rangeEndYmd) {
    if (!task?.date) return false;
    const effEnd = task.endDate && task.endDate > task.date ? task.endDate : task.date;
    if (effEnd < rangeStartYmd || task.date > rangeEndYmd) return false;
    if (!task.skipSunday || effEnd === task.date) return true;
    return getTaskSpanDates(task).some(d => d >= rangeStartYmd && d <= rangeEndYmd);
}

/** Planned hours allocated to one day (evenly split across the task's working days). */
function getTaskHoursForDate(task, ymd) {
    const info = getTaskDaySpanInfo(task, ymd);
    if (!info) return 0;
    if (info.isMultiDay && task.dailySchedule && Object.prototype.hasOwnProperty.call(task.dailySchedule, ymd)) {
        return round2(parseHours(task.dailySchedule[ymd]?.hours));
    }
    const total = Number(task.plannedHours) || 0;
    return info.isMultiDay ? round2(total / info.totalDays) : total;
}

function getTaskHoursInDates(task, ymdList) {
    return round2((ymdList || []).reduce((sum, d) => sum + getTaskHoursForDate(task, d), 0));
}

function formatTaskDateRange(task, includeYear = true) {
    if (!task?.date) return "";
    const dates = getTaskSpanDates(task);
    if (dates.length <= 1) {
        const full = formatDisplayDate(task.date);
        return includeYear ? full : full.slice(0, 5);
    }
    const startFull = formatDisplayDate(dates[0]);
    const endFull = formatDisplayDate(dates[dates.length - 1]);
    return `${startFull.slice(0, 5)} → ${includeYear ? endFull : endFull.slice(0, 5)} (${dates.length} ngày)`;
}

/** Shift a (multi-day) task by deltaDays, preserving its number of working days. */
function shiftTaskSpanDates(task, deltaDays) {
    if (!task?.date) return { date: "", endDate: "" };
    if (!task.endDate || task.endDate <= task.date) {
        return { date: shiftYmdByDays(task.date, deltaDays), endDate: "" };
    }
    if (!task.skipSunday) {
        return { date: shiftYmdByDays(task.date, deltaDays), endDate: shiftYmdByDays(task.endDate, deltaDays) };
    }
    const workCount = getTaskSpanDates(task).length;
    let nextStart = shiftYmdByDays(task.date, deltaDays);
    if (parseLocalYMD(nextStart)?.getDay() === 0) {
        nextStart = shiftYmdByDays(nextStart, deltaDays >= 0 ? 1 : -1);
    }
    let count = 0;
    let nextEnd = nextStart;
    const cur = parseLocalYMD(nextStart);
    for (let i = 0; i < MAX_TASK_SPAN_DAYS * 2; i++) {
        if (cur.getDay() !== 0) count++;
        nextEnd = toYMD(cur);
        if (count >= workCount) break;
        cur.setDate(cur.getDate() + 1);
    }
    return { date: nextStart, endDate: nextEnd > nextStart ? nextEnd : "" };
}

// ===== PER-DAY SCHEDULE FOR MULTI-DAY TASKS (dailySchedule: { ymd: { timeSlot, hours } }) =====

/** Keep only valid per-day entries inside the task span; null when not applicable. */
function normalizeDailySchedule(raw, spanDates) {
    if (!raw || typeof raw !== "object" || !Array.isArray(spanDates) || spanDates.length < 2) return null;
    const out = {};
    spanDates.forEach(ymd => {
        if (Object.prototype.hasOwnProperty.call(raw, ymd) && raw[ymd] && typeof raw[ymd] === "object") {
            const rawSlot = String(raw[ymd].timeSlot || "").trim();
            const slotNorm = parseTimeSlotInfo(rawSlot).normalized || rawSlot || "Linh hoạt";
            out[ymd] = { timeSlot: slotNorm, hours: parseHours(raw[ymd].hours) };
        }
    });
    return Object.keys(out).length > 0 ? out : null;
}

function hasCustomDailySchedule(task) {
    return Boolean(
        task?.endDate &&
        task.endDate > task.date &&
        task.dailySchedule &&
        typeof task.dailySchedule === "object" &&
        Object.keys(task.dailySchedule).length > 0
    );
}

function getTaskTimeSlotForDate(task, ymd) {
    const entry = task?.dailySchedule && ymd ? task.dailySchedule[ymd] : null;
    if (entry && String(entry.timeSlot || "").trim()) return String(entry.timeSlot).trim();
    return task?.timeSlot || "Linh hoạt";
}

/** Minutes-from-midnight of a slot's start, used to order cards inside a day (flexible = last). */
function getTimeSlotSortMinutes(rawSlot) {
    const s = String(rawSlot || "").trim().toLowerCase();
    if (!s || s === "linh hoạt" || s === "linh hoat") return 9999;
    if (s === "cả ngày" || s === "ca ngay" || s === "full day") return 479;
    if (s === "buổi sáng" || s === "ca sáng") return 480;
    if (s === "buổi chiều" || s === "ca chiều") return 780;
    const m = s.match(/(\d{1,2}(?::\d{1,2}|[hg]\d{0,2}))/i);
    const pt = m ? parseTimePoint(m[1]) : null;
    return pt ? pt.hh * 60 + pt.mm : 9999;
}

function formatDailyScheduleSummary(task, maxItems = 3) {
    if (!hasCustomDailySchedule(task)) return "";
    const items = [];
    getTaskSpanDates(task).forEach(ymd => {
        const e = task.dailySchedule[ymd];
        if (!e) return;
        items.push(`${formatDisplayDate(ymd).slice(0, 5)}: ${e.timeSlot}${e.hours > 0 ? ` (${formatNum(e.hours)}h)` : ""}`);
    });
    if (items.length <= maxItems) return items.join(" · ");
    return `${items.slice(0, maxItems).join(" · ")} (+${items.length - maxItems} ngày)`;
}

/** Re-map per-day entries (by working-day order) when the task span moves to new dates. */
function shiftTaskDailySchedule(task, nextDate, nextEndDate) {
    if (!hasCustomDailySchedule(task)) return null;
    const oldDates = getTaskSpanDates(task);
    const newDates = getTaskSpanDates({ date: nextDate, endDate: nextEndDate, skipSunday: Boolean(task.skipSunday) });
    if (newDates.length < 2) return null;
    const mapped = {};
    newDates.forEach((ymd, i) => {
        const oldKey = oldDates[Math.min(i, oldDates.length - 1)];
        const src = task.dailySchedule[oldKey] || { timeSlot: task.timeSlot || "Linh hoạt", hours: 0 };
        mapped[ymd] = { timeSlot: String(src.timeSlot || "Linh hoạt"), hours: parseHours(src.hours) };
    });
    return mapped;
}

/** Parse numeric hours supporting Vietnamese comma decimals (e.g. "1,5" -> 1.5). */
function parseHours(val) {
    if (typeof val === "number") return Number.isFinite(val) && val >= 0 ? Math.round(val * 100) / 100 : 0;
    const str = String(val || "").trim().replace(",", ".");
    if (!str) return 0;
    const num = parseFloat(str);
    return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : 0;
}

/** Parse quantity supporting raw fractions/approx strings (e.g. "30/80" -> 30, "~80" -> 80). */
function parseQty(val) {
    if (typeof val === "number") return Number.isFinite(val) && val >= 0 ? val : 0;
    const str = String(val || "").trim();
    if (!str) return 0;
    const fracMatch = str.match(/^~?\s*(\d+(?:[.,]\d+)?)\s*\//);
    if (fracMatch) {
        const n = parseFloat(fracMatch[1].replace(",", "."));
        return Number.isFinite(n) ? n : 0;
    }
    const clean = str.replace(/^[~≈\s]+/, "").replace(",", ".");
    const num = parseFloat(clean);
    return Number.isFinite(num) && num >= 0 ? num : 0;
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function formatNum(n) {
    const r = round2(n);
    return Number.isInteger(r) ? String(r) : r.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function parseTimePoint(tok) {
    const m = String(tok || "").trim().match(/^(\d{1,2})(?::(\d{1,2})|[hg](\d{1,2})?)?$/i);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2] ?? m[3] ?? 0);
    if (hh < 0 || hh > 24 || mm < 0 || mm >= 60 || (hh === 24 && mm > 0)) return null;
    return { hh, mm, totalHours: hh + mm / 60 };
}

/**
 * Parse custom or preset time slot string into normalized display text and duration in hours.
 * Supports e.g. "08:30-10:00", "8h30-10h", "9g15–11g45", "8h-5h", "08:00–17:00", "Cả ngày", "Tối 20:00-21:30".
 */
export function parseTimeSlotInfo(raw) {
    const s = String(raw || "").trim();
    if (!s) return { normalized: "", hours: null };
    const lower = s.toLowerCase();
    if (lower === "cả ngày" || lower === "ca ngay" || lower === "full day") {
        return { normalized: "Cả ngày", hours: 8 };
    }
    if (lower === "linh hoạt" || lower === "linh hoat") {
        return { normalized: "Linh hoạt", hours: null };
    }
    if (lower === "buổi sáng" || lower === "ca sáng") {
        return { normalized: s, hours: 4 };
    }
    if (lower === "buổi chiều" || lower === "ca chiều") {
        return { normalized: s, hours: 4 };
    }

    const computeSpanHours = (start, end) => {
        let endHrs = end.totalHours;
        let endHh = end.hh;
        if (endHrs <= start.totalHours) {
            if (start.hh >= 7 && start.hh <= 12 && end.hh >= 1 && end.hh <= 7) {
                endHrs += 12;
                endHh += 12;
            } else if (start.hh >= 18) {
                endHrs += 24;
            } else {
                return null;
            }
        }
        let diff = endHrs - start.totalHours;
        // Deduct 1h lunch break when span covers 12:00-13:00 and lasts >= 6 hours
        if (start.totalHours <= 12 && endHrs >= 13 && diff >= 6) {
            diff -= 1;
        }
        return { hours: round2(diff), endHh: endHh % 24, endMm: end.mm };
    };

    const parts = s.split(/\s*(?:[-–—~]|đến|to)\s*/i);
    if (parts.length === 2) {
        const start = parseTimePoint(parts[0]);
        const end = parseTimePoint(parts[1]);
        if (start && end) {
            const span = computeSpanHours(start, end);
            if (span && span.hours > 0) {
                const fmt = (h, m) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
                return {
                    normalized: `${fmt(start.hh, start.mm)}–${fmt(span.endHh, span.endMm)}`,
                    hours: span.hours
                };
            }
        }
    }

    // Embedded time range inside free text, e.g. "Tối 20:00-21:30" or "Ca sáng 8h30-11h"
    const emb = s.match(/(\d{1,2}(?::\d{1,2}|[hg]\d{0,2}))\s*(?:[-–—~]|đến|to)\s*(\d{1,2}(?::\d{1,2}|[hg]\d{0,2}))/i);
    if (emb) {
        const start = parseTimePoint(emb[1]);
        const end = parseTimePoint(emb[2]);
        if (start && end) {
            const span = computeSpanHours(start, end);
            if (span && span.hours > 0) {
                return { normalized: s, hours: span.hours };
            }
        }
    }

    return { normalized: s, hours: null };
}

/** Map Google Sheet nicknames or raw names to canonical user display names. */
function canonicalName(rawName) {
    const trimmed = String(rawName || "").trim();
    if (!trimmed) return "";
    const lower = trimmed.toLowerCase();
    if (NAME_ALIAS_MAP[lower]) return NAME_ALIAS_MAP[lower];
    const matched = (window.allUsersData || []).find(
        u => (u.name || "").trim().toLowerCase() === lower
    );
    return matched ? matched.name.trim() : trimmed;
}

/** Resolve user profile metadata (name, empId, dept, role, initials) by name. */
function resolveMemberInfo(rawName) {
    const name = canonicalName(rawName);
    const users = window.allUsersData || [];
    const user = users.find(u => (u.name || "").trim().toLowerCase() === name.toLowerCase());
    const initials = name
        ? name.split(/\s+/).filter(Boolean).map(p => p[0]).join("").slice(0, 2).toUpperCase()
        : "??";
    return {
        name,
        empId: user?.empId || user?.id || "",
        dept: user?.dept || user?.department || "Chưa phân phòng",
        role: user?.role || "user",
        initials
    };
}

/** Compute Monday..Sunday Date objects for the week containing baseDate. */
function getWeekDates(baseDate) {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    const dates = [];
    for (let i = 0; i < 7; i++) {
        const cur = new Date(d);
        cur.setDate(d.getDate() + i);
        dates.push(cur);
    }
    return dates;
}

/** True when task has a past YYYY-MM-DD deadline and is not yet completed. */
function isOverdue(task, todayYMD) {
    return Boolean(
        task.deadline &&
        /^\d{4}-\d{2}-\d{2}$/.test(task.deadline) &&
        task.deadline < todayYMD &&
        task.status !== "Hoàn thành"
    );
}

/** True when task deadline is within [today, today + 7 days] and not yet completed. */
function isDueSoon(task, todayYMD, plus7YMD) {
    return Boolean(
        task.deadline &&
        /^\d{4}-\d{2}-\d{2}$/.test(task.deadline) &&
        task.deadline >= todayYMD &&
        task.deadline <= plus7YMD &&
        task.status !== "Hoàn thành"
    );
}

function isOnTime(task) {
    return Boolean(
        task.status === "Hoàn thành" &&
        task.completedDate &&
        task.deadline &&
        /^\d{4}-\d{2}-\d{2}$/.test(task.deadline) &&
        task.completedDate <= task.deadline
    );
}

function isLateCompleted(task) {
    return Boolean(
        task.status === "Hoàn thành" &&
        task.completedDate &&
        task.deadline &&
        /^\d{4}-\d{2}-\d{2}$/.test(task.deadline) &&
        task.completedDate > task.deadline
    );
}

// ===== RBAC & CREATIVE DEPARTMENT HELPERS =====

export function isCreativeDepartment(deptRaw) {
    return String(deptRaw || "").trim().toLowerCase().includes("creative");
}

function getCurrentUserResolvedDept() {
    const me = getCurrentUser();
    const users = window.allUsersData || [];
    if (users.length > 0) {
        const myEmpId = String(me.empId || "").trim().toLowerCase();
        const myEmail = String(me.email || "").trim().toLowerCase();
        const myCanon = canonicalName(me.name).toLowerCase();
        const found = users.find(u =>
            (myEmpId && (String(u.id || "").toLowerCase() === myEmpId || String(u.empId || "").toLowerCase() === myEmpId)) ||
            (myEmail && String(u.email || "").trim().toLowerCase() === myEmail) ||
            (myCanon && canonicalName(u.name).toLowerCase() === myCanon)
        );
        if (found && (found.dept || found.department)) {
            return found.dept || found.department;
        }
    }
    return me.dept || "";
}

export function isCurrentUserCreativeOrAdmin() {
    const me = getCurrentUser();
    const role = String(me.role || "").trim().toLowerCase();
    if (role === "admin") return true;
    return isCreativeDepartment(getCurrentUserResolvedDept());
}

function canViewSchedule() {
    return checkPermission("schedule_view") || checkPermission("reports_view");
}

function canManageAll() {
    return isCurrentUserCreativeOrAdmin() && checkPermission("schedule_manage_all");
}

function canCreateOwn() {
    return isCurrentUserCreativeOrAdmin() && (checkPermission("schedule_create_own") || checkPermission("schedule_manage_all"));
}

function syncScheduleCreateButtonsUI() {
    const allowed = canCreateOwn();
    ["btnOpenBulkSchedule", "btnAddScheduleTask", "btnImportScheduleExcel"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle("hidden", !allowed);
    });
}

function isTaskOwner(task) {
    const me = getCurrentUser();
    if (!me.name && !me.empId) return false;
    if (task.assigneeId && me.empId && task.assigneeId === me.empId) return true;
    const myCanon = canonicalName(me.name).toLowerCase();
    const taskCanon = canonicalName(task.assignee).toLowerCase();
    if (myCanon && taskCanon && myCanon === taskCanon) return true;
    if (myCanon && task.createdBy && canonicalName(task.createdBy).toLowerCase() === myCanon) return true;
    return false;
}

function canEditTask(task) {
    if (canManageAll()) return true;
    if (!canCreateOwn()) return false;
    return isTaskOwner(task);
}

// ===== FIRESTORE SYNC =====

function startTasksListener() {
    if (!db || state.unsubTasks) return;
    const tasksRef = collection(db, "schedule_tasks");
    state.unsubTasks = onSnapshot(tasksRef, (snapshot) => {
        const list = [];
        snapshot.forEach(docSnap => {
            const raw = docSnap.data();
            const dateYMD = normalizeDateYMD(raw.date);
            const plannedHours = parseHours(raw.plannedHours);
            const actualHours = parseHours(raw.actualHours);
            const plannedQty = raw.plannedQty !== undefined && raw.plannedQty !== null
                ? parseQty(raw.plannedQty)
                : parseQty(raw.plannedQtyRaw);
            const actualQty = raw.actualQty !== undefined && raw.actualQty !== null
                ? parseQty(raw.actualQty)
                : parseQty(raw.actualQtyRaw);
            const assignee = canonicalName(raw.assignee);
            const memberInfo = resolveMemberInfo(assignee);
            const category = raw.category || "Khác";
            const complexity = resolveTaskComplexity(raw.complexity, plannedHours, category);
            const complexityPoints = getComplexityPoints(complexity);
            const taskEndDate = normalizeEndDate(dateYMD, raw.endDate);
            const taskSkipSunday = Boolean(taskEndDate && raw.skipSunday);
            const taskSpanDates = getTaskSpanDates({ date: dateYMD, endDate: taskEndDate, skipSunday: taskSkipSunday });
            list.push({
                id: docSnap.id,
                ...raw,
                date: dateYMD,
                endDate: taskEndDate,
                skipSunday: taskSkipSunday,
                dailySchedule: normalizeDailySchedule(raw.dailySchedule, taskSpanDates),
                assignee,
                assigneeId: raw.assigneeId || memberInfo.empId || "",
                department: raw.department || memberInfo.dept || "",
                category,
                complexity,
                complexityPoints,
                source: raw.source || "Trong KH tháng",
                timeSlot: raw.timeSlot || "Linh hoạt",
                deadline: normalizeDateYMD(raw.deadline),
                deadlineNote: raw.deadlineNote || (!normalizeDateYMD(raw.deadline) ? (raw.deadline || "") : ""),
                priority: raw.priority || "Trung bình",
                plannedHours,
                actualHours,
                hoursDiff: round2(actualHours - plannedHours),
                plannedQtyRaw: raw.plannedQtyRaw !== undefined ? String(raw.plannedQtyRaw) : (raw.plannedQty ? String(raw.plannedQty) : ""),
                plannedQty,
                actualQtyRaw: raw.actualQtyRaw !== undefined ? String(raw.actualQtyRaw) : (raw.actualQty ? String(raw.actualQty) : ""),
                actualQty,
                status: raw.status || "Chưa bắt đầu",
                progress: Number.isFinite(Number(raw.progress)) ? Number(raw.progress) : (raw.status === "Hoàn thành" ? 100 : 0),
                completedDate: normalizeDateYMD(raw.completedDate),
                approvalStatus: raw.approvalStatus || "Chưa duyệt",
                resultLink: raw.resultLink || "",
                blocker: raw.blocker || "",
                nextStep: raw.nextStep || ""
            });
        });

        list.sort((a, b) => {
            if (a.date !== b.date) return (a.date || "").localeCompare(b.date || "");
            return (a.timeSlot || "").localeCompare(b.timeSlot || "");
        });

        state.tasks = list;
        window.allScheduleTasks = list;
        refreshScheduleFilters();
        if (window.currentPage === "reports") {
            renderReports();
        }
    }, (err) => {
        console.error("[ScheduleManager] Firestore sync error:", err);
    });
}

// ===== FILTERS & DATA SELECTION =====

function getFilterState() {
    const dept = document.getElementById("scheduleDeptFilter")?.value || "all";
    const user = document.getElementById("scheduleUserFilter")?.value || "all";
    const category = document.getElementById("scheduleCategoryFilter")?.value || "all";
    const status = document.getElementById("scheduleStatusFilter")?.value || "all";
    const source = document.getElementById("scheduleSourceFilter")?.value || "all";
    const search = (document.getElementById("scheduleSearchInput")?.value || "").trim().toLowerCase();
    const kpiScope = document.getElementById("kpiScopeSelect")?.value || "month";
    return { dept, user, category, status, source, search, kpiScope };
}

/** Populate department, member, category, and linked-order filter dropdowns. */
export function refreshScheduleFilters() {
    syncScheduleCreateButtonsUI();
    const deptEl = document.getElementById("scheduleDeptFilter");
    const userEl = document.getElementById("scheduleUserFilter");
    const catEl = document.getElementById("scheduleCategoryFilter");
    const modalAssigneeEl = document.getElementById("taskAssignee");
    const ordersDatalist = document.getElementById("scheduleOrdersDatalist");

    // 1. Departments (ưu tiên Creative + các phòng ban có công việc trên lịch)
    if (deptEl) {
        const prev = deptEl.value || "all";
        const deptSet = new Set(["Creative"]);
        (window.allUsersData || []).forEach(u => {
            const d = u.dept || u.department;
            if (d && isCreativeDepartment(d)) deptSet.add(d);
        });
        state.tasks.forEach(t => t.department && t.department !== "Chưa phân phòng" && deptSet.add(t.department));
        const depts = Array.from(deptSet).sort((a, b) => a.localeCompare(b, "vi"));
        deptEl.innerHTML = `<option value="all">Tất cả phòng ban</option>` +
            depts.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
        if (prev && (prev === "all" || deptSet.has(prev))) deptEl.value = prev;
    }

    // 2. Members: lọc riêng nhân sự Creative cho tạo/giao lịch; bộ lọc xem lịch giữ thêm người đã có việc
    const memberMap = new Map();
    (window.allUsersData || []).forEach(u => {
        if (!u.name || u.status === "inactive") return;
        const name = canonicalName(u.name);
        memberMap.set(name.toLowerCase(), {
            name,
            dept: u.dept || u.department || "Chưa phân phòng"
        });
    });
    const creativeMembers = Array.from(memberMap.values())
        .filter(m => isCreativeDepartment(m.dept))
        .sort((a, b) => a.name.localeCompare(b.name, "vi"));

    // Nếu danh sách users chưa kịp tải xong mà người đang đăng nhập là Creative/Admin thì bổ sung tạm
    const me = getCurrentUser();
    const myCanon = canonicalName(me.name);
    if (creativeMembers.length === 0 && myCanon && isCurrentUserCreativeOrAdmin()) {
        creativeMembers.push({ name: myCanon, dept: getCurrentUserResolvedDept() || "Creative" });
    }

    state.tasks.forEach(t => {
        if (!t.assignee) return;
        const key = t.assignee.toLowerCase();
        if (!memberMap.has(key)) {
            memberMap.set(key, { name: t.assignee, dept: t.department || "Chưa phân phòng" });
        }
    });
    const filterableMembers = Array.from(memberMap.values())
        .filter(m => isCreativeDepartment(m.dept) || state.tasks.some(t => canonicalName(t.assignee) === m.name))
        .sort((a, b) => a.name.localeCompare(b.name, "vi"));

    if (userEl) {
        const prev = userEl.value || "all";
        const selectedDept = deptEl?.value || "all";
        const visibleMembers = selectedDept === "all"
            ? filterableMembers
            : filterableMembers.filter(m => m.dept === selectedDept);
        userEl.innerHTML = `<option value="all">Tất cả thành viên</option>` +
            visibleMembers.map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`).join("");
        if (prev === "all" || visibleMembers.some(m => m.name === prev)) {
            userEl.value = prev;
        }
    }

    if (modalAssigneeEl) {
        const prev = modalAssigneeEl.value;
        modalAssigneeEl.innerHTML = creativeMembers
            .map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)} (${escapeHtml(m.dept)})</option>`)
            .join("");
        if (prev && creativeMembers.some(m => m.name === prev)) modalAssigneeEl.value = prev;
    }

    const bulkAssigneeEl = document.getElementById("bulkAssignee");
    if (bulkAssigneeEl) {
        const prev = bulkAssigneeEl.value;
        bulkAssigneeEl.innerHTML = creativeMembers
            .map(m => `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)} (${escapeHtml(m.dept)})</option>`)
            .join("");
        if (prev && creativeMembers.some(m => m.name === prev)) bulkAssigneeEl.value = prev;
    }

    // 3. Categories
    if (catEl) {
        const prevCat = catEl.value || "all";
        const legacyCats = Array.from(new Set(state.tasks.map(t => t.category).filter(Boolean)))
            .filter(c => !SCHEDULE_CATEGORIES.includes(c));
        const allCats = [...SCHEDULE_CATEGORIES, ...legacyCats];
        const signature = allCats.join("|");
        if (catEl.dataset.catSignature !== signature) {
            catEl.innerHTML = `<option value="all">Tất cả hạng mục</option>` +
                allCats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
            catEl.dataset.catSignature = signature;
            catEl.value = prevCat === "all" || allCats.includes(prevCat) ? prevCat : "all";
        }
    }

    // 4. Orders Datalist
    if (ordersDatalist) {
        ordersDatalist.innerHTML = (window.allOrdersData || [])
            .slice(0, 120)
            .map(o => `<option value="${escapeHtml(o.code || "")}">${escapeHtml(o.title || "")}</option>`)
            .join("");
    }
}

function getFilteredTasks(extraOpts = {}) {
    const f = getFilterState();
    const todayYMD = toYMD(new Date());
    const ignoreSearch = Boolean(extraOpts.ignoreSearch);

    return state.tasks.filter(t => {
        if (f.source === "orders") return false;
        if (f.dept !== "all" && t.department !== f.dept) return false;
        if (f.user !== "all" && canonicalName(t.assignee) !== canonicalName(f.user)) return false;
        if (f.category !== "all" && t.category !== f.category) return false;
        if (f.status !== "all") {
            if (f.status === "Quá hạn") {
                if (!isOverdue(t, todayYMD)) return false;
            } else if (t.status !== f.status) {
                return false;
            }
        }
        if (!ignoreSearch && f.search) {
            const hay = `${t.title} ${t.description} ${t.blocker} ${t.nextStep} ${t.linkedOrderCode || ""} ${t.assignee}`.toLowerCase();
            if (!hay.includes(f.search)) return false;
        }
        return true;
    });
}

function getOrderAssignees(order) {
    return [order.assignedVideo, order.assignedPhoto, order.assignedDesign, order.stylist]
        .filter(n => n && n !== "-")
        .map(canonicalName);
}

function getFilteredOrdersForDate(dateYMD) {
    const f = getFilterState();
    if (f.source === "tasks") return [];
    const normFn = window._normalizeDateToYMD || normalizeDateYMD;

    return (window.allOrdersData || []).filter(o => {
        const d = normFn(o.deployDate) || normFn(o.deadline) || "";
        if (dateYMD && d !== dateYMD) return false;
        const assignees = getOrderAssignees(o);
        if (f.user !== "all" && !assignees.includes(canonicalName(f.user))) return false;
        if (f.dept !== "all") {
            const matchesMemberDept = assignees.some(a => resolveMemberInfo(a).dept === f.dept);
            if (o.department !== f.dept && !matchesMemberDept) return false;
        }
        if (f.status !== "all") {
            if (f.status === "Hoàn thành" && o.status !== "Hoàn thành") return false;
            if (f.status === "Đang làm" && o.status !== "Đang xử lý") return false;
            if (f.status === "Chưa bắt đầu" && o.status !== "Chờ duyệt") return false;
        }
        if (f.search) {
            const hay = `${o.code || ""} ${o.title || ""} ${o.content || ""}`.toLowerCase();
            if (!hay.includes(f.search)) return false;
        }
        return true;
    });
}

/**
 * Resolve any raw category text (new names, legacy merged names, order categories, free text)
 * into one of the SCHEDULE_CATEGORIES. `titleHint` helps split legacy merged/generic categories.
 */
function resolveScheduleCategory(rawCat, titleHint = "", fallback = "Khác") {
    const raw = String(rawCat || "").trim();
    if (!raw) return fallback;
    const exact = SCHEDULE_CATEGORIES.find(c => c.toLowerCase() === raw.toLowerCase());
    if (exact) return exact;

    const c = raw.toLowerCase();
    const hint = `${titleHint || ""}`.toLowerCase();
    const isEdit = txt => /dựng|edit|cắt ghép/.test(txt);
    const isShoot = txt => /quay/.test(txt);
    const isRetouch = txt => /hậu kỳ|hau ky|retouch|chỉnh ảnh/.test(txt);
    const isPhotoShoot = txt => /chụp/.test(txt);

    if (isRetouch(c)) return "Hậu kỳ ảnh";
    if (isEdit(c)) return "Dựng video";
    if (isPhotoShoot(c) && !c.includes("/")) return "Chụp ảnh";
    if (isShoot(c) && !c.includes("/")) return "Quay video";
    if (c.includes("quay") && c.includes("dựng")) {
        return isEdit(hint) && !isShoot(hint) ? "Dựng video" : "Quay video";
    }
    if (c.includes("chụp") && c.includes("hậu kỳ")) {
        return isRetouch(hint) && !isPhotoShoot(hint) ? "Hậu kỳ ảnh" : "Chụp ảnh";
    }
    if (c.includes("video") || c.includes("live")) {
        return isEdit(hint) && !isShoot(hint) ? "Dựng video" : "Quay video";
    }
    if (c.includes("ảnh") || c.includes("photo")) {
        return isRetouch(hint) && !isPhotoShoot(hint) ? "Hậu kỳ ảnh" : "Chụp ảnh";
    }
    if (c.includes("thiết kế") || c.includes("design")) return "Thiết kế";
    if (c.includes("styl") || c.includes("mixmatch")) return "Styling mixmatch";
    if (c.includes("nội dung") || c.includes("kịch bản") || c.includes("content")) return "Nội dung / kịch bản";
    if (c.includes("họp") || c.includes("điều phối")) return "Họp / điều phối";
    if (c === "ai" || c.includes("hình ảnh ai") || /\bai\b/.test(c)) return "Hình ảnh AI";
    return fallback;
}

function mapOrderCategoryToSchedule(orderCat, titleHint = "") {
    return resolveScheduleCategory(orderCat, titleHint, "Khác");
}

function getAssignedActiveOrders(memberName, includeAllTeam = false) {
    const canonMember = canonicalName(memberName);
    const closedStatuses = new Set(["Hoàn thành", "Hủy", "Từ chối"]);
    return (window.allOrdersData || []).filter(o => {
        if (closedStatuses.has(o.status)) return false;
        if (includeAllTeam) return true;
        const assignees = getOrderAssignees(o);
        return canonMember && assignees.includes(canonMember);
    });
}

function isOrderLinkedInDay(order, dayTasks) {
    const code = String(order?.code || "").replace(/^#/, "").trim().toUpperCase();
    if (!code) return false;
    return dayTasks.some(t => String(t.linkedOrderCode || "").replace(/^#/, "").trim().toUpperCase() === code);
}

export function syncScheduleReturnUI() {
    const ctx = window._scheduleReturnContext || null;
    const banner = document.getElementById("scheduleReturnBanner");
    const textEl = document.getElementById("scheduleReturnContextText");
    const editBackBtn = document.getElementById("editModalBackToScheduleBtn");
    const viewBackBtn = document.getElementById("viewModalBackToScheduleBtn");
    const active = Boolean(ctx);

    if (banner) banner.classList.toggle("hidden", !active);
    if (editBackBtn) editBackBtn.classList.toggle("hidden", !active);
    if (viewBackBtn) viewBackBtn.classList.toggle("hidden", !active);

    if (active && textEl) {
        const orderPart = ctx.orderCode ? `#${ctx.orderCode}` : "đơn hàng";
        textEl.textContent = ctx.taskTitle
            ? `Đang xem ${orderPart} từ công việc: "${ctx.taskTitle}"`
            : `Đang xem ${orderPart} mở từ Lịch làm việc`;
    }
}

export function clearScheduleReturnContext() {
    window._scheduleReturnContext = null;
    syncScheduleReturnUI();
}

export function jumpToOrderByCode(orderCode, event, taskId = "", clickedYmd = "") {
    if (event) event.stopPropagation();
    const clean = String(orderCode || "").replace(/^#/, "").trim().toUpperCase();
    if (!clean) return;
    const found = (window.allOrdersData || []).find(
        o => String(o.code || "").replace(/^#/, "").trim().toUpperCase() === clean
    );
    if (!found || typeof window.jumpToOrder !== "function") {
        showToast("Không tìm thấy đơn", `Không thấy mã đơn #${clean} trong danh sách đơn hàng.`, "info", "info");
        return;
    }

    const task = taskId
        ? state.tasks.find(t => t.id === taskId)
        : state.tasks.find(t => String(t.linkedOrderCode || "").replace(/^#/, "").trim().toUpperCase() === clean);

    window._scheduleReturnContext = {
        taskId: task?.id || taskId || "",
        orderId: found.id,
        orderCode: clean,
        taskTitle: task?.title || "",
        taskDate: clickedYmd || task?.date || "",
        taskAssignee: task?.assignee || "",
        view: state.currentView,
        anchorTime: state.anchorDate.getTime(),
        mobileWeekDay: state.mobileWeekDay,
        mobileMonthDay: state.mobileMonthDay
    };

    document.getElementById("scheduleTaskDialog")?.close();
    window.jumpToOrder(found.id);
    syncScheduleReturnUI();
}

export function jumpToOrderFromSchedule(orderId, event, ymd = "", assignee = "") {
    if (event) event.stopPropagation();
    const found = (window.allOrdersData || []).find(o => o.id === orderId);
    if (!found || typeof window.jumpToOrder !== "function") return;

    window._scheduleReturnContext = {
        taskId: "",
        orderId: found.id,
        orderCode: String(found.code || "").replace(/^#/, "").trim(),
        taskTitle: found.title || "",
        taskDate: ymd || "",
        taskAssignee: assignee || "",
        view: state.currentView,
        anchorTime: state.anchorDate.getTime(),
        mobileWeekDay: state.mobileWeekDay,
        mobileMonthDay: state.mobileMonthDay
    };

    window.jumpToOrder(found.id);
    syncScheduleReturnUI();
}

export function returnToScheduleFromOrder() {
    const ctx = window._scheduleReturnContext;
    if (!ctx) {
        if (window.navigateTo) window.navigateTo("reports");
        return;
    }

    if (typeof window.closeEditModal === "function") window.closeEditModal();
    if (typeof window.closeViewOrderModal === "function") window.closeViewOrderModal();

    if (ctx.anchorTime) state.anchorDate = new Date(ctx.anchorTime);
    if (ctx.view) state.currentView = ctx.view;
    if (ctx.mobileWeekDay) state.mobileWeekDay = ctx.mobileWeekDay;
    if (ctx.mobileMonthDay) state.mobileMonthDay = ctx.mobileMonthDay;
    if (ctx.taskAssignee) {
        state.collapsedMembers.delete(ctx.taskAssignee);
        if (ctx.taskDate) {
            state.expandedDayCells.add(`${ctx.taskAssignee}__${ctx.taskDate}`);
        }
    }

    window._scheduleReturnContext = null;
    syncScheduleReturnUI();

    window._returningToSchedule = true;
    try {
        if (window.navigateTo) window.navigateTo("reports");
    } finally {
        window._returningToSchedule = false;
    }

    const highlightTarget = () => {
        const esc = (v) => (window.CSS && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\"'));
        let el = null;
        if (ctx.taskId) {
            let candidates = [];
            if (ctx.taskDate) {
                candidates = Array.from(document.querySelectorAll(`[data-schedule-task-id="${esc(ctx.taskId)}"][data-schedule-task-ymd="${esc(ctx.taskDate)}"]`));
            }
            if (candidates.length === 0) {
                candidates = Array.from(document.querySelectorAll(`[data-schedule-task-id="${esc(ctx.taskId)}"]`));
            }
            el = candidates.find(node => node.offsetParent !== null) || candidates[0] || null;
        }
        if (!el && ctx.orderId) {
            const orderNodes = Array.from(document.querySelectorAll(`[data-schedule-order-id="${esc(ctx.orderId)}"]`));
            el = orderNodes.find(node => node.offsetParent !== null) || orderNodes[0] || null;
        }
        if (!el) return;

        el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
        el.classList.remove("schedule-task-return-highlight");
        // Force animation restart if triggered consecutively
        void el.offsetWidth;
        el.classList.add("schedule-task-return-highlight");
        setTimeout(() => {
            el.classList.remove("schedule-task-return-highlight");
        }, 4000);
    };

    requestAnimationFrame(() => {
        setTimeout(highlightTarget, 60);
    });
}

export function openScheduleFromOrder(orderId, dateYMD, memberName, event) {
    if (event) event.stopPropagation();
    const order = (window.allOrdersData || []).find(o => o.id === orderId);
    if (!order) return;
    const normFn = window._normalizeDateToYMD || normalizeDateYMD;
    openScheduleTaskModal(null, {
        date: dateYMD || normFn(order.deployDate) || normFn(order.deadline) || toYMD(new Date()),
        assignee: memberName || canonicalName(getCurrentUser().name),
        title: order.title || `Đơn #${order.code || ""}`,
        category: mapOrderCategoryToSchedule(order.category, order.title),
        deadline: normFn(order.deadline),
        linkedOrderCode: order.code || "",
        description: stripHtmlToText(order.content || "")
    });
}

function getStatusBadgeStyle(status, overdue = false) {
    if (overdue) {
        return {
            card: "bg-rose-50/90 border-rose-500 text-rose-950 dark:bg-rose-950/50 dark:text-rose-100 dark:border-rose-500",
            pill: "bg-rose-600 text-white",
            dot: "bg-rose-500"
        };
    }
    switch (status) {
        case "Hoàn thành":
            return {
                card: "bg-emerald-50/85 border-emerald-500 text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100 dark:border-emerald-500",
                pill: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/70 dark:text-emerald-200",
                dot: "bg-emerald-500"
            };
        case "Đang làm":
            return {
                card: "bg-amber-50/85 border-amber-500 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100 dark:border-amber-500",
                pill: "bg-amber-100 text-amber-800 dark:bg-amber-900/70 dark:text-amber-200",
                dot: "bg-amber-500"
            };
        case "Chưa xong — dời sang ngày khác":
            return {
                card: "bg-orange-50/85 border-orange-400 text-orange-950 dark:bg-orange-950/40 dark:text-orange-100 dark:border-orange-500",
                pill: "bg-orange-100 text-orange-800 dark:bg-orange-900/70 dark:text-orange-200",
                dot: "bg-orange-500"
            };
        case "Tạm dừng / chờ duyệt":
            return {
                card: "bg-purple-50/85 border-purple-400 text-purple-950 dark:bg-purple-950/40 dark:text-purple-100 dark:border-purple-500",
                pill: "bg-purple-100 text-purple-800 dark:bg-purple-900/70 dark:text-purple-200",
                dot: "bg-purple-500"
            };
        default:
            return {
                card: "bg-slate-50 border-slate-300 text-slate-800 dark:bg-slate-800/80 dark:text-slate-100 dark:border-slate-600",
                pill: "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200",
                dot: "bg-slate-400"
            };
    }
}

// ===== SCHEDULE VIEW SWITCHING & NAVIGATION =====

function updatePeriodLabel() {
    const labelEl = document.getElementById("schedulePeriodLabel");
    if (!labelEl) return;
    if (state.currentView === "week") {
        const days = getWeekDates(state.anchorDate);
        const start = days[0];
        const end = days[6];
        labelEl.textContent = `Tuần ${start.getDate()}/${start.getMonth() + 1} – ${end.getDate()}/${end.getMonth() + 1}/${end.getFullYear()}`;
    } else {
        labelEl.textContent = `Tháng ${state.anchorDate.getMonth() + 1} / ${state.anchorDate.getFullYear()}`;
    }
}

export function switchScheduleView(view) {
    state.currentView = view || "week";
    window.currentScheduleView = state.currentView;

    const tabs = [
        { id: "btnScheduleWeek", key: "week", cont: "weeklyScheduleContainer" },
        { id: "btnScheduleMonth", key: "month", cont: "monthlyCalendarContainer" },
        { id: "btnScheduleList", key: "list", cont: "listScheduleContainer" }
    ];

    tabs.forEach(t => {
        const btn = document.getElementById(t.id);
        const cont = document.getElementById(t.cont);
        const active = t.key === state.currentView;
        if (btn) {
            btn.classList.toggle("bg-primary", active);
            btn.classList.toggle("text-white", active);
            btn.classList.toggle("shadow-sm", active);
            btn.classList.toggle("text-slate-500", !active);
            btn.classList.toggle("hover:bg-slate-50", !active);
        }
        if (cont) cont.classList.toggle("hidden", !active);
    });

    updatePeriodLabel();
    if (state.currentView === "week") renderWeeklySchedule();
    else if (state.currentView === "month") renderMonthlyCalendar();
    else renderListSchedule();
}

export function navigateSchedulePeriod(delta) {
    if (state.mobileWeekDay !== "all") state.mobileWeekDay = null;
    state.mobileMonthDay = null;
    if (delta === 0) {
        state.anchorDate = new Date();
    } else if (state.currentView === "week") {
        state.anchorDate = new Date(state.anchorDate.getFullYear(), state.anchorDate.getMonth(), state.anchorDate.getDate() + delta * 7);
    } else {
        state.anchorDate = new Date(state.anchorDate.getFullYear(), state.anchorDate.getMonth() + delta, 1);
    }
    renderReports();
}

export function changeWeek(delta) {
    if (state.mobileWeekDay !== "all") state.mobileWeekDay = null;
    state.anchorDate = new Date(state.anchorDate.getFullYear(), state.anchorDate.getMonth(), state.anchorDate.getDate() + delta * 7);
    renderReports();
}

export function changeMonth(delta) {
    state.mobileMonthDay = null;
    state.anchorDate = new Date(state.anchorDate.getFullYear(), state.anchorDate.getMonth() + delta, 1);
    renderReports();
}

// ===== UI HELPERS: mật độ hiển thị, thu gọn thành viên, chọn ngày trên mobile =====

const DESKTOP_MQ = "(min-width: 768px)";

function isDesktopViewport() {
    return window.matchMedia(DESKTOP_MQ).matches;
}

/** Đồng bộ chiều cao thanh điều hướng để hàng tiêu đề ngày bám dính ngay bên dưới. */
function syncTopNavHeightVar() {
    const nav = document.getElementById("topNav");
    if (!nav) return;
    document.documentElement.style.setProperty("--topnav-height", `${nav.offsetHeight}px`);
}

function updateDensityButtonsUI() {
    const compact = state.density === "compact";
    const onCls = ["bg-primary", "text-white", "shadow-sm"];
    const offCls = ["text-slate-500", "hover:bg-slate-50"];
    [["btnScheduleDensityCompact", compact], ["btnScheduleDensityDetail", !compact]].forEach(([id, active]) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        onCls.forEach(c => btn.classList.toggle(c, active));
        offCls.forEach(c => btn.classList.toggle(c, !active));
        btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
}

export function setScheduleDensity(mode) {
    state.density = mode === "comfortable" ? "comfortable" : "compact";
    try { localStorage.setItem("nevo_schedule_density", state.density); } catch (_) { /* bỏ qua khi bị chặn storage */ }
    updateDensityButtonsUI();
    if (state.currentView === "week") renderWeeklySchedule();
}

export function toggleScheduleMemberCollapse(memberName) {
    if (state.collapsedMembers.has(memberName)) state.collapsedMembers.delete(memberName);
    else state.collapsedMembers.add(memberName);
    renderWeeklySchedule();
}

export function toggleScheduleDayExpand(cellKey, event) {
    if (event) event.stopPropagation();
    if (!cellKey) return;
    if (state.expandedDayCells.has(cellKey)) state.expandedDayCells.delete(cellKey);
    else state.expandedDayCells.add(cellKey);
    renderWeeklySchedule();
}

export function selectMobileWeekDay(value) {
    state.mobileWeekDay = value || null;
    renderWeeklySchedule();
}

export function selectMobileMonthDay(ymd) {
    state.mobileMonthDay = ymd || null;
    renderMonthlyCalendar();
}

/** Hiện số bộ lọc đang bật trên nút "Lọc" (mobile). */
function updateMobileFilterBadge() {
    const ids = ["scheduleDeptFilter", "scheduleUserFilter", "scheduleCategoryFilter", "scheduleStatusFilter", "scheduleSourceFilter"];
    const count = ids.filter(id => (document.getElementById(id)?.value || "all") !== "all").length;
    const badge = document.getElementById("mobileScheduleFilterCount");
    if (!badge) return;
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);
    badge.classList.toggle("inline-flex", count > 0);
}

// ===== SHARED CARD BUILDERS (Lịch tuần / Lịch tháng mobile) =====

/**
 * Thẻ công việc dùng chung.
 * opts: { compact, mobile, showAssignee }
 *  - compact (chỉ desktop): thẻ gọn, nút hoàn thành dạng tick tròn.
 *  - mobile / chi tiết: thẻ đầy đủ, nút "Hoàn thành" rõ ràng dễ chạm.
 */
function buildWeeklyTaskCardHtml(t, todayYMD, opts = {}) {
    const mobile = Boolean(opts.mobile);
    const compact = Boolean(opts.compact) && !mobile;
    const displayYmd = opts.displayYmd || t.date;
    const span = getTaskDaySpanInfo(t, displayYmd) || { dayIndex: 1, totalDays: 1, isMultiDay: false, isStart: true, isEnd: true };
    const displayHours = span.isMultiDay ? getTaskHoursForDate(t, displayYmd) : (t.plannedHours || 0);
    const displayTimeSlot = getTaskTimeSlotForDate(t, displayYmd);
    const hasCustomDay = Boolean(span.isMultiDay && t.dailySchedule && Object.prototype.hasOwnProperty.call(t.dailySchedule, displayYmd));
    const dailyTip = hasCustomDailySchedule(t) ? ` · ${escapeHtml(formatDailyScheduleSummary(t, 10))}` : "";
    const overdue = isOverdue(t, todayYMD);
    const style = getStatusBadgeStyle(t.status, overdue);
    const editable = canEditTask(t);
    const linkHref = safeUrl(t.resultLink);
    const catStyle = CATEGORY_COLORS[t.category] || CATEGORY_COLORS["Khác"];
    const isDone = t.status === "Hoàn thành";
    const statusLabel = overdue
        ? "Quá hạn"
        : isDone
            ? "100%"
            : (t.status === "Đang làm"
                ? "Đang làm"
                : (t.status === "Tạm dừng / chờ duyệt"
                    ? "Tạm dừng"
                    : (t.status === "Chưa xong — dời sang ngày khác" ? "Đã dời" : "Chưa làm")));
    const linkedCodeClean = String(t.linkedOrderCode || "").replace(/^#/, "").trim();
    const idEsc = escapeHtml(t.id);
    const descText = t.description && !String(t.description).startsWith("http") ? String(t.description) : "";
    const tip = escapeHtml([t.title, descText].filter(Boolean).join(" — "));
    const prioBadge = t.priority === "Cao" && !isDone
        ? `<span class="text-[9px] font-black text-rose-600 dark:text-rose-400 whitespace-nowrap" title="Ưu tiên cao">● Cao</span>`
        : "";
    const assigneePill = opts.showAssignee && t.assignee
        ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200 truncate max-w-[9rem]">${escapeHtml(t.assignee)}</span>`
        : "";

    const leftBorder = overdue
        ? "border-l-rose-500"
        : isDone
            ? "border-l-emerald-500"
            : t.status === "Đang làm"
                ? "border-l-amber-500"
                : t.status === "Tạm dừng / chờ duyệt"
                    ? "border-l-purple-500"
                    : t.status === "Chưa xong — dời sang ngày khác"
                        ? "border-l-orange-400"
                        : (catStyle.borderLeft || "border-l-slate-400");
    const stateCls = overdue
        ? "is-overdue"
        : isDone
            ? "is-done"
            : (t.status === "Đang làm" ? "is-in-progress" : "");

    const dragCls = !mobile && editable ? "schedule-draggable-card" : "";
    const dragAttrs = !mobile && editable
        ? `data-drag-task-id="${idEsc}" data-drag-source-ymd="${escapeHtml(displayYmd)}" data-drag-assignee="${escapeHtml(t.assignee)}"`
        : "";
    const taskDataAttrs = `data-schedule-task-id="${idEsc}" data-schedule-task-ymd="${escapeHtml(displayYmd)}"${span.isMultiDay ? ' data-multiday="1"' : ""}`;
    const multiDayPill = span.isMultiDay
        ? `<span class="schedule-multiday-pill" title="Công việc dài ngày: ${escapeHtml(formatTaskDateRange(t))}${t.skipSunday ? " · Bỏ qua CN" : ""} · Tổng ${formatNum(t.plannedHours || 0)}h${dailyTip}"><span class="material-symbols-outlined text-[11px]" aria-hidden="true">date_range</span>Ngày ${span.dayIndex}/${span.totalDays}</span>`
        : "";
    const dragHandle = !mobile && editable
        ? `<button type="button" class="schedule-drag-handle shrink-0" data-drag-handle="1"
                aria-label="Kéo thả hoặc nhấn Alt + Mũi tên trái/phải để đổi ngày công việc ${escapeHtml(t.title)}"
                title="Kéo sang ngày khác (hoặc Alt + ← / →)"
                onclick="event.stopPropagation()">
                <span class="material-symbols-outlined text-[14px]" aria-hidden="true">drag_indicator</span>
            </button>`
        : "";

    const cycleable = editable && !isDone;
    const statusBtn = `<button type="button" ${cycleable ? "" : "disabled"}
            title="${cycleable ? "Đổi nhanh trạng thái (Chưa làm → Đang làm)" : "Trạng thái"}"
            onclick="window.quickCycleTaskStatus('${idEsc}', event)"
            class="inline-flex items-center gap-1 px-1.5 ${mobile ? "min-h-[28px]" : "py-0.5"} rounded-full text-[9px] font-black border border-current/20 ${style.pill} ${cycleable ? "hover:scale-105 transition-transform" : "cursor-default"}">
            <span class="w-1.5 h-1.5 rounded-full ${style.dot}"></span>${statusLabel}
        </button>`;

    const checkLabel = `${isDone ? "Mở lại công việc" : "Đánh dấu hoàn thành công việc"} ${escapeHtml(t.title)}`;
    const inlineCheck = editable
        ? `<button type="button" aria-pressed="${isDone ? "true" : "false"}" aria-label="${checkLabel}"
                onclick="window.toggleTaskComplete('${idEsc}', event)" class="task-complete-check-inline">
                <span class="material-symbols-outlined task-complete-icon text-[18px]" aria-hidden="true">${isDone ? "check_circle" : "radio_button_unchecked"}</span>
            </button>`
        : (isDone ? `<span class="inline-flex shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true"><span class="material-symbols-outlined task-complete-icon-filled text-[18px]">check_circle</span></span>` : "");

    const fullBtn = editable
        ? `<button type="button" aria-pressed="${isDone ? "true" : "false"}" aria-label="${checkLabel}"
                onclick="window.toggleTaskComplete('${idEsc}', event)" class="task-complete-btn w-full justify-center mt-2">
                <span class="material-symbols-outlined task-complete-icon text-[15px]" aria-hidden="true">${isDone ? "check_circle" : "radio_button_unchecked"}</span>
                ${isDone ? "Đã hoàn thành" : "Hoàn thành"}
            </button>`
        : (isDone ? `<div class="mt-2 flex items-center justify-center gap-1 text-[10px] font-black text-emerald-700 dark:text-emerald-300"><span class="material-symbols-outlined task-complete-icon-filled text-[15px]" aria-hidden="true">check_circle</span>Đã hoàn thành</div>` : "");

    if (compact) {
        const rawSlot = String(displayTimeSlot || "").trim();
        const showSlot = Boolean(rawSlot && rawSlot !== "Linh hoạt");
        const showCompactStatus = overdue || (!isDone && t.status !== "Chưa bắt đầu");
        const hasTopRow = Boolean(showSlot || assigneePill || prioBadge || showCompactStatus || span.isMultiDay);

        const compactTopRow = hasTopRow
            ? `<div class="flex items-center justify-between gap-1 mb-1 min-w-0">
                    <div class="flex items-center gap-1 min-w-0">${multiDayPill}<span class="text-[9.5px] font-bold text-slate-500 dark:text-slate-400 truncate">${showSlot ? escapeHtml(rawSlot) : ""}</span></div>
                    <div class="flex items-center gap-1 shrink-0">${assigneePill}${prioBadge}${showCompactStatus ? statusBtn : ""}${dragHandle}</div>
                </div>`
            : "";

        const cCode = t.complexity || resolveTaskComplexity("", t.plannedHours, t.category);
        const cPts = t.complexityPoints || getComplexityPoints(cCode);
        const orderJumpArgs = `'${escapeHtml(linkedCodeClean)}', event, '${idEsc}', '${escapeHtml(displayYmd)}'`;
        const hoursTitle = span.isMultiDay ? ` · ${hasCustomDay ? `Ngày ${span.dayIndex}/${span.totalDays}: ${formatNum(displayHours)}h · ` : ""}Tổng ${formatNum(t.plannedHours || 0)}h / ${span.totalDays} ngày` : "";
        const compactMetaRow = `<div class="flex items-center justify-between gap-1 mt-1.5 min-w-0">
                <div class="flex items-center gap-1 min-w-0 flex-wrap">
                    <span class="px-1.5 py-0.5 rounded text-[9px] font-semibold border truncate max-w-[6.5rem] ${catStyle.badge}">${escapeHtml(t.category)}</span>
                    ${linkedCodeClean ? `<button type="button" onclick="window.jumpToOrderByCode(${orderJumpArgs})" title="Mở đơn hàng #${escapeHtml(linkedCodeClean)}" class="px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-50 text-rose-700 border border-rose-200/80 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800/70">#${escapeHtml(linkedCodeClean)}</button>` : ""}
                    ${t.blocker ? `<span title="Vướng mắc: ${escapeHtml(t.blocker)}" class="inline-flex items-center text-rose-600 dark:text-rose-400"><span class="material-symbols-outlined text-[13px]">warning</span></span>` : ""}
                    ${linkHref ? `<a href="${escapeHtml(linkHref)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="Mở minh chứng" class="inline-flex items-center text-blue-600 dark:text-blue-400 hover:underline"><span class="material-symbols-outlined text-[13px]">link</span></a>` : ""}
                </div>
                <span class="shrink-0 text-[9px] font-bold text-slate-400 dark:text-slate-400 whitespace-nowrap" title="Độ khó ${cCode} (${cPts} điểm quy đổi)${hoursTitle}">${cCode}·${cPts}đ${displayHours ? ` · ${formatNum(displayHours)}h${span.isMultiDay && !hasCustomDay ? "/ng" : ""}` : ""}</span>
            </div>`;

        return `<div ${taskDataAttrs} class="schedule-task-card cursor-pointer ${leftBorder} ${stateCls} ${dragCls}" ${dragAttrs} title="${tip}"
                onclick="window.openScheduleTaskModal('${idEsc}')">
                ${compactTopRow}
                <div class="flex items-start gap-1">
                    ${inlineCheck}
                    <p class="schedule-card-title-compact text-[11px] font-semibold text-slate-800 dark:text-slate-100 leading-snug min-w-0 flex-1 ${isDone ? "line-through text-slate-500 dark:text-slate-400" : ""}">${escapeHtml(t.title)}</p>
                    ${hasTopRow ? "" : dragHandle}
                </div>
                ${compactMetaRow}
            </div>`;
    }

    const cCodeFull = t.complexity || resolveTaskComplexity("", t.plannedHours, t.category);
    const cPtsFull = t.complexityPoints || getComplexityPoints(cCodeFull);
    const orderJumpArgsFull = `'${escapeHtml(linkedCodeClean)}', event, '${idEsc}', '${escapeHtml(displayYmd)}'`;
    const metaRow = `<div class="flex flex-wrap items-center gap-1">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border ${catStyle.badge}">${escapeHtml(t.category)}</span>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300" title="Độ khó ${cCodeFull} (${cPtsFull} điểm quy đổi)">${cCodeFull}·${cPtsFull}đ</span>
            ${linkedCodeClean ? `<button type="button" onclick="window.jumpToOrderByCode(${orderJumpArgsFull})" title="Mở đơn hàng #${escapeHtml(linkedCodeClean)}" class="px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-100/90 text-rose-700 hover:bg-rose-200 dark:bg-rose-900/60 dark:text-rose-200">#${escapeHtml(linkedCodeClean)}</button>` : ""}
            ${t.source === "Việc phát sinh" ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-100/80 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">Phát sinh</span>` : ""}
            ${t.plannedQtyRaw ? `<span class="text-[9px] font-bold opacity-75">${escapeHtml(t.plannedQtyRaw)} ${escapeHtml(t.unit || "")}</span>` : ""}
            ${t.plannedHours ? `<span class="text-[9px] font-bold opacity-75">· ${span.isMultiDay ? `${formatNum(displayHours)}h${hasCustomDay ? "" : "/ng"} (tổng ${formatNum(t.plannedHours)}h)` : `${formatNum(t.plannedHours)}h`}</span>` : ""}
            ${linkHref ? `<a href="${escapeHtml(linkHref)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="Mở minh chứng" class="inline-flex items-center text-blue-600 dark:text-blue-400 hover:underline"><span class="material-symbols-outlined text-[13px]">link</span></a>` : ""}
            ${t.blocker ? `<span title="Vướng mắc: ${escapeHtml(t.blocker)}" class="inline-flex items-center text-rose-600 dark:text-rose-400"><span class="material-symbols-outlined text-[13px]">warning</span></span>` : ""}
        </div>`;

    const headRow = `<div class="flex flex-wrap items-center justify-between gap-x-1 gap-y-0.5 mb-1">
            <div class="flex items-center gap-1 min-w-0">${multiDayPill}<span class="text-[9.5px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">${escapeHtml(displayTimeSlot || "Linh hoạt")}</span></div>
            <div class="flex items-center gap-1 min-w-0">${assigneePill}${prioBadge}${statusBtn}${dragHandle}</div>
        </div>`;

    return `<div ${taskDataAttrs} class="schedule-task-card is-comfortable cursor-pointer ${leftBorder} ${stateCls} ${dragCls}" ${dragAttrs} title="${tip}"
            onclick="window.openScheduleTaskModal('${idEsc}')">
            ${headRow}
            <p class="${mobile ? "text-xs" : "text-[11px] line-clamp-4"} font-bold text-slate-800 dark:text-slate-100 leading-snug mb-1.5 ${isDone ? "line-through text-slate-500 dark:text-slate-400" : ""}">${escapeHtml(t.title)}</p>
            ${descText ? `<p class="text-[10.5px] text-slate-500 dark:text-slate-400 line-clamp-2 mb-1.5">${escapeHtml(descText)}</p>` : ""}
            ${metaRow}
            ${fullBtn}
        </div>`;
}

function buildWeeklyOrderCardHtml(o, ymd, memberName, canAddForMember, opts = {}) {
    const isDone = o.status === "Hoàn thành";
    const canDragOrder = !opts.mobile && canAddForMember && !isDone;
    const dragAttrs = canDragOrder
        ? `data-drag-order-id="${escapeHtml(o.id)}" data-drag-source-ymd="${escapeHtml(ymd)}" data-drag-assignee="${escapeHtml(memberName)}"`
        : "";
    return `<div data-schedule-order-id="${escapeHtml(o.id)}" class="mb-1.5 ${opts.compact ? "p-1.5" : "p-2"} rounded-xl border border-dashed ${isDone ? "border-emerald-300 bg-emerald-50/40 text-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-200" : "border-rose-300 bg-rose-50/50 text-rose-900 dark:bg-rose-950/25 dark:text-rose-200"} ${canDragOrder ? "schedule-draggable-card" : ""} cursor-pointer hover:shadow-sm transition-all"
            ${dragAttrs}
            onclick="window.jumpToOrderFromSchedule('${escapeHtml(o.id)}', event, '${escapeHtml(ymd)}', '${escapeJsStr(memberName)}')">
            <div class="flex items-center justify-between gap-1 text-[9px] font-black uppercase tracking-wider opacity-75">
                <span>Đơn #${escapeHtml(o.code || "")}</span>
                <div class="flex items-center gap-0.5 min-w-0">
                    <span class="truncate">${escapeHtml(o.status || "")}</span>
                    ${canDragOrder ? `<span class="schedule-drag-handle shrink-0" data-drag-handle="1" title="Kéo sang ngày muốn lên lịch" onclick="event.stopPropagation()"><span class="material-symbols-outlined text-[13px]" aria-hidden="true">drag_indicator</span></span>` : ""}
                </div>
            </div>
            ${opts.showAssignee && memberName ? `<p class="text-[9px] font-black opacity-80 truncate mt-0.5">${escapeHtml(memberName)}</p>` : ""}
            <p class="schedule-card-title-compact text-[11px] font-semibold leading-snug mt-0.5">${escapeHtml(o.title || "")}</p>
            ${canAddForMember && !isDone ? `<button type="button" onclick="window.openScheduleFromOrder('${escapeHtml(o.id)}', '${ymd}', '${escapeJsStr(memberName)}', event)"
                class="mt-1.5 px-2 ${opts.mobile ? "py-1.5" : "py-0.5"} rounded-md bg-white/90 dark:bg-slate-800/90 border border-rose-200/80 dark:border-rose-700/60 text-[9px] font-black text-primary hover:bg-primary hover:text-white transition-colors">
                + Lên lịch việc
            </button>` : ""}
        </div>`;
}

// ===== VIEW 1: WEEKLY MATRIX SCHEDULE =====

/** Danh sách việc + đơn của một thành viên trong một ngày (đã loại đơn trùng với việc). */
function getMemberDayItems(member, ymd, ctx) {
    const dayTasks = ctx.filteredTasks
        .filter(t => taskOccursOnDate(t, ymd) && t.assignee === member.name)
        .sort((a, b) =>
            getTimeSlotSortMinutes(getTaskTimeSlotForDate(a, ymd)) - getTimeSlotSortMinutes(getTaskTimeSlotForDate(b, ymd))
            || (a.title || "").localeCompare(b.title || "", "vi"));
    const dayOrders = (ctx.ordersByDay[ymd] || [])
        .filter(o => getOrderAssignees(o).includes(member.name) && !isOrderLinkedInDay(o, dayTasks));
    return { dayTasks, dayOrders };
}

export function renderWeeklySchedule() {
    const headEl = document.getElementById("weeklyScheduleHead");
    const bodyEl = document.getElementById("weeklyScheduleBody");
    const mobileEl = document.getElementById("weeklyMobileView");
    if (!headEl || !bodyEl) return;

    const weekDates = getWeekDates(state.anchorDate);
    const weekYmds = weekDates.map(toYMD);
    const todayYMD = toYMD(new Date());
    const f = getFilterState();
    const canAdd = canCreateOwn();
    const canManage = canManageAll();
    const me = getCurrentUser();
    const filteredTasks = getFilteredTasks();

    // Determine member rows to display
    const memberSet = new Map();
    const addCandidate = (name) => {
        const canon = canonicalName(name);
        if (!canon || canon === "-") return;
        const info = resolveMemberInfo(canon);
        if (f.dept !== "all" && info.dept !== f.dept) return;
        if (f.user !== "all" && canon !== canonicalName(f.user)) return;
        memberSet.set(canon.toLowerCase(), info);
    };

    if (f.user !== "all") {
        addCandidate(f.user);
    } else {
        // Include members with tasks this week, Creative assignees on orders, and Creative department members
        filteredTasks.forEach(t => { if (taskOverlapsRange(t, weekYmds[0], weekYmds[6])) addCandidate(t.assignee); });
        weekYmds.forEach(ymd => {
            getFilteredOrdersForDate(ymd).forEach(o => getOrderAssignees(o).forEach(name => {
                if (isCreativeDepartment(resolveMemberInfo(name).dept)) addCandidate(name);
            }));
        });
        (window.allUsersData || []).forEach(u => {
            if (u.status === "inactive") return;
            const d = u.dept || u.department || "";
            if (f.dept !== "all" || isCreativeDepartment(d)) addCandidate(u.name);
        });
    }

    const members = Array.from(memberSet.values()).sort((a, b) => {
        const aHas = filteredTasks.some(t => taskOverlapsRange(t, weekYmds[0], weekYmds[6]) && t.assignee === a.name);
        const bHas = filteredTasks.some(t => taskOverlapsRange(t, weekYmds[0], weekYmds[6]) && t.assignee === b.name);
        if (aHas !== bHas) return aHas ? -1 : 1;
        return a.name.localeCompare(b.name, "vi");
    });

    const desktop = isDesktopViewport();
    const emptyHtml = `<div class="py-16 text-center text-slate-400">
            <span class="material-symbols-outlined text-5xl opacity-40 block mb-2">event_busy</span>
            <p class="text-xs font-bold uppercase tracking-widest px-4">Không có thành viên hoặc công việc phù hợp bộ lọc</p>
        </div>`;

    if (members.length === 0) {
        if (desktop) {
            headEl.innerHTML = "";
            bodyEl.innerHTML = `<tr><td colspan="8">${emptyHtml}</td></tr>`;
        } else if (mobileEl) {
            mobileEl.innerHTML = emptyHtml;
        }
        return;
    }

    const ordersByDay = {};
    weekYmds.forEach(ymd => { ordersByDay[ymd] = getFilteredOrdersForDate(ymd); });

    const ctx = {
        weekDates, weekYmds, todayYMD, f, canAdd, canManage, me, filteredTasks, members, ordersByDay,
        compact: state.density === "compact",
        defaultAssignee: f.user !== "all" ? f.user : canonicalName(me.name)
    };

    if (desktop) {
        syncTopNavHeightVar();
        renderWeeklyDesktop(ctx);
        if (mobileEl) mobileEl.innerHTML = "";
    } else {
        renderWeeklyMobile(ctx);
    }
}

function buildDayAddButtonsHtml(ymd, memberName, d) {
    const nameJs = escapeJsStr(memberName);
    return `<div class="flex items-center gap-1 opacity-75 sm:opacity-0 group-hover/cell:opacity-100 focus-within:opacity-100 transition-opacity">
            <button type="button" onclick="window.openScheduleTaskModal(null, { date: '${ymd}', assignee: '${nameJs}' })"
                class="flex-1 py-1 rounded-lg border border-dashed border-slate-200 dark:border-slate-700 text-[9.5px] font-bold text-slate-400 hover:text-primary hover:border-primary/40 hover:bg-rose-50/40 dark:hover:bg-rose-950/20 transition-all flex items-center justify-center gap-0.5">
                <span class="material-symbols-outlined text-[13px]">add</span> 1 việc
            </button>
            <button type="button" title="Thêm nhiều việc cho ngày ${d.getDate()}/${d.getMonth() + 1}" aria-label="Thêm nhiều việc cho ngày ${d.getDate()}/${d.getMonth() + 1}" onclick="window.openBulkScheduleModal({ mode: 'day', date: '${ymd}', assignee: '${nameJs}' })"
                class="px-1.5 py-1 rounded-lg border border-dashed border-slate-200 dark:border-slate-700 text-[9.5px] font-bold text-slate-400 hover:text-primary hover:border-primary/40 hover:bg-rose-50/40 dark:hover:bg-rose-950/20 transition-all flex items-center justify-center gap-0.5">
                <span class="material-symbols-outlined text-[13px]">playlist_add</span>
            </button>
        </div>`;
}

const DAILY_STANDARD_HOURS = 8;

function buildDailyCapacityStripHtml(dayHours, taskCount) {
    if (taskCount <= 0 || dayHours <= 0) return "";
    const overloaded = dayHours > DAILY_STANDARD_HOURS;
    const goodLoad = !overloaded && dayHours >= 4;
    const pct = Math.min(100, Math.round((dayHours / DAILY_STANDARD_HOURS) * 100));
    const barCls = overloaded ? "bg-rose-500" : goodLoad ? "bg-emerald-500" : "bg-sky-400";
    const txtCls = overloaded
        ? "text-rose-600 dark:text-rose-400 font-extrabold"
        : goodLoad
            ? "text-emerald-700 dark:text-emerald-400 font-bold"
            : "text-slate-400 dark:text-slate-400 font-bold";
    const statusTxt = overloaded ? "Quá tải!" : (goodLoad ? "Đủ tải" : "Còn trống");
    const tip = overloaded
        ? `Quá tải +${formatNum(round2(dayHours - DAILY_STANDARD_HOURS))}h so với chuẩn 8h/ngày — có thể kéo bớt việc sang ngày còn trống`
        : `Tải công việc trong ngày: ${formatNum(dayHours)} / ${DAILY_STANDARD_HOURS}h chuẩn`;

    return `<div class="mb-1.5 px-1.5 py-1 rounded-md ${overloaded ? "bg-rose-50/95 dark:bg-rose-950/45 border border-rose-200/80 dark:border-rose-800/60" : "bg-white/75 dark:bg-slate-800/55"}" title="${tip}">
            <div class="flex items-center justify-between gap-1 text-[9px] leading-none mb-1 ${txtCls}">
                <span>${formatNum(dayHours)}/${DAILY_STANDARD_HOURS}h</span>
                <span>${statusTxt}</span>
            </div>
            <div class="h-1 rounded-full bg-slate-200/75 dark:bg-slate-700/75 overflow-hidden">
                <div class="h-full ${barCls} rounded-full" style="width:${pct}%"></div>
            </div>
        </div>`;
}

function renderWeeklyDesktop(ctx) {
    const tableEl = document.getElementById("weeklyScheduleTable");
    const headEl = document.getElementById("weeklyScheduleHead");
    const bodyEl = document.getElementById("weeklyScheduleBody");
    let colEl = document.getElementById("weeklyScheduleColgroup");
    const { weekDates, weekYmds, todayYMD, canAdd, canManage, me, filteredTasks, members, compact } = ctx;

    const dayLabels = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"];
    const memberNames = new Set(members.map(m => m.name));
    const dayColStyle = "width:calc((100% - 140px) / 7)";

    if (tableEl) {
        tableEl.classList.add("schedule-weekly-table");
        tableEl.style.tableLayout = "fixed";
        tableEl.style.width = "100%";
        if (!colEl) {
            colEl = document.createElement("colgroup");
            colEl.id = "weeklyScheduleColgroup";
            tableEl.insertBefore(colEl, tableEl.firstChild);
        }
    }

    if (colEl) {
        colEl.innerHTML = `<col class="schedule-member-col" style="width:140px">${weekYmds.map(() => `<col class="schedule-day-col" style="${dayColStyle}">`).join("")}`;
    }

    let headHtml = `<tr class="bg-white dark:bg-slate-900">
        <th scope="col" style="width:140px" class="schedule-member-col py-2.5 px-2.5 text-[10px] font-black text-slate-400 uppercase tracking-wider border-b border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">Thành viên (${members.length})</th>`;
    weekDates.forEach((d, idx) => {
        const ymd = weekYmds[idx];
        const isToday = ymd === todayYMD;
        const dayMemberTasks = filteredTasks.filter(t => taskOccursOnDate(t, ymd) && memberNames.has(t.assignee));
        const dayCount = dayMemberTasks.length;
        const dayTotalHours = round2(dayMemberTasks.reduce((s, t) => s + getTaskHoursForDate(t, ymd), 0));
        headHtml += `<th scope="col" style="${dayColStyle}" class="schedule-day-th py-2.5 px-2 text-center border-b border-slate-200/80 dark:border-slate-800 ${isToday ? "bg-rose-50 dark:bg-[#2a1220] text-rose-600 dark:text-rose-400" : "bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"}">
            <div class="text-xs font-black tracking-tight truncate">${dayLabels[idx]}${isToday ? " · Nay" : ""}</div>
            <div class="text-[10px] font-bold opacity-65 mt-0.5 truncate">${d.getDate()}/${d.getMonth() + 1}${dayCount > 0 ? ` · ${dayCount} việc${dayTotalHours > 0 ? ` · ${formatNum(dayTotalHours)}h` : ""}` : ""}</div>
        </th>`;
    });
    headHtml += `</tr>`;
    headEl.innerHTML = headHtml;

    let bodyHtml = "";
    members.forEach(member => {
        const weekMemberTasks = filteredTasks.filter(t => taskOverlapsRange(t, weekYmds[0], weekYmds[6]) && t.assignee === member.name);
        const doneCount = weekMemberTasks.filter(t => t.status === "Hoàn thành").length;
        const totalCount = weekMemberTasks.length;
        const weekHours = round2(weekMemberTasks.reduce((sum, t) => sum + getTaskHoursInDates(t, weekYmds), 0));
        const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
        const barColor = pct >= 80 ? "bg-emerald-500" : pct >= 40 ? "bg-amber-500" : "bg-rose-500";
        const canAddForMember = canManage || (canAdd && canonicalName(me.name) === member.name);
        const isCollapsed = state.collapsedMembers.has(member.name);
        const nameJs = escapeJsStr(member.name);

        bodyHtml += `<tr class="group/row transition-colors border-b border-slate-200/80 dark:border-slate-800">
            <th scope="row" class="schedule-member-col py-2.5 px-2 text-left align-top bg-white dark:bg-slate-900 border-r border-slate-200/80 dark:border-slate-800">
                <div class="schedule-member-sticky">
                    <div class="flex items-start gap-1.5">
                        <button type="button" onclick="window.openMemberScorecard('${nameJs}')" class="flex items-start gap-1.5 text-left min-w-0 flex-1 group/member">
                            <span class="w-6 h-6 rounded-lg bg-gradient-to-br from-rose-50 to-indigo-50 dark:from-rose-950/60 dark:to-indigo-950/60 flex items-center justify-center text-[9.5px] font-black text-primary border border-rose-200/50 dark:border-rose-800/40 shrink-0">${escapeHtml(member.initials)}</span>
                            <span class="min-w-0">
                                <span class="block text-[11.5px] font-black leading-tight text-slate-800 dark:text-slate-100 line-clamp-2 group-hover/member:text-primary transition-colors">${escapeHtml(member.name)}</span>
                                <span class="block text-[9px] font-bold uppercase tracking-wide text-slate-400 truncate mt-0.5">${escapeHtml(member.dept)}</span>
                            </span>
                        </button>
                        <button type="button" onclick="window.toggleScheduleMemberCollapse('${nameJs}')" aria-expanded="${isCollapsed ? "false" : "true"}" aria-label="${isCollapsed ? "Mở rộng" : "Thu gọn"} lịch của ${escapeHtml(member.name)}" title="${isCollapsed ? "Mở rộng" : "Thu gọn"}"
                            class="shrink-0 w-6 h-6 -mr-0.5 rounded-md flex items-center justify-center text-slate-400 hover:text-primary hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
                            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">${isCollapsed ? "unfold_more" : "unfold_less"}</span>
                        </button>
                    </div>
                    <div class="flex items-center justify-between gap-1 mt-1.5 text-[9.5px] font-bold">
                        <span class="text-slate-600 dark:text-slate-300 whitespace-nowrap">${doneCount}/${totalCount} việc</span>
                        <span class="text-indigo-600 dark:text-indigo-300 whitespace-nowrap">${formatNum(weekHours)}h</span>
                    </div>
                    <div class="h-1 mt-1 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden" role="img" aria-label="Hoàn thành ${pct}%">
                        <div class="h-full ${barColor} rounded-full" style="width: ${pct}%"></div>
                    </div>
                    ${canAddForMember ? `<button type="button" onclick="window.openBulkScheduleModal({ mode: 'week', date: '${weekYmds[0]}', assignee: '${nameJs}' })"
                        class="mt-1.5 w-full py-1 px-1.5 rounded-lg bg-rose-50/80 dark:bg-rose-950/40 text-primary hover:bg-rose-100 dark:hover:bg-rose-950/70 text-[9.5px] font-extrabold flex items-center justify-center gap-0.5 transition-colors">
                        <span class="material-symbols-outlined text-[13px]">playlist_add</span> Lịch tuần
                    </button>` : ""}
                </div>
            </th>`;

        weekDates.forEach((d, idx) => {
            const ymd = weekYmds[idx];
            const isToday = ymd === todayYMD;
            const { dayTasks, dayOrders } = getMemberDayItems(member, ymd, ctx);
            const dropLabel = `${dayLabels[idx]} (${d.getDate()}/${d.getMonth() + 1})`;
            const dropAttrs = canAddForMember
                ? `data-drop-ymd="${ymd}" data-drop-assignee="${escapeHtml(member.name)}" data-drop-label="${escapeHtml(dropLabel)}"`
                : "";
            const tdBase = `schedule-day-cell ${canAddForMember ? "schedule-drop-cell" : ""} py-2 px-1.5 align-top group/cell ${isToday ? "is-today-col" : ""}`;

            const dayHours = round2(dayTasks.reduce((s, t) => s + getTaskHoursForDate(t, ymd), 0));

            if (isCollapsed) {
                const total = dayTasks.length + dayOrders.length;
                const done = dayTasks.filter(t => t.status === "Hoàn thành").length;
                const over = dayHours > DAILY_STANDARD_HOURS;
                bodyHtml += `<td class="${tdBase} cursor-pointer text-center" ${dropAttrs} onclick="window.toggleScheduleMemberCollapse('${nameJs}')" title="Bấm để mở rộng">
                    ${total === 0
                        ? `<span class="text-slate-300 dark:text-slate-600 text-[10px]">—</span>`
                        : `<span class="inline-block px-1.5 py-0.5 rounded-md ${over ? "bg-rose-50 dark:bg-rose-950/50 border-rose-200 text-rose-700 dark:text-rose-300" : "bg-white dark:bg-slate-800 border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300"} border text-[10px] font-bold">${total} việc${dayHours > 0 ? ` · ${formatNum(dayHours)}h` : ""}${done ? ` (${done}✓)` : ""}</span>`}
                    ${canAddForMember ? `<div class="schedule-drop-badge" aria-hidden="true"><span class="material-symbols-outlined text-[13px]">move_down</span><span class="schedule-drop-badge-text">Thả vào ${escapeHtml(dropLabel)}</span></div>` : ""}
                </td>`;
                return;
            }

            const cellKey = `${member.name}__${ymd}`;
            const canCollapseOverflow = compact && dayTasks.length > MAX_VISIBLE_COMPACT_TASKS;
            const isCellExpanded = state.expandedDayCells.has(cellKey);
            let orderedTasks = dayTasks;
            if (canCollapseOverflow) {
                orderedTasks = [...dayTasks].sort((a, b) => {
                    const aDone = a.status === "Hoàn thành" ? 1 : 0;
                    const bDone = b.status === "Hoàn thành" ? 1 : 0;
                    if (aDone !== bDone) return aDone - bDone;
                    return (a.timeSlot || "").localeCompare(b.timeSlot || "");
                });
            }
            const visibleTasks = canCollapseOverflow && !isCellExpanded
                ? orderedTasks.slice(0, MAX_VISIBLE_COMPACT_TASKS)
                : orderedTasks;
            const hiddenCount = orderedTasks.length - visibleTasks.length;

            let cellCards = buildDailyCapacityStripHtml(dayHours, dayTasks.length);
            visibleTasks.forEach(t => { cellCards += buildWeeklyTaskCardHtml(t, todayYMD, { compact, displayYmd: ymd }); });
            if (canCollapseOverflow) {
                const cellKeyJs = escapeJsStr(cellKey);
                cellCards += isCellExpanded
                    ? `<button type="button" onclick="window.toggleScheduleDayExpand('${cellKeyJs}', event)"
                            class="w-full mb-1.5 py-1 px-2 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 text-[10px] font-bold text-slate-500 hover:text-primary transition-colors flex items-center justify-center gap-0.5">
                            Thu gọn bớt <span class="material-symbols-outlined text-[14px]">expand_less</span>
                        </button>`
                    : `<button type="button" onclick="window.toggleScheduleDayExpand('${cellKeyJs}', event)"
                            class="w-full mb-1.5 py-1 px-2 rounded-lg bg-white/90 dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700 text-[10px] font-extrabold text-slate-600 dark:text-slate-300 hover:text-primary hover:border-primary/40 transition-colors flex items-center justify-center gap-0.5">
                            + Xem thêm ${hiddenCount} việc <span class="material-symbols-outlined text-[14px]">expand_more</span>
                        </button>`;
            }
            dayOrders.forEach(o => { cellCards += buildWeeklyOrderCardHtml(o, ymd, member.name, canAddForMember, { compact }); });

            bodyHtml += `<td class="${tdBase}" ${dropAttrs}>
                ${cellCards}
                ${canAddForMember ? `<div class="schedule-drop-badge" aria-hidden="true"><span class="material-symbols-outlined text-[13px]">move_down</span><span class="schedule-drop-badge-text">Thả vào ${escapeHtml(dropLabel)}</span></div>` : ""}
                ${canAddForMember ? buildDayAddButtonsHtml(ymd, member.name, d) : ""}
            </td>`;
        });
        bodyHtml += `</tr>`;
    });

    bodyEl.innerHTML = bodyHtml;
}

function renderWeeklyMobile(ctx) {
    const el = document.getElementById("weeklyMobileView");
    if (!el) return;
    const { weekDates, weekYmds, todayYMD, canAdd, canManage, me, filteredTasks, members } = ctx;
    const shortDays = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
    const longDays = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"];
    const showAssigneePill = members.length > 1;

    const dayCounts = weekYmds.map(ymd => members.reduce((n, m) => {
        const it = getMemberDayItems(m, ymd, ctx);
        return n + it.dayTasks.length + it.dayOrders.length;
    }, 0));
    const weekTotal = dayCounts.reduce((a, b) => a + b, 0);

    let sel = state.mobileWeekDay;
    if (sel !== "all" && !weekYmds.includes(sel)) {
        sel = weekYmds.includes(todayYMD)
            ? todayYMD
            : (weekYmds.find((_, i) => dayCounts[i] > 0) || weekYmds[0]);
        state.mobileWeekDay = sel;
    }

    // Dải chọn ngày cuộn ngang
    let pills = `<button type="button" class="mobile-day-pill" aria-pressed="${sel === "all" ? "true" : "false"}" onclick="window.selectMobileWeekDay('all')">
            <span>Cả tuần</span><span class="pill-count">${weekTotal} việc</span>
        </button>`;
    weekYmds.forEach((ymd, i) => {
        const d = weekDates[i];
        pills += `<button type="button" class="mobile-day-pill ${ymd === todayYMD ? "is-today" : ""}" aria-pressed="${sel === ymd ? "true" : "false"}" aria-label="${longDays[i]} ngày ${d.getDate()}/${d.getMonth() + 1}, ${dayCounts[i]} việc" onclick="window.selectMobileWeekDay('${ymd}')">
            <span>${shortDays[i]}</span><span>${d.getDate()}/${d.getMonth() + 1}</span><span class="pill-count">${dayCounts[i] > 0 ? dayCounts[i] : "—"}</span>
        </button>`;
    });
    const stripHtml = `<div class="no-scrollbar flex items-stretch gap-1.5 p-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 overflow-x-auto" role="group" aria-label="Chọn ngày trong tuần">${pills}</div>`;

    const addBtns = (ymd, assignee) => `<div class="flex items-center gap-1.5 shrink-0">
            <button type="button" aria-label="Thêm 1 việc" onclick="window.openScheduleTaskModal(null, { date: '${ymd}', assignee: '${escapeJsStr(assignee)}' })"
                class="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                <span class="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
            </button>
            <button type="button" aria-label="Thêm nhiều việc" onclick="window.openBulkScheduleModal({ mode: 'day', date: '${ymd}', assignee: '${escapeJsStr(assignee)}' })"
                class="w-9 h-9 rounded-lg bg-rose-50 dark:bg-rose-950/60 text-primary hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                <span class="material-symbols-outlined text-[18px]" aria-hidden="true">playlist_add</span>
            </button>
        </div>`;

    let content = "";
    if (sel !== "all") {
        const idx = weekYmds.indexOf(sel);
        const d = weekDates[idx];
        const ymd = sel;
        content += `<div class="flex items-center justify-between px-3 py-2.5">
                <h3 class="text-sm font-black text-slate-800 dark:text-slate-100 font-headline">${longDays[idx]} · ${formatDisplayDate(ymd)}${ymd === todayYMD ? ` <span class="text-primary">(Hôm nay)</span>` : ""}</h3>
                <span class="text-[11px] font-bold text-slate-400">${dayCounts[idx]} việc</span>
            </div>`;

        const rows = members.map(m => ({ m, ...getMemberDayItems(m, ymd, ctx) }));
        rows.sort((a, b) => (b.dayTasks.length + b.dayOrders.length) - (a.dayTasks.length + a.dayOrders.length));
        let shown = 0;
        rows.forEach(({ m, dayTasks, dayOrders }) => {
            const canAddForMember = canManage || (canAdd && canonicalName(me.name) === m.name);
            const n = dayTasks.length + dayOrders.length;
            if (n === 0 && !canAddForMember) return;
            shown++;
            const wk = filteredTasks.filter(t => taskOverlapsRange(t, weekYmds[0], weekYmds[6]) && t.assignee === m.name);
            const wkDone = wk.filter(t => t.status === "Hoàn thành").length;
            content += `<div class="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50/80 dark:bg-slate-800/50 border-y border-slate-100 dark:border-slate-800">
                    <button type="button" onclick="window.openMemberScorecard('${escapeJsStr(m.name)}')" class="flex items-center gap-2 min-w-0 text-left">
                        <span class="w-[26px] h-[26px] rounded-lg bg-gradient-to-br from-rose-50 to-indigo-50 dark:from-rose-950/60 dark:to-indigo-950/60 flex items-center justify-center text-[10px] font-black text-primary border border-rose-200/50 dark:border-rose-800/40 shrink-0">${escapeHtml(m.initials)}</span>
                        <span class="min-w-0">
                            <span class="block text-xs font-black text-slate-800 dark:text-slate-100 truncate">${escapeHtml(m.name)}</span>
                            <span class="block text-[10px] font-bold text-slate-400 truncate">${n > 0 ? `${n} việc hôm nay` : "Chưa có việc"} · ${wkDone}/${wk.length} tuần</span>
                        </span>
                    </button>
                    ${canAddForMember ? addBtns(ymd, m.name) : ""}
                </div>`;
            if (n > 0) {
                content += `<div class="px-3 pt-2">`;
                dayTasks.forEach(t => { content += buildWeeklyTaskCardHtml(t, todayYMD, { mobile: true, displayYmd: ymd }); });
                dayOrders.forEach(o => { content += buildWeeklyOrderCardHtml(o, ymd, m.name, canAddForMember, { mobile: true }); });
                content += `</div>`;
            }
        });
        if (shown === 0) {
            content += `<div class="py-12 text-center text-slate-400">
                    <span class="material-symbols-outlined text-4xl opacity-40 block mb-1">event_available</span>
                    <p class="text-xs font-bold">Chưa có công việc trong ngày này</p>
                    ${canAdd ? `<button type="button" onclick="window.openScheduleTaskModal(null, { date: '${ymd}', assignee: '${escapeJsStr(ctx.defaultAssignee)}' })" class="mt-3 px-4 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-primary text-xs font-black">+ Thêm công việc ngày này</button>` : ""}
                </div>`;
        }
    } else {
        weekYmds.forEach((ymd, idx) => {
            const d = weekDates[idx];
            const isToday = ymd === todayYMD;
            let dayHtml = "";
            members.forEach(m => {
                const canAddForMember = canManage || (canAdd && canonicalName(me.name) === m.name);
                const { dayTasks, dayOrders } = getMemberDayItems(m, ymd, ctx);
                dayTasks.forEach(t => { dayHtml += buildWeeklyTaskCardHtml(t, todayYMD, { mobile: true, showAssignee: showAssigneePill, displayYmd: ymd }); });
                dayOrders.forEach(o => { dayHtml += buildWeeklyOrderCardHtml(o, ymd, m.name, canAddForMember, { mobile: true, showAssignee: showAssigneePill }); });
            });
            content += `<div class="flex items-center justify-between gap-2 px-3 py-2 border-y border-slate-100 dark:border-slate-800 ${isToday ? "bg-rose-50 dark:bg-[#2a1220]" : "bg-slate-50/80 dark:bg-slate-800/50"}">
                    <h3 class="text-xs font-black ${isToday ? "text-rose-600 dark:text-rose-400" : "text-slate-700 dark:text-slate-200"}">${longDays[idx]} · ${d.getDate()}/${d.getMonth() + 1}${isToday ? " · Nay" : ""}
                        <span class="ml-1 font-bold text-slate-400">${dayCounts[idx] > 0 ? `${dayCounts[idx]} việc` : ""}</span></h3>
                    ${canAdd ? addBtns(ymd, ctx.defaultAssignee) : ""}
                </div>
                <div class="px-3 ${dayHtml ? "pt-2" : "py-2"}">${dayHtml || `<p class="text-[11px] text-slate-400">Chưa có công việc</p>`}</div>`;
        });
    }

    el.innerHTML = `${stripHtml}<div class="pb-3">${content}</div>`;
}

// ===== VIEW 2: MONTHLY CALENDAR =====

export function renderMonthlyCalendar() {
    const grid = document.getElementById("calendarGrid");
    const titleEl = document.getElementById("calendarMonthTitle");
    const detailEl = document.getElementById("monthlyMobileDayDetail");
    if (!grid) return;

    const year = state.anchorDate.getFullYear();
    const month = state.anchorDate.getMonth();
    if (titleEl) titleEl.textContent = `Tháng ${month + 1} / ${year}`;

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startOffset = firstDay === 0 ? 6 : firstDay - 1;
    const todayYMD = toYMD(new Date());
    const filteredTasks = getFilteredTasks();
    const canAdd = canCreateOwn();
    const f = getFilterState();
    const defaultAssignee = f.user !== "all" ? f.user : canonicalName(getCurrentUser().name);
    const mobile = !isDesktopViewport();
    const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;

    // Dữ liệu từng ngày (dùng cho cả lưới và phần chi tiết mobile)
    const dayData = {};
    for (let d = 1; d <= daysInMonth; d++) {
        const ymd = `${monthPrefix}-${String(d).padStart(2, "0")}`;
        const dayTasks = filteredTasks.filter(t => taskOccursOnDate(t, ymd));
        const dayOrders = getFilteredOrdersForDate(ymd).filter(o => !isOrderLinkedInDay(o, dayTasks));
        dayData[ymd] = { dayTasks, dayOrders, total: dayTasks.length + dayOrders.length };
    }

    // Ngày đang chọn trên mobile
    let selected = state.mobileMonthDay;
    if (!selected || !String(selected).startsWith(monthPrefix) || !dayData[selected]) {
        const ymds = Object.keys(dayData);
        selected = dayData[todayYMD] ? todayYMD : (ymds.find(y => dayData[y].total > 0) || ymds[0]);
        state.mobileMonthDay = selected;
    }

    let html = "";
    for (let i = 0; i < startOffset; i++) {
        html += `<div class="bg-slate-50/40 dark:bg-slate-900/40 min-h-[56px] md:min-h-[155px] p-2 border-b border-r border-slate-100 dark:border-slate-800"></div>`;
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const ymd = `${monthPrefix}-${String(d).padStart(2, "0")}`;
        const isToday = ymd === todayYMD;
        const { dayTasks, dayOrders, total: totalItems } = dayData[ymd];
        const isSelectedMobile = mobile && ymd === selected;

        let itemsHtml = "";
        dayTasks.forEach(t => {
            const overdue = isOverdue(t, todayYMD);
            const style = getStatusBadgeStyle(t.status, overdue);
            const shortOwner = f.user === "all" && t.assignee ? `${t.assignee.split(/\s+/).slice(-1)[0]}: ` : "";
            const isDone = t.status === "Hoàn thành";
            const monthEditable = canEditTask(t);
            const idEsc = escapeHtml(t.id);
            const span = getTaskDaySpanInfo(t, ymd) || { dayIndex: 1, totalDays: 1, isMultiDay: false, isStart: true, isEnd: true };
            const spanCornerCls = span.isMultiDay
                ? (span.isStart ? "is-span-start" : span.isEnd ? "is-span-end" : "is-span-mid")
                : "";
            const monthDayHours = span.isMultiDay ? getTaskHoursForDate(t, ymd) : 0;
            const monthTip = span.isMultiDay
                ? `${t.title} · Ngày ${span.dayIndex}/${span.totalDays} · ${getTaskTimeSlotForDate(t, ymd)}${monthDayHours ? ` · ${formatNum(monthDayHours)}h` : ""}`
                : t.title;
            const spanBadgeHtml = span.isMultiDay
                ? `<span class="px-1 rounded bg-indigo-100/90 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 text-[8.5px] font-black shrink-0" title="Ngày ${span.dayIndex}/${span.totalDays}">${span.dayIndex}/${span.totalDays}</span>`
                : "";
            const dragAttrs = !mobile && monthEditable
                ? `data-drag-task-id="${idEsc}" data-drag-source-ymd="${ymd}" data-drag-assignee="${escapeHtml(t.assignee)}"`
                : "";
            const leadHtml = monthEditable
                ? `<button type="button" aria-pressed="${isDone ? "true" : "false"}" aria-label="${isDone ? "Mở lại công việc" : "Đánh dấu hoàn thành công việc"} ${escapeHtml(t.title)}"
                        onclick="window.toggleTaskComplete('${idEsc}', event)" class="task-complete-check shrink-0">
                        <span class="material-symbols-outlined task-complete-icon text-[16px]" aria-hidden="true">${isDone ? "check_circle" : "radio_button_unchecked"}</span>
                    </button>`
                : `<span class="w-1.5 h-1.5 ml-1 rounded-full ${style.dot} shrink-0"></span>`;
            const dragHandle = !mobile && monthEditable
                ? `<button type="button" class="schedule-drag-handle shrink-0" data-drag-handle="1"
                        aria-label="Kéo thả hoặc nhấn Alt + Mũi tên để đổi ngày công việc ${escapeHtml(t.title)}"
                        title="Kéo sang ngày khác (hoặc Alt + ← / →)"
                        onclick="event.stopPropagation()">
                        <span class="material-symbols-outlined text-[13px]" aria-hidden="true">drag_indicator</span>
                    </button>`
                : "";
            itemsHtml += `
                <div role="button" tabindex="0" data-schedule-task-id="${idEsc}" data-schedule-task-ymd="${ymd}" ${span.isMultiDay ? 'data-multiday="1"' : ""} ${dragAttrs}
                    onclick="window.openScheduleTaskModal('${idEsc}')"
                    onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target===this){event.preventDefault();window.openScheduleTaskModal('${idEsc}')}}"
                    title="${escapeHtml(monthTip)}"
                    class="w-full mb-1 pr-1 rounded-lg border-l-2 text-[10px] font-semibold flex items-center gap-0.5 cursor-pointer hover:brightness-95 transition-all schedule-month-task-pill ${spanCornerCls} ${style.card} ${isDone ? "opacity-75" : ""} ${!mobile && monthEditable ? "schedule-draggable-card" : ""}">
                    ${leadHtml}
                    ${spanBadgeHtml}
                    <span class="flex-1 min-w-0 text-left truncate py-1 ${isDone ? "line-through opacity-80" : ""}">${escapeHtml(shortOwner + t.title)}</span>
                    ${t.linkedOrderCode ? `<button type="button" onclick="window.jumpToOrderByCode('${escapeHtml(String(t.linkedOrderCode).replace(/^#/, "").trim())}', event, '${idEsc}', '${ymd}')" title="Mở đơn #${escapeHtml(String(t.linkedOrderCode).replace(/^#/, "").trim())}" class="px-1 py-0.5 rounded bg-rose-100/90 dark:bg-rose-950/70 text-rose-700 dark:text-rose-200 text-[8.5px] font-black shrink-0 hover:bg-rose-200">#${escapeHtml(String(t.linkedOrderCode).replace(/^#/, "").trim())}</button>` : ""}
                    ${dragHandle}
                </div>`;
        });

        dayOrders.forEach(o => {
            const dot = o.status === "Hoàn thành" ? "bg-emerald-500" : "bg-rose-500";
            itemsHtml += `
                <button type="button" data-schedule-order-id="${escapeHtml(o.id)}" onclick="window.jumpToOrderFromSchedule('${escapeHtml(o.id)}', event, '${ymd}')"
                    class="w-full text-left mb-1 px-2 py-1 rounded-lg bg-slate-100/80 dark:bg-slate-800 border-l-2 border-rose-400 text-[10px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 hover:bg-slate-200/70 transition-all">
                    <span class="w-1.5 h-1.5 rounded-full ${dot} shrink-0"></span>
                    <span class="truncate">#${escapeHtml(o.code || "")}: ${escapeHtml(o.title || "")}</span>
                </button>`;
        });

        // Chấm trạng thái gọn cho mobile (tối đa 4 chấm)
        const dotColors = [
            ...dayTasks.map(t => getStatusBadgeStyle(t.status, isOverdue(t, todayYMD)).dot),
            ...dayOrders.map(o => (o.status === "Hoàn thành" ? "bg-emerald-500" : "bg-rose-500"))
        ];
        const dotsHtml = totalItems > 0
            ? `<div class="schedule-month-mobile-dots">
                    ${dotColors.slice(0, 4).map(c => `<span class="w-1.5 h-1.5 rounded-full ${c}"></span>`).join("")}
                    ${totalItems > 4 ? `<span class="text-[9px] font-black text-slate-400">+${totalItems - 4}</span>` : ""}
                </div>`
            : "";

        const monthDropLabel = `${getWeekdayLabel(ymd)} (${d}/${month + 1})`;
        const monthDropAttrs = !mobile && canAdd
            ? `data-drop-ymd="${ymd}" data-drop-label="${escapeHtml(monthDropLabel)}"`
            : "";

        html += `
            <div ${mobile ? `data-ymd="${ymd}" role="button" tabindex="0" aria-label="Ngày ${d}/${month + 1}, ${totalItems} việc" onclick="window.selectMobileMonthDay('${ymd}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();window.selectMobileMonthDay('${ymd}')}"` : monthDropAttrs}
                class="schedule-month-cell ${!mobile && canAdd ? "schedule-drop-cell" : ""} bg-white dark:bg-slate-900 md:min-h-[155px] p-1.5 border-b border-r border-slate-100 dark:border-slate-800 group/day flex flex-col ${isToday ? "ring-2 ring-inset ring-primary/30 bg-rose-50/20 dark:bg-rose-950/15" : ""} ${isSelectedMobile ? "is-selected" : ""}">
                <div class="flex items-center justify-center md:justify-between mb-1.5">
                    <div class="flex items-center gap-1.5">
                        <span class="text-xs font-black ${isToday ? "bg-primary text-white w-6 h-6 flex items-center justify-center rounded-full shadow-sm" : "text-slate-500 dark:text-slate-400"}">${d}</span>
                        ${totalItems > 0 ? `<span class="hidden md:inline text-[10px] font-bold text-slate-400">· ${totalItems} việc</span>` : ""}
                    </div>
                    ${canAdd ? `<div class="schedule-month-desktop-actions flex items-center gap-1 opacity-0 group-hover/day:opacity-100 focus-within:opacity-100 transition-all">
                        <button type="button" title="Thêm 1 việc ngày ${d}/${month + 1}" aria-label="Thêm 1 việc ngày ${d}/${month + 1}" onclick="window.openScheduleTaskModal(null, { date: '${ymd}', assignee: '${escapeJsStr(defaultAssignee)}' })"
                            class="w-5 h-5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                            <span class="material-symbols-outlined text-[13px]">add</span>
                        </button>
                        <button type="button" title="Thêm nhiều việc ngày ${d}/${month + 1}" aria-label="Thêm nhiều việc ngày ${d}/${month + 1}" onclick="window.openBulkScheduleModal({ mode: 'day', date: '${ymd}', assignee: '${escapeJsStr(defaultAssignee)}' })"
                            class="w-5 h-5 rounded-md bg-rose-50 dark:bg-rose-950/60 text-primary hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                            <span class="material-symbols-outlined text-[13px]">playlist_add</span>
                        </button>
                    </div>` : ""}
                </div>
                <div class="schedule-month-desktop-items space-y-0.5 overflow-y-auto max-h-[250px] pr-0.5">
                    ${itemsHtml}
                </div>
                ${!mobile && canAdd ? `<div class="schedule-drop-badge" aria-hidden="true"><span class="material-symbols-outlined text-[13px]">move_down</span><span class="schedule-drop-badge-text">Thả vào ${d}/${month + 1}</span></div>` : ""}
                ${dotsHtml}
            </div>`;
    }

    grid.innerHTML = html;

    // Chi tiết ngày đang chọn (chỉ mobile)
    if (!detailEl) return;
    if (!mobile) {
        detailEl.innerHTML = "";
        return;
    }
    const sel = dayData[selected];
    const showAssignee = f.user === "all";
    let detailHtml = `<div class="flex items-center justify-between gap-2 mb-2">
            <h3 class="text-sm font-black text-slate-800 dark:text-slate-100 font-headline">${escapeHtml(getWeekdayLabel(selected))} · ${escapeHtml(formatDisplayDate(selected))}
                <span class="ml-1 text-[11px] font-bold text-slate-400">${sel.total} việc</span></h3>
            ${canAdd ? `<div class="flex items-center gap-1.5 shrink-0">
                <button type="button" aria-label="Thêm 1 việc" onclick="window.openScheduleTaskModal(null, { date: '${selected}', assignee: '${escapeJsStr(defaultAssignee)}' })"
                    class="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                    <span class="material-symbols-outlined text-[18px]" aria-hidden="true">add</span>
                </button>
                <button type="button" aria-label="Thêm nhiều việc" onclick="window.openBulkScheduleModal({ mode: 'day', date: '${selected}', assignee: '${escapeJsStr(defaultAssignee)}' })"
                    class="w-9 h-9 rounded-lg bg-rose-50 dark:bg-rose-950/60 text-primary hover:bg-primary hover:text-white flex items-center justify-center transition-all">
                    <span class="material-symbols-outlined text-[18px]" aria-hidden="true">playlist_add</span>
                </button>
            </div>` : ""}
        </div>`;
    if (sel.total === 0) {
        detailHtml += `<p class="py-6 text-center text-xs font-bold text-slate-400">Chưa có công việc trong ngày này</p>`;
    } else {
        sel.dayTasks.forEach(t => { detailHtml += buildWeeklyTaskCardHtml(t, todayYMD, { mobile: true, showAssignee, displayYmd: selected }); });
        sel.dayOrders.forEach(o => {
            const assignee = getOrderAssignees(o)[0] || "";
            const canAddOrder = Boolean(assignee) && (canManageAll() || (canAdd && canonicalName(getCurrentUser().name) === canonicalName(assignee)));
            detailHtml += buildWeeklyOrderCardHtml(o, selected, assignee, canAddOrder, { mobile: true });
        });
    }
    detailEl.innerHTML = detailHtml;
}

// ===== VIEW 3: DETAILED LIST TABLE =====

export function renderListSchedule() {
    const bodyEl = document.getElementById("listScheduleBody");
    if (!bodyEl) return;

    const year = state.anchorDate.getFullYear();
    const monthIdx = state.anchorDate.getMonth();
    const monthPrefix = `${year}-${String(monthIdx + 1).padStart(2, "0")}`;
    const monthDays = new Date(year, monthIdx + 1, 0).getDate();
    const monthStart = `${monthPrefix}-01`;
    const monthEnd = `${monthPrefix}-${String(monthDays).padStart(2, "0")}`;
    const todayYMD = toYMD(new Date());
    const canManage = canManageAll();

    const rows = getFilteredTasks().filter(t => taskOverlapsRange(t, monthStart, monthEnd));

    if (rows.length === 0) {
        bodyEl.innerHTML = `<tr><td colspan="9" class="py-16 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">Chưa có công việc nào trong tháng ${state.anchorDate.getMonth() + 1}/${year} khớp bộ lọc</td></tr>`;
        return;
    }

    bodyEl.innerHTML = rows.map(t => {
        const overdue = isOverdue(t, todayYMD);
        const editable = canEditTask(t);
        const style = getStatusBadgeStyle(t.status, overdue);
        const linkHref = safeUrl(t.resultLink);
        const isDone = t.status === "Hoàn thành";

        const linkedCodeClean = String(t.linkedOrderCode || "").replace(/^#/, "").trim();
        const spanCount = getTaskSpanDates(t).length;
        const dailySummary = formatDailyScheduleSummary(t, 3);

        return `<tr data-schedule-task-id="${escapeHtml(t.id)}" class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 transition-colors ${overdue ? "bg-rose-50/30 dark:bg-rose-950/15" : ""}">
            <th scope="row" class="py-3 px-4 text-left align-top whitespace-nowrap border-r border-slate-100 dark:border-slate-800">
                <div class="text-xs font-black text-slate-800 dark:text-slate-100">${escapeHtml(formatTaskDateRange(t))}</div>
                <div class="text-[10px] font-bold text-slate-400 whitespace-normal max-w-[230px]" title="${escapeHtml(formatDailyScheduleSummary(t, 12) || t.timeSlot)}">${escapeHtml(spanCount > 1 ? `${spanCount} ngày` : getWeekdayLabel(t.date))} · ${escapeHtml(dailySummary || t.timeSlot)}</div>
            </th>
            <td class="py-3 px-4 align-top min-w-[240px]">
                <button type="button" onclick="window.openScheduleTaskModal('${escapeHtml(t.id)}')" class="text-left font-bold text-xs text-slate-800 dark:text-slate-100 hover:text-primary transition-colors ${isDone ? "line-through opacity-70" : ""}">
                    ${escapeHtml(t.title)}
                </button>
                ${t.description && !t.description.startsWith("http") ? `<p class="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">${escapeHtml(t.description)}</p>` : ""}
                ${t.blocker ? `<p class="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-1 flex items-center gap-1"><span class="material-symbols-outlined text-[12px]">warning</span>${escapeHtml(t.blocker)}</p>` : ""}
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <button type="button" onclick="window.openMemberScorecard('${escapeHtml(t.assignee)}')" class="text-xs font-bold text-slate-700 dark:text-slate-200 hover:text-primary">
                    ${escapeHtml(t.assignee)}
                </button>
                <div class="text-[10px] text-slate-400">${escapeHtml(t.department)}</div>
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <div class="flex items-center gap-1 flex-wrap">
                    <span class="px-2 py-0.5 rounded-md text-[10px] font-bold border ${(CATEGORY_COLORS[t.category] || CATEGORY_COLORS["Khác"]).badge}">${escapeHtml(t.category)}</span>
                    ${linkedCodeClean ? `<button type="button" onclick="window.jumpToOrderByCode('${escapeHtml(linkedCodeClean)}', event, '${escapeHtml(t.id)}')" title="Mở đơn hàng #${escapeHtml(linkedCodeClean)}" class="px-1.5 py-0.5 rounded text-[10px] font-black bg-rose-50 text-rose-700 border border-rose-200/80 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-200">#${escapeHtml(linkedCodeClean)}</button>` : ""}
                </div>
                <div class="text-[10px] mt-1 font-semibold ${t.source === "Việc phát sinh" ? "text-amber-600 dark:text-amber-400" : "text-slate-400"}">${escapeHtml(t.source)}</div>
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap text-xs">
                ${t.deadline ? `<span class="font-bold ${overdue ? "text-rose-600 dark:text-rose-400" : "text-slate-700 dark:text-slate-300"}">${escapeHtml(formatDisplayDate(t.deadline))}${overdue ? " (Quá hạn)" : ""}</span>` : `<span class="text-slate-400">${escapeHtml(t.deadlineNote || "—")}</span>`}
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <div class="flex items-center gap-1 text-xs">
                    <span class="text-slate-400 font-semibold">${formatNum(t.plannedHours)}h</span>
                    <span class="text-slate-300">/</span>
                    <input type="number" step="0.25" min="0" value="${t.actualHours || ""}" placeholder="TT"
                        aria-label="Giờ thực tế cho ${escapeHtml(t.title)}"
                        ${editable ? "" : "disabled"}
                        onchange="window.inlineUpdateTaskField('${escapeHtml(t.id)}', 'actualHours', this.value)"
                        class="w-16 px-1.5 py-1 text-xs font-bold border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-right">
                </div>
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <div class="flex items-center gap-1 text-xs">
                    <span class="text-slate-400 font-semibold">${escapeHtml(t.plannedQtyRaw || "0")}</span>
                    <span class="text-slate-300">/</span>
                    <input type="text" value="${escapeHtml(t.actualQtyRaw || "")}" placeholder="TT"
                        aria-label="Số lượng thực tế cho ${escapeHtml(t.title)}"
                        ${editable ? "" : "disabled"}
                        onchange="window.inlineUpdateTaskField('${escapeHtml(t.id)}', 'actualQty', this.value)"
                        class="w-16 px-1.5 py-1 text-xs font-bold border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-right">
                </div>
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" ${editable ? "" : "disabled"} aria-pressed="${isDone ? "true" : "false"}"
                        aria-label="${isDone ? "Mở lại công việc" : "Đánh dấu hoàn thành công việc"} ${escapeHtml(t.title)}"
                        onclick="window.toggleTaskComplete('${escapeHtml(t.id)}', event)"
                        class="task-complete-btn">
                        <span class="material-symbols-outlined task-complete-icon text-[15px]" aria-hidden="true">${isDone ? "check_circle" : "radio_button_unchecked"}</span>
                        ${isDone ? "Đã xong" : "Hoàn thành"}
                    </button>
                    <select aria-label="Trạng thái công việc ${escapeHtml(t.title)}"
                        ${editable ? "" : "disabled"}
                        onchange="window.inlineUpdateTaskField('${escapeHtml(t.id)}', 'status', this.value)"
                        class="text-[11px] font-bold rounded-lg px-2 py-1 border border-slate-200 dark:border-slate-700 ${style.pill}">
                        ${SCHEDULE_STATUSES.map(st => `<option value="${escapeHtml(st)}" ${t.status === st ? "selected" : ""}>${escapeHtml(st)}</option>`).join("")}
                    </select>
                </div>
            </td>
            <td class="py-3 px-3 align-top whitespace-nowrap">
                <div class="flex items-center gap-2">
                    <select aria-label="Duyệt công việc ${escapeHtml(t.title)}"
                        ${canManage ? "" : "disabled"}
                        onchange="window.inlineUpdateTaskField('${escapeHtml(t.id)}', 'approvalStatus', this.value)"
                        class="text-[11px] font-bold rounded-lg px-2 py-1 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
                        ${SCHEDULE_APPROVALS.map(ap => `<option value="${escapeHtml(ap)}" ${t.approvalStatus === ap ? "selected" : ""}>${escapeHtml(ap)}</option>`).join("")}
                    </select>
                    ${linkHref ? `<a href="${escapeHtml(linkHref)}" target="_blank" rel="noopener noreferrer" title="Xem kết quả" class="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100"><span class="material-symbols-outlined text-[15px]">open_in_new</span></a>` : ""}
                </div>
            </td>
        </tr>`;
    }).join("");
}

// ===== KPI & 14-METRIC MEMBER MEASUREMENT =====

function getMeasurementTasksScope() {
    const f = getFilterState();
    const baseTasks = getFilteredTasks();
    if (f.kpiScope === "week") {
        const weekYmds = getWeekDates(state.anchorDate).map(toYMD);
        const start = weekYmds[0];
        const end = weekYmds[6];
        const label = `Tuần ${formatDisplayDate(start).slice(0, 5)} – ${formatDisplayDate(end)}`;
        return {
            label,
            tasks: baseTasks.filter(t => taskOverlapsRange(t, start, end))
        };
    }
    const year = state.anchorDate.getFullYear();
    const month = state.anchorDate.getMonth() + 1;
    const prefix = `${year}-${String(month).padStart(2, "0")}`;
    const monthStart = `${prefix}-01`;
    const monthEnd = `${prefix}-${String(new Date(year, month, 0).getDate()).padStart(2, "0")}`;
    return {
        label: `Tháng ${month}/${year}`,
        tasks: baseTasks.filter(t => taskOverlapsRange(t, monthStart, monthEnd))
    };
}

/** Aggregate 14+ KPI metrics for a task array. */
function computeTaskMetrics(tasks, todayYMD, plus7YMD) {
    let completed = 0;
    let inProgress = 0;
    let notStarted = 0;
    let deferred = 0;
    let paused = 0;
    let overdue = 0;
    let dueSoon = 0;
    let onTime = 0;
    let late = 0;
    let plannedHours = 0;
    let actualHours = 0;
    let plannedQty = 0;
    let actualQty = 0;
    let plannedPoints = 0;
    let earnedPoints = 0;
    let unplanned = 0;
    let approvedOk = 0;
    let needsFix = 0;
    let blockers = 0;

    tasks.forEach(t => {
        if (t.status === "Hoàn thành") completed++;
        else if (t.status === "Đang làm") inProgress++;
        else if (t.status === "Chưa xong — dời sang ngày khác") deferred++;
        else if (t.status === "Tạm dừng / chờ duyệt") paused++;
        else notStarted++;

        if (isOverdue(t, todayYMD)) overdue++;
        if (isDueSoon(t, todayYMD, plus7YMD)) dueSoon++;
        if (isOnTime(t)) onTime++;
        if (isLateCompleted(t)) late++;

        plannedHours += t.plannedHours || 0;
        actualHours += t.actualHours || 0;
        plannedQty += t.plannedQty || 0;
        actualQty += t.actualQty || 0;

        const pts = t.complexityPoints || getComplexityPoints(resolveTaskComplexity(t.complexity, t.plannedHours, t.category));
        plannedPoints += pts;
        if (t.status === "Hoàn thành") earnedPoints += pts;

        if (t.source === "Việc phát sinh") unplanned++;
        if (t.approvalStatus === "Đạt") approvedOk++;
        else if (t.approvalStatus === "Cần sửa lại") needsFix++;
        if (t.blocker && t.blocker.trim()) blockers++;
    });

    const total = tasks.length;
    const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
    const unplannedRate = total > 0 ? Math.round((unplanned / total) * 100) : 0;
    const pointsRate = plannedPoints > 0 ? Math.round((earnedPoints / plannedPoints) * 100) : 0;

    return {
        total,
        completed,
        inProgress,
        notStarted,
        deferred,
        paused,
        overdue,
        dueSoon,
        onTime,
        late,
        completionRate,
        plannedHours: round2(plannedHours),
        actualHours: round2(actualHours),
        hoursDiff: round2(actualHours - plannedHours),
        plannedQty: round2(plannedQty),
        actualQty: round2(actualQty),
        plannedPoints,
        earnedPoints,
        pointsRate,
        unplanned,
        unplannedRate,
        approvedOk,
        needsFix,
        blockers
    };
}

function getMemberRatingBadge(m) {
    if (m.total === 0) return { label: "Chưa có việc", cls: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400" };
    if (m.overdue > 2 || (m.completionRate < 40 && m.completed < m.total)) {
        return { label: "Cần chú ý", cls: "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300" };
    }
    if (m.completionRate >= 85 && m.overdue === 0) {
        return { label: "Xuất sắc", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300" };
    }
    if (m.completionRate >= 60) {
        return { label: "Tốt", cls: "bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300" };
    }
    return { label: "Đang triển khai", cls: "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300" };
}

function renderSummaryAndMemberMeasurement() {
    const today = new Date();
    const todayYMD = toYMD(today);
    const plus7YMD = toYMD(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7));
    const { label, tasks } = getMeasurementTasksScope();
    const summary = computeTaskMetrics(tasks, todayYMD, plus7YMD);

    const periodBadge = document.getElementById("kpiPeriodBadge");
    if (periodBadge) periodBadge.textContent = label;

    // 6 Summary Cards
    const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setText("kpiTotalTasks", String(summary.total));
    const pillsEl = document.getElementById("kpiBreakdownPills");
    if (pillsEl) {
        pillsEl.innerHTML = `
            <span class="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">Xong: ${summary.completed}</span>
            <span class="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 text-[10px] font-bold">Đang làm: ${summary.inProgress}</span>
            <span class="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">Chờ: ${summary.notStarted}</span>
            ${summary.deferred > 0 ? `<span class="px-2 py-0.5 rounded-md bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 text-[10px] font-bold">Dời: ${summary.deferred}</span>` : ""}
        `;
    }

    setText("kpiCompletionRate", `${summary.completionRate}%`);
    const barEl = document.getElementById("kpiCompletionBar");
    if (barEl) barEl.style.width = `${summary.completionRate}%`;
    setText("kpiSourceRatio", `Trong KH: ${summary.total - summary.unplanned} · Phát sinh: ${summary.unplanned} (${summary.unplannedRate}%)`);

    setText("kpiOnTimeSummary", `${summary.onTime} / ${summary.late}`);
    const overdueBadge = document.getElementById("kpiOverdueBadge");
    if (overdueBadge) {
        overdueBadge.textContent = `Quá hạn: ${summary.overdue} · Sắp hạn 7 ngày: ${summary.dueSoon}`;
        overdueBadge.className = `text-[11px] font-bold mt-2 ${summary.overdue > 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-500 dark:text-slate-400"}`;
    }

    setText("kpiHoursSummary", `${formatNum(summary.actualHours)} / ${formatNum(summary.plannedHours)}h`);
    const diffSign = summary.hoursDiff > 0 ? "+" : "";
    setText("kpiHoursDiff", `Chênh lệch (TT − DK): ${diffSign}${formatNum(summary.hoursDiff)} giờ`);

    setText("kpiQtySummary", `${formatNum(summary.actualQty)} / ${formatNum(summary.plannedQty)}`);
    setText("kpiQtyDetail", `Điểm QĐ (Đạt/KH): ${summary.earnedPoints} / ${summary.plannedPoints}đ (${summary.pointsRate}%)`);

    setText("kpiApprovalSummary", `${summary.approvedOk} / ${summary.needsFix}`);
    setText("kpiBlockerBadge", `Vướng mắc cần hỗ trợ: ${summary.blockers} việc`);

    // 14-Column Member Measurement Table
    const f = getFilterState();
    const memberNames = new Set();
    tasks.forEach(t => t.assignee && memberNames.add(canonicalName(t.assignee)));
    if (f.user !== "all") memberNames.add(canonicalName(f.user));
    (window.allUsersData || []).forEach(u => {
        if ((f.dept !== "all" && (u.dept || u.department) === f.dept) || u.dept === "Creative") {
            if (f.user === "all" || canonicalName(u.name) === canonicalName(f.user)) {
                memberNames.add(canonicalName(u.name));
            }
        }
    });

    const memberRows = Array.from(memberNames)
        .filter(Boolean)
        .map(name => {
            const info = resolveMemberInfo(name);
            const mTasks = tasks.filter(t => canonicalName(t.assignee) === name);
            return {
                ...info,
                ...computeTaskMetrics(mTasks, todayYMD, plus7YMD)
            };
        })
        .sort((a, b) => b.total - a.total || b.completed - a.completed || a.name.localeCompare(b.name, "vi"));

    const tbody = document.getElementById("memberMeasurementBody");
    if (tbody) {
        if (memberRows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="14" class="py-12 text-center text-slate-400 text-xs font-bold uppercase tracking-widest">Chưa có dữ liệu thành viên trong kỳ</td></tr>`;
        } else {
            tbody.innerHTML = memberRows.map(m => {
                const rating = getMemberRatingBadge(m);
                const diffStr = `${m.hoursDiff > 0 ? "+" : ""}${formatNum(m.hoursDiff)}h`;
                const barColor = m.completionRate >= 80 ? "bg-emerald-500" : m.completionRate >= 45 ? "bg-amber-500" : "bg-rose-500";
                return `<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 cursor-pointer transition-colors"
                            onclick="window.openMemberScorecard('${escapeHtml(m.name)}')">
                    <th scope="row" class="py-3.5 px-5 text-left whitespace-nowrap border-r border-slate-100 dark:border-slate-800">
                        <div class="flex items-center gap-3">
                            <div class="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-primary flex items-center justify-center text-[11px] font-black shrink-0">${escapeHtml(m.initials)}</div>
                            <div>
                                <div class="text-sm font-black text-slate-800 dark:text-slate-100">${escapeHtml(m.name)}</div>
                                <div class="text-[10px] font-bold text-slate-400 uppercase">${escapeHtml(m.dept)}</div>
                            </div>
                        </div>
                    </th>
                    <td class="py-3.5 px-3 text-center font-black text-slate-800 dark:text-slate-100">${m.total}</td>
                    <td class="py-3.5 px-3 text-center font-bold text-emerald-600 dark:text-emerald-400">${m.completed}</td>
                    <td class="py-3.5 px-3 text-center font-bold text-amber-600 dark:text-amber-400">${m.inProgress}</td>
                    <td class="py-3.5 px-3 text-center font-bold text-slate-500">${m.notStarted}</td>
                    <td class="py-3.5 px-3 text-center font-black ${m.overdue > 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-400"}">${m.overdue}</td>
                    <td class="py-3.5 px-3 text-center text-xs font-bold whitespace-nowrap">
                        <span class="text-emerald-600 dark:text-emerald-400">${m.onTime}</span>
                        <span class="text-slate-300 mx-0.5">/</span>
                        <span class="${m.late > 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-400"}">${m.late}</span>
                    </td>
                    <td class="py-3.5 px-4 min-w-[120px]">
                        <div class="flex items-center gap-2">
                            <div class="flex-1 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                <div class="h-full ${barColor} rounded-full" style="width: ${m.completionRate}%"></div>
                            </div>
                            <span class="text-[11px] font-black text-slate-600 dark:text-slate-300 w-9 text-right">${m.completionRate}%</span>
                        </div>
                    </td>
                    <td class="py-3.5 px-3 text-center text-xs whitespace-nowrap">
                        <span class="font-bold text-slate-700 dark:text-slate-200">${formatNum(m.plannedHours)}h / ${formatNum(m.actualHours)}h</span>
                        <span class="block text-[10px] font-bold ${m.hoursDiff > 0 ? "text-amber-600" : "text-slate-400"}">(${diffStr})</span>
                    </td>
                    <td class="py-3.5 px-3 text-center text-xs font-bold whitespace-nowrap text-slate-700 dark:text-slate-300">
                        ${formatNum(m.plannedQty)} / ${formatNum(m.actualQty)}
                    </td>
                    <td class="py-3.5 px-3 text-center text-xs font-black whitespace-nowrap">
                        <span class="text-indigo-600 dark:text-indigo-400">${m.earnedPoints}</span>
                        <span class="text-slate-300 mx-0.5">/</span>
                        <span class="text-slate-500 dark:text-slate-400">${m.plannedPoints}đ</span>
                    </td>
                    <td class="py-3.5 px-3 text-center text-xs font-bold text-amber-600 dark:text-amber-400">${m.unplannedRate}%</td>
                    <td class="py-3.5 px-3 text-center text-xs font-bold whitespace-nowrap">
                        <span class="text-emerald-600 dark:text-emerald-400">${m.approvedOk}</span>
                        <span class="text-slate-300 mx-0.5">/</span>
                        <span class="${m.needsFix > 0 ? "text-rose-600 dark:text-rose-400" : "text-slate-400"}">${m.needsFix}</span>
                    </td>
                    <td class="py-3.5 px-4 text-right whitespace-nowrap">
                        <span class="px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ${rating.cls}">${rating.label}</span>
                    </td>
                </tr>`;
            }).join("");
        }
    }

    renderAnalyticsVisuals(tasks, memberRows);
}

// ===== CHARTS & CATEGORY BREAKDOWN =====

function renderAnalyticsVisuals(tasks, memberRows) {
    renderCategoryStats(tasks);
    if (typeof window.Chart !== "function") return;

    const isDark = document.documentElement.classList.contains("dark");
    const tickColor = isDark ? "#94a3b8" : "#64748b";

    // 1. Member Stacked Workload Chart
    const workloadCanvas = document.getElementById("chartMemberWorkload");
    if (workloadCanvas) {
        if (state.charts.workload) state.charts.workload.destroy();
        const activeMembers = memberRows.filter(m => m.total > 0).slice(0, 10);
        state.charts.workload = new window.Chart(workloadCanvas.getContext("2d"), {
            type: "bar",
            data: {
                labels: activeMembers.map(m => m.name),
                datasets: [
                    { label: "Hoàn thành", data: activeMembers.map(m => m.completed), backgroundColor: "#10b981", borderRadius: 4 },
                    { label: "Đang làm", data: activeMembers.map(m => m.inProgress), backgroundColor: "#f59e0b", borderRadius: 4 },
                    { label: "Chưa bắt đầu", data: activeMembers.map(m => m.notStarted), backgroundColor: "#94a3b8", borderRadius: 4 },
                    { label: "Dời / Tạm dừng", data: activeMembers.map(m => m.deferred + m.paused), backgroundColor: "#fb7185", borderRadius: 4 }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom", labels: { color: tickColor, boxWidth: 12, font: { size: 11, weight: "bold" } } } },
                scales: {
                    x: { stacked: true, ticks: { color: tickColor }, grid: { display: false } },
                    y: { stacked: true, beginAtZero: true, ticks: { color: tickColor, stepSize: 5 }, grid: { color: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)" } }
                }
            }
        });
    }

    // 2. Daily Progress Chart (Month days)
    const dailyCanvas = document.getElementById("chartDailyProgress");
    if (dailyCanvas) {
        if (state.charts.daily) state.charts.daily.destroy();
        const year = state.anchorDate.getFullYear();
        const month = state.anchorDate.getMonth();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const labels = [];
        const totalByDay = [];
        const doneByDay = [];

        for (let d = 1; d <= daysInMonth; d++) {
            const ymd = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
            const dayTasks = tasks.filter(t => taskOccursOnDate(t, ymd));
            labels.push(String(d));
            totalByDay.push(dayTasks.length);
            doneByDay.push(dayTasks.filter(t => t.status === "Hoàn thành").length);
        }

        state.charts.daily = new window.Chart(dailyCanvas.getContext("2d"), {
            type: "bar",
            data: {
                labels,
                datasets: [
                    { label: "Tổng việc trong ngày", data: totalByDay, backgroundColor: "rgba(184, 0, 53, 0.25)", borderColor: "#b80035", borderWidth: 1, borderRadius: 4 },
                    { label: "Hoàn thành", data: doneByDay, type: "line", borderColor: "#10b981", backgroundColor: "#10b981", tension: 0.35, borderWidth: 2, pointRadius: 2.5 }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { position: "bottom", labels: { color: tickColor, boxWidth: 12, font: { size: 11, weight: "bold" } } } },
                scales: {
                    x: { ticks: { color: tickColor, maxRotation: 0 }, grid: { display: false } },
                    y: { beginAtZero: true, ticks: { color: tickColor, precision: 0 }, grid: { color: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)" } }
                }
            }
        });
    }
}

export function renderCategoryStats(tasksOverride) {
    const container = document.getElementById("categoryStatsList");
    if (!container) return;

    const tasks = tasksOverride || getMeasurementTasksScope().tasks;
    const total = tasks.length;
    if (total === 0) {
        container.innerHTML = `<div class="text-slate-400 text-center py-8 text-xs font-bold uppercase tracking-widest">Chưa có công việc trong kỳ</div>`;
        return;
    }

    const counts = {};
    tasks.forEach(t => {
        const c = t.category || "Khác";
        counts[c] = (counts[c] || 0) + 1;
    });

    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    container.innerHTML = sorted.map(([name, count]) => {
        const pct = Math.round((count / total) * 100);
        const barCls = (CATEGORY_COLORS[name] || CATEGORY_COLORS["Khác"]).bar;
        return `<div class="space-y-1.5">
            <div class="flex items-center justify-between text-xs">
                <span class="font-bold text-slate-200">${escapeHtml(name)}</span>
                <span class="font-black text-white">${count} việc <span class="text-white/50">(${pct}%)</span></span>
            </div>
            <div class="h-2 w-full bg-white/10 rounded-full overflow-hidden">
                <div class="h-full ${barCls} rounded-full transition-all duration-700" style="width: ${pct}%"></div>
            </div>
        </div>`;
    }).join("");
}

function renderDeptPerformance() {
    const deptBody = document.getElementById("deptPerformanceBody");
    if (!deptBody || !window.allOrdersData) return;

    const depts = [...new Set(window.allOrdersData.map(o => o.department).filter(Boolean))].sort();
    deptBody.innerHTML = depts.map(d => {
        const dOrders = window.allOrdersData.filter(o => o.department === d);
        const dCompleted = dOrders.filter(o => o.status === "Hoàn thành").length;
        const dRate = dOrders.length > 0 ? Math.round((dCompleted / dOrders.length) * 100) : 0;
        const dOnTimeOrders = dOrders.filter(o => {
            if (o.status !== "Hoàn thành") return false;
            return isCompletedOnTimeLocal(o.deadline, o.completedAt || o.updatedAt);
        });
        const dOnTimeRate = dCompleted > 0 ? Math.round((dOnTimeOrders.length / dCompleted) * 100) : 0;

        return `<tr class="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-all">
            <td class="py-4 px-6 font-bold text-sm text-slate-700 dark:text-slate-200">${escapeHtml(d)}</td>
            <td class="py-4 px-4 text-center font-bold text-slate-600 dark:text-slate-300">${dOrders.length}</td>
            <td class="py-4 px-4 text-center font-bold text-emerald-600">${dCompleted}</td>
            <td class="py-4 px-4">
                <div class="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div class="h-full bg-emerald-500" style="width: ${dOnTimeRate}%"></div>
                </div>
            </td>
            <td class="py-4 px-6 text-right font-black text-rose-500 text-sm">${dRate}%</td>
        </tr>`;
    }).join("");
}

// ===== MAIN PAGE RENDER =====

let _secondaryReportsRaf = null;

function getUnscheduledCreativeOrders() {
    const f = getFilterState();
    if (f.source === "tasks") return [];
    const closedStatuses = new Set(["Hoàn thành", "Hủy", "Từ chối"]);
    const scheduledCodes = new Set(
        state.tasks
            .map(t => String(t.linkedOrderCode || "").replace(/^#/, "").trim().toUpperCase())
            .filter(Boolean)
    );
    const normFn = window._normalizeDateToYMD || normalizeDateYMD;
    const meCanon = canonicalName(getCurrentUser().name);
    const canManage = canManageAll();

    return (window.allOrdersData || [])
        .filter(o => {
            if (!o || closedStatuses.has(o.status)) return false;
            const codeClean = String(o.code || "").replace(/^#/, "").trim().toUpperCase();
            if (!codeClean || scheduledCodes.has(codeClean)) return false;

            const assignees = getOrderAssignees(o);
            const hasCreativeAssignee = assignees.some(a => isCreativeDepartment(resolveMemberInfo(a).dept));
            if (!hasCreativeAssignee && !isCreativeDepartment(o.department) && assignees.length === 0) {
                return false;
            }
            if (f.user !== "all" && !assignees.includes(canonicalName(f.user))) return false;
            if (!canManage && meCanon && assignees.length > 0 && !assignees.includes(meCanon)) return false;
            if (f.search) {
                const hay = `${o.code || ""} ${o.title || ""} ${o.content || ""}`.toLowerCase();
                if (!hay.includes(f.search)) return false;
            }
            return true;
        })
        .sort((a, b) => {
            const da = normFn(a.deadline) || normFn(a.deployDate) || "9999-99-99";
            const db = normFn(b.deadline) || normFn(b.deployDate) || "9999-99-99";
            return da.localeCompare(db);
        });
}

export function toggleUnscheduledInbox() {
    state.inboxExpanded = !state.inboxExpanded;
    renderUnscheduledOrdersInbox();
}

export function renderUnscheduledOrdersInbox() {
    const el = document.getElementById("unscheduledOrdersInbox");
    if (!el) return;
    if (!canCreateOwn()) {
        el.classList.add("hidden");
        el.innerHTML = "";
        return;
    }

    const list = getUnscheduledCreativeOrders();
    if (list.length === 0) {
        el.classList.add("hidden");
        el.innerHTML = "";
        return;
    }

    el.classList.remove("hidden");
    const todayYMD = toYMD(new Date());
    const normFn = window._normalizeDateToYMD || normalizeDateYMD;
    const previewPills = list.slice(0, 3).map(o =>
        `<span class="hidden sm:inline-block px-1.5 py-0.5 rounded bg-white/90 dark:bg-slate-800 border border-amber-200 dark:border-amber-700 text-[9.5px] font-black text-primary">#${escapeHtml(o.code || "")}</span>`
    ).join("");

    let trayHtml = "";
    if (state.inboxExpanded) {
        const defaultAssignee = canonicalName(getCurrentUser().name);
        trayHtml = `<div class="no-scrollbar flex items-stretch gap-2.5 overflow-x-auto px-3.5 pb-3 pt-1">
            ${list.slice(0, 30).map(o => {
                const assignees = getOrderAssignees(o).filter(a => isCreativeDepartment(resolveMemberInfo(a).dept));
                const primaryAssignee = assignees[0] || getOrderAssignees(o)[0] || defaultAssignee;
                const dlYmd = normFn(o.deadline) || normFn(o.deployDate) || "";
                const dlLate = Boolean(dlYmd && dlYmd < todayYMD);
                const targetDate = dlYmd && dlYmd >= todayYMD ? dlYmd : todayYMD;
                return `<div class="schedule-draggable-card shrink-0 w-[232px] p-2.5 rounded-xl bg-white dark:bg-slate-800 border border-amber-200/90 dark:border-slate-700 shadow-sm hover:border-primary/50 transition-all flex flex-col justify-between cursor-pointer"
                        data-drag-order-id="${escapeHtml(o.id)}"
                        data-drag-assignee="${escapeHtml(primaryAssignee)}"
                        onclick="window.jumpToOrderFromSchedule('${escapeHtml(o.id)}', event, '', '${escapeJsStr(primaryAssignee)}')">
                        <div>
                            <div class="flex items-center justify-between gap-1 mb-1">
                                <span class="text-[10px] font-black text-primary">#${escapeHtml(o.code || "")}</span>
                                <div class="flex items-center gap-1">
                                    ${dlYmd ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${dlLate ? "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300" : "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}">Hạn ${escapeHtml(formatDisplayDate(dlYmd).slice(0, 5))}</span>` : ""}
                                    <span class="schedule-drag-handle shrink-0" data-drag-handle="1" title="Kéo thả vào ngày trên lịch" onclick="event.stopPropagation()">
                                        <span class="material-symbols-outlined text-[14px]" aria-hidden="true">drag_indicator</span>
                                    </span>
                                </div>
                            </div>
                            <p class="schedule-card-title-compact text-[11px] font-bold text-slate-800 dark:text-slate-100 leading-snug">${escapeHtml(o.title || "")}</p>
                        </div>
                        <div class="flex items-center justify-between gap-1.5 mt-2 pt-1.5 border-t border-slate-100 dark:border-slate-700/70">
                            <span class="text-[9.5px] font-bold text-slate-500 dark:text-slate-400 truncate">${escapeHtml(primaryAssignee || "Chưa gán")}</span>
                            <button type="button" onclick="window.openScheduleFromOrder('${escapeHtml(o.id)}', '${targetDate}', '${escapeJsStr(primaryAssignee)}', event)"
                                class="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/60 text-primary hover:bg-primary hover:text-white text-[9.5px] font-black transition-colors shrink-0">
                                + Lên lịch
                            </button>
                        </div>
                    </div>`;
            }).join("")}
        </div>`;
    }

    el.innerHTML = `<div class="px-3.5 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
                <span class="material-symbols-outlined text-[18px] text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">assignment_late</span>
                <span class="text-xs font-extrabold text-amber-900 dark:text-amber-200">
                    Có <span class="text-primary">${list.length} đơn hàng</span> Creative đang mở chưa lên lịch làm việc
                </span>
                <div class="flex items-center gap-1">${previewPills}</div>
            </div>
            <button type="button" onclick="window.toggleUnscheduledInbox()" aria-expanded="${state.inboxExpanded ? "true" : "false"}"
                class="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-amber-300/80 dark:border-amber-700 text-[10.5px] font-black text-amber-800 dark:text-amber-200 hover:border-primary hover:text-primary transition-colors inline-flex items-center gap-1 shrink-0">
                ${state.inboxExpanded ? "Thu gọn khay" : "Mở khay kéo thả vào lịch"}
                <span class="material-symbols-outlined text-[15px]" aria-hidden="true">${state.inboxExpanded ? "expand_less" : "expand_more"}</span>
            </button>
        </div>
        ${trayHtml}`;
}

export function renderReports() {
    refreshScheduleFilters();
    updateMobileFilterBadge();
    renderUnscheduledOrdersInbox();
    switchScheduleView(state.currentView);
    // Các khối thống kê KPI phía dưới màn hình: dời sang frame kế tiếp để lịch chính hiện ngay khi click
    if (_secondaryReportsRaf) cancelAnimationFrame(_secondaryReportsRaf);
    _secondaryReportsRaf = requestAnimationFrame(() => {
        _secondaryReportsRaf = null;
        renderSummaryAndMemberMeasurement();
        renderDeptPerformance();
    });
}

// ===== NATIVE DIALOGS & CRUD OPERATIONS =====

function initNativeDialogs() {
    if (state.dialogsInitialized) return;
    state.dialogsInitialized = true;

    const lightDismissIds = ["scheduleTaskDialog", "memberScorecardDialog"];
    const supportsClosedBy = "closedBy" in HTMLDialogElement.prototype;

    const isOutside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    lightDismissIds.forEach(id => {
        const dialog = document.getElementById(id);
        if (!dialog) return;

        dialog.addEventListener("close", () => {
            dialog.returnValue = "";
        });

        if (!supportsClosedBy) {
            let pressedOutside = false;
            dialog.addEventListener("pointerdown", (e) => {
                pressedOutside = e.target === dialog && isOutside(e, dialog);
            });
            dialog.addEventListener("pointerup", (e) => {
                if (pressedOutside && e.target === dialog && isOutside(e, dialog)) {
                    dialog.close();
                }
                pressedOutside = false;
            });
        }
    });

    const completeDialog = document.getElementById("completeTaskDialog");
    if (completeDialog) {
        completeDialog.addEventListener("close", () => {
            completeDialog.returnValue = "";
        });
    }

    const bulkDialog = document.getElementById("bulkScheduleDialog");
    if (bulkDialog) {
        bulkDialog.addEventListener("close", () => {
            bulkDialog.returnValue = "";
        });
        bulkDialog.addEventListener("cancel", (e) => {
            if (hasUnsavedBulkRows() && !window.confirm("Bạn đang có dữ liệu chưa lưu trong bảng. Đóng hộp thoại?")) {
                e.preventDefault();
            }
        });
    }
}

function updateHoursDiffHint() {
    const p = parseHours(document.getElementById("taskPlannedHours")?.value);
    const a = parseHours(document.getElementById("taskActualHours")?.value);
    const hintEl = document.getElementById("taskHoursDiffHint");
    if (!hintEl) return;
    const diff = round2(a - p);
    const sign = diff > 0 ? "+" : "";
    hintEl.textContent = `Chênh lệch: ${sign}${formatNum(diff)} giờ`;
}

const modalDailyState = {
    enabled: false,
    entries: {} // ymd -> { timeSlot, hours, hoursAuto }
};

const DEFAULT_TIMESLOT_PLACEHOLDER = "Linh hoạt / gõ VD: 08:30–10:00";

function computeSlotSync(rawSlot, currentHours, currentAuto) {
    const info = parseTimeSlotInfo(rawSlot);
    const isEmpty = String(currentHours ?? "").trim() === "";
    let nextHours = currentHours;
    let nextAuto = currentAuto;
    if (info.hours !== null && (isEmpty || currentAuto)) {
        nextHours = info.hours;
        nextAuto = true;
    } else if (info.hours === null && currentAuto) {
        nextHours = "";
        nextAuto = true;
    }
    return { normalized: info.normalized, nextHours, nextAuto };
}

function syncSingleComplexityAuto() {
    const compEl = document.getElementById("taskComplexity");
    if (!compEl || compEl.dataset.auto !== "1") return;
    const hrs = parseHours(document.getElementById("taskPlannedHours")?.value);
    const cat = document.getElementById("taskCategory")?.value || "";
    compEl.value = inferComplexityFromHours(hrs, cat);
}

/** Working dates of the multi-day range currently typed in the task form ([] when < 2 days). */
function getModalSpanDates() {
    const startVal = document.getElementById("taskDate")?.value || "";
    const endVal = normalizeEndDate(startVal, document.getElementById("taskEndDate")?.value || "");
    if (!startVal || !endVal) return [];
    const dates = getTaskSpanDates({
        date: startVal,
        endDate: endVal,
        skipSunday: Boolean(document.getElementById("taskSkipSunday")?.checked)
    });
    return dates.length >= 2 ? dates : [];
}

function renderTaskDailyScheduleRows(spanDates, editable) {
    const listEl = document.getElementById("taskDailyScheduleList");
    if (!listEl) return;
    listEl.innerHTML = spanDates.map((ymd, idx) => {
        const entry = modalDailyState.entries[ymd] || { timeSlot: "", hours: "" };
        return `<div data-daily-ymd="${ymd}" class="flex flex-wrap items-center gap-2">
            <div class="flex items-center gap-1.5 min-w-[130px]">
                <span class="schedule-multiday-pill shrink-0">Ngày ${idx + 1}/${spanDates.length}</span>
                <span class="text-[11px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">${escapeHtml(getWeekdayLabel(ymd))} · ${escapeHtml(formatDisplayDate(ymd).slice(0, 5))}</span>
            </div>
            <input type="text" data-daily-field="timeSlot" list="scheduleTimeSlotsDatalist" value="${escapeHtml(entry.timeSlot)}" placeholder="VD: 08:00–12:00" ${editable ? "" : "disabled"}
                aria-label="Khung giờ ${escapeHtml(getWeekdayLabel(ymd))} ${escapeHtml(formatDisplayDate(ymd).slice(0, 5))}"
                class="flex-1 min-w-[120px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold"/>
            <div class="flex items-center gap-1 shrink-0">
                <input type="number" step="any" min="0" data-daily-field="hours" value="${escapeHtml(entry.hours)}" placeholder="Giờ" ${editable ? "" : "disabled"}
                    aria-label="Số giờ ${escapeHtml(getWeekdayLabel(ymd))} ${escapeHtml(formatDisplayDate(ymd).slice(0, 5))}"
                    class="w-16 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-right"/>
                <span class="text-[10.5px] font-bold text-slate-400">h</span>
            </div>
        </div>`;
    }).join("");
}

function syncDailyScheduleTotals(spanDates) {
    if (!spanDates || spanDates.length < 2) return;
    const total = round2(spanDates.reduce((sum, ymd) => sum + parseHours(modalDailyState.entries[ymd]?.hours), 0));
    const totalEl = document.getElementById("taskDailyScheduleTotal");
    if (totalEl) totalEl.textContent = `Tổng: ${formatNum(total)}h (${spanDates.length} ngày)`;
    const hoursEl = document.getElementById("taskPlannedHours");
    if (hoursEl) {
        hoursEl.value = total > 0 ? total : "";
        hoursEl.dataset.auto = "0";
    }
    syncSingleComplexityAuto();
    updateHoursDiffHint();
    const textEl = document.getElementById("taskMultiDaySummaryText");
    if (textEl) {
        textEl.textContent = `Kéo dài ${spanDates.length} ngày (${formatDisplayDate(spanDates[0]).slice(0, 5)} → ${formatDisplayDate(spanDates[spanDates.length - 1]).slice(0, 5)}) · Lịch riêng từng ngày · Tổng ${formatNum(total)}h`;
    }
}

function updateTaskMultiDayHint() {
    const startEl = document.getElementById("taskDate");
    const endEl = document.getElementById("taskEndDate");
    const skipEl = document.getElementById("taskSkipSunday");
    const bar = document.getElementById("taskMultiDayInfoBar");
    const textEl = document.getElementById("taskMultiDaySummaryText");
    const skipWrap = document.getElementById("taskSkipSundayWrap");
    const clearBtn = document.getElementById("btnClearTaskEndDate");
    const panel = document.getElementById("taskDailySchedulePanel");
    const toggleBtn = document.getElementById("btnToggleDailySchedule");
    const toggleLabel = document.getElementById("btnToggleDailyScheduleLabel");
    const slotEl = document.getElementById("taskTimeSlot");
    const hoursEl = document.getElementById("taskPlannedHours");
    if (!startEl || !endEl || !bar) return;

    const editable = !endEl.disabled;
    const resetToSingle = () => {
        modalDailyState.enabled = false;
        panel?.classList.add("hidden");
        if (hoursEl) hoursEl.readOnly = false;
        if (slotEl) {
            slotEl.disabled = !editable;
            slotEl.placeholder = DEFAULT_TIMESLOT_PLACEHOLDER;
        }
    };

    const startVal = startEl.value;
    endEl.min = startVal || "";
    if (endEl.value && startVal && endEl.value <= startVal) endEl.value = "";
    const endVal = endEl.value;

    if (!startVal || !endVal) {
        bar.classList.add("hidden");
        if (skipEl) skipEl.checked = false;
        resetToSingle();
        return;
    }

    const hasSunday = rangeContainsSunday(startVal, endVal);
    if (skipWrap) skipWrap.classList.toggle("hidden", !hasSunday);
    if (!hasSunday && skipEl) skipEl.checked = false;
    if (clearBtn) clearBtn.disabled = endEl.disabled;

    const dates = getTaskSpanDates({ date: startVal, endDate: endVal, skipSunday: Boolean(skipEl?.checked) });
    bar.classList.remove("hidden");

    if (dates.length < 2) {
        toggleBtn?.classList.add("hidden");
        resetToSingle();
        if (textEl) textEl.textContent = `Kéo dài 1 ngày làm việc (${formatDisplayDate(startVal).slice(0, 5)})`;
        return;
    }

    if (toggleBtn) {
        toggleBtn.classList.remove("hidden");
        toggleBtn.disabled = !editable;
        toggleBtn.classList.toggle("is-active", modalDailyState.enabled);
        toggleBtn.setAttribute("aria-expanded", modalDailyState.enabled ? "true" : "false");
    }
    if (toggleLabel) toggleLabel.textContent = modalDailyState.enabled ? "Đang tùy chỉnh từng ngày" : "Tùy chỉnh giờ từng ngày";

    if (modalDailyState.enabled) {
        dates.forEach(ymd => {
            if (!modalDailyState.entries[ymd]) modalDailyState.entries[ymd] = { timeSlot: "", hours: "", hoursAuto: true };
        });
        panel?.classList.remove("hidden");
        if (hoursEl) hoursEl.readOnly = true;
        if (slotEl) {
            slotEl.disabled = true;
            slotEl.placeholder = "Đang dùng khung giờ riêng từng ngày";
        }
        renderTaskDailyScheduleRows(dates, editable);
        syncDailyScheduleTotals(dates);
        return;
    }

    panel?.classList.add("hidden");
    if (hoursEl) hoursEl.readOnly = false;
    if (slotEl) {
        slotEl.disabled = !editable;
        slotEl.placeholder = DEFAULT_TIMESLOT_PLACEHOLDER;
    }
    const hrs = parseHours(hoursEl?.value);
    const perDay = hrs > 0 ? ` · ~${formatNum(round2(hrs / dates.length))}h/ngày` : "";
    if (textEl) {
        textEl.textContent = `Kéo dài ${dates.length} ngày (${formatDisplayDate(startVal).slice(0, 5)} → ${formatDisplayDate(endVal).slice(0, 5)})${perDay}`;
    }
}

export function openScheduleTaskModal(taskId = null, prefill = {}) {
    initNativeDialogs();
    refreshScheduleFilters();

    const dialog = document.getElementById("scheduleTaskDialog");
    const form = document.getElementById("scheduleTaskForm");
    if (!dialog || !form) return;

    const me = getCurrentUser();
    const canManage = canManageAll();
    const task = taskId ? state.tasks.find(t => t.id === taskId) : null;
    const isCreate = !task;
    if (isCreate && !canCreateOwn()) {
        showToast("Chỉ dành cho Creative", "Chỉ thành viên thuộc phòng Creative mới được thêm lịch làm việc.", "lock", "warning");
        return;
    }
    const editable = isCreate ? canCreateOwn() : canEditTask(task);

    document.getElementById("scheduleTaskDialogTitle").textContent = isCreate
        ? "Thêm công việc mới vào Lịch"
        : (editable ? "Chi tiết & Cập nhật công việc" : "Xem thông tin công việc");

    document.getElementById("taskEditId").value = task ? task.id : "";

    const defaultDate = task?.date || prefill.date || toYMD(new Date());
    const dateInput = document.getElementById("taskDate");
    dateInput.value = defaultDate;
    const endDateInput = document.getElementById("taskEndDate");
    if (endDateInput) endDateInput.value = task?.endDate || prefill.endDate || "";
    const skipSundayInput = document.getElementById("taskSkipSunday");
    if (skipSundayInput) skipSundayInput.checked = Boolean(task?.skipSunday || prefill.skipSunday);
    const weekdayEl = document.getElementById("taskWeekdayBadge");
    if (weekdayEl) weekdayEl.textContent = getWeekdayLabel(defaultDate);

    const assigneeEl = document.getElementById("taskAssignee");
    const targetAssignee = task?.assignee || prefill.assignee || canonicalName(me.name);
    if (targetAssignee && !Array.from(assigneeEl.options).some(o => o.value === targetAssignee)) {
        const opt = document.createElement("option");
        opt.value = targetAssignee;
        opt.textContent = targetAssignee;
        assigneeEl.appendChild(opt);
    }
    assigneeEl.value = targetAssignee;
    assigneeEl.disabled = !editable || !canManage;

    // Multi-assign checkboxes only for Managers/Admins creating a new task
    const multiWrap = document.getElementById("taskMultiAssignWrapper");
    const multiList = document.getElementById("taskMultiAssignList");
    if (multiWrap && multiList) {
        if (isCreate && canManage) {
            multiWrap.classList.remove("hidden");
            const others = Array.from(assigneeEl.options)
                .map(o => o.value)
                .filter(name => name && name !== targetAssignee);
            multiList.innerHTML = others.map(name => `
                <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold cursor-pointer">
                    <input type="checkbox" name="taskExtraAssignees" value="${escapeHtml(name)}" class="rounded text-primary">
                    <span>${escapeHtml(name)}</span>
                </label>`).join("");
        } else {
            multiWrap.classList.add("hidden");
            multiList.innerHTML = "";
        }
    }

    document.getElementById("taskApprover").value = task?.approver || "";
    document.getElementById("taskTitle").value = task?.title || prefill.title || "";
    const catEl = document.getElementById("taskCategory");
    const targetCat = task?.category || prefill.category || "Hình ảnh AI";
    if (catEl) {
        if (!Array.from(catEl.options).some(o => o.value === targetCat)) {
            const opt = document.createElement("option");
            opt.value = targetCat;
            opt.textContent = targetCat;
            catEl.appendChild(opt);
        }
        catEl.value = targetCat;
    }
    document.getElementById("taskSource").value = task?.source || "Trong KH tháng";
    const initTimeSlot = task
        ? (task.timeSlot === "Linh hoạt" ? "" : (task.timeSlot || ""))
        : (prefill.timeSlot && prefill.timeSlot !== "Linh hoạt" ? prefill.timeSlot : "");
    document.getElementById("taskTimeSlot").value = initTimeSlot;
    document.getElementById("taskDeadline").value = task?.deadline || prefill.deadline || "";
    document.getElementById("taskPriority").value = task?.priority || "Trung bình";
    const plannedHoursEl = document.getElementById("taskPlannedHours");
    const initPlannedHours = task?.plannedHours || prefill.plannedHours || "";
    if (plannedHoursEl) {
        plannedHoursEl.value = initPlannedHours;
        plannedHoursEl.dataset.auto = initPlannedHours ? "0" : "1";
    }
    const complexityEl = document.getElementById("taskComplexity");
    if (complexityEl) {
        const initComplexity = task?.complexity || prefill.complexity || resolveTaskComplexity("", initPlannedHours, targetCat);
        complexityEl.value = initComplexity;
        complexityEl.dataset.auto = task?.complexity ? "0" : "1";
    }
    document.getElementById("taskPlannedQty").value = task?.plannedQtyRaw || "";
    document.getElementById("taskUnit").value = task?.unit || "Việc";
    document.getElementById("taskLinkedOrder").value = task?.linkedOrderCode || prefill.linkedOrderCode || "";
    document.getElementById("taskDescription").value = task?.description || prefill.description || "";

    document.getElementById("taskStatus").value = task?.status || "Chưa bắt đầu";
    const pct = task?.progress ?? 0;
    document.getElementById("taskProgress").value = pct;
    document.getElementById("taskProgressRange").value = pct;
    document.getElementById("taskActualHours").value = task?.actualHours || "";
    document.getElementById("taskActualQty").value = task?.actualQtyRaw || "";
    document.getElementById("taskCompletedDate").value = task?.completedDate || "";
    document.getElementById("taskResultLink").value = task?.resultLink || "";
    document.getElementById("taskBlocker").value = task?.blocker || "";
    document.getElementById("taskNextStep").value = task?.nextStep || "";

    const approvalEl = document.getElementById("taskApprovalStatus");
    const approvalHint = document.getElementById("taskApprovalHint");
    approvalEl.value = task?.approvalStatus || "Chưa duyệt";
    approvalEl.disabled = !editable || !canManage;
    if (approvalHint) approvalHint.classList.toggle("hidden", canManage);

    updateHoursDiffHint();

    // Disable form inputs if user is viewing a teammate's task without manage_all permission
    const controls = form.querySelectorAll("input, select, textarea");
    controls.forEach(ctrl => {
        if (ctrl.id === "taskAssignee" || ctrl.id === "taskApprovalStatus") return;
        ctrl.disabled = !editable;
    });
    modalDailyState.enabled = false;
    modalDailyState.entries = {};
    if (task && hasCustomDailySchedule(task)) {
        modalDailyState.enabled = true;
        getTaskSpanDates(task).forEach(ymd => {
            const entry = task.dailySchedule[ymd];
            if (!entry) return;
            modalDailyState.entries[ymd] = {
                timeSlot: entry.timeSlot === "Linh hoạt" ? "" : entry.timeSlot,
                hours: entry.hours > 0 ? entry.hours : "",
                hoursAuto: false
            };
        });
    }
    updateTaskMultiDayHint();

    const delBtn = document.getElementById("btnDeleteScheduleTask");
    const deferBtn = document.getElementById("btnDeferScheduleTask");
    const saveContBtn = document.getElementById("btnSaveAndContinueTask");
    const saveBtn = document.getElementById("btnSaveScheduleTask");
    const deferBox = document.getElementById("taskDeferBox");
    const singleOrderToggle = document.getElementById("btnToggleSingleOrderPicker");
    const singleOrderBox = document.getElementById("singleOrderPickerBox");

    if (deferBox) deferBox.classList.add("hidden");
    if (singleOrderBox) singleOrderBox.classList.add("hidden");
    if (singleOrderToggle) singleOrderToggle.classList.toggle("hidden", !editable);
    if (delBtn) delBtn.classList.toggle("hidden", isCreate || !editable);
    if (deferBtn) deferBtn.classList.toggle("hidden", isCreate || !editable);
    if (saveContBtn) saveContBtn.classList.toggle("hidden", !isCreate || !editable);
    if (saveBtn) saveBtn.classList.toggle("hidden", !editable);

    const quickCompleteBtn = document.getElementById("btnQuickCompleteTask");
    if (quickCompleteBtn) {
        const isDoneTask = task?.status === "Hoàn thành";
        quickCompleteBtn.classList.toggle("hidden", isCreate || !editable);
        quickCompleteBtn.dataset.mode = isDoneTask ? "reopen" : "complete";
        quickCompleteBtn.dataset.reviewed = "0";
        document.getElementById("taskActualSection")?.classList.remove("actual-section-highlight");
        quickCompleteBtn.classList.toggle("bg-emerald-600", !isDoneTask);
        quickCompleteBtn.classList.toggle("hover:bg-emerald-700", !isDoneTask);
        quickCompleteBtn.classList.toggle("bg-slate-600", isDoneTask);
        quickCompleteBtn.classList.toggle("hover:bg-slate-700", isDoneTask);
        const qcIcon = document.getElementById("btnQuickCompleteTaskIcon");
        const qcLabel = document.getElementById("btnQuickCompleteTaskLabel");
        if (qcIcon) qcIcon.textContent = isDoneTask ? "undo" : "task_alt";
        if (qcLabel) qcLabel.textContent = isDoneTask ? "Mở lại (Đang làm)" : "Hoàn thành & Lưu";
    }

    if (!dialog.open) dialog.showModal();
}

function renderSingleOrderPicker() {
    const listEl = document.getElementById("singleOrderPickerList");
    const assignee = document.getElementById("taskAssignee")?.value || canonicalName(getCurrentUser().name);
    if (!listEl) return;
    const orders = getAssignedActiveOrders(assignee, canManageAll());
    if (orders.length === 0) {
        listEl.innerHTML = `<span class="text-[11px] text-slate-400">Không có đơn hàng đang mở cho ${escapeHtml(assignee)}.</span>`;
        return;
    }
    listEl.innerHTML = orders.slice(0, 30).map(o => `
        <button type="button" data-single-order-id="${escapeHtml(o.id)}"
            class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:border-primary hover:text-primary transition-colors text-left">
            <span class="text-primary font-black">#${escapeHtml(o.code || "")}</span> · ${escapeHtml((o.title || "").slice(0, 42))}
        </button>`).join("");
}

export function closeScheduleTaskModal() {
    document.getElementById("scheduleTaskDialog")?.close();
}

export async function saveScheduleTask(event, keepOpen = false) {
    if (event) event.preventDefault();
    const editId = document.getElementById("taskEditId").value;
    const me = getCurrentUser();
    const canManage = canManageAll();

    if (editId) {
        const existing = state.tasks.find(t => t.id === editId);
        if (!existing || !canEditTask(existing)) {
            showToast("Từ chối!", "Bạn không có quyền chỉnh sửa công việc này.", "block", "error");
            return;
        }
    } else if (!canCreateOwn()) {
        showToast("Chỉ dành cho Creative", "Chỉ thành viên thuộc phòng Creative mới được thêm lịch làm việc.", "lock", "warning");
        return;
    }

    const title = document.getElementById("taskTitle").value.trim();
    const date = document.getElementById("taskDate").value;
    if (!title || !date) {
        showToast("Thiếu thông tin", "Vui lòng nhập ngày và tên công việc.", "warning", "warning");
        return;
    }

    const rawAssignee = canManage
        ? document.getElementById("taskAssignee").value
        : canonicalName(me.name);
    const assigneeInfo = resolveMemberInfo(rawAssignee);
    if (!editId && (window.allUsersData || []).length > 0 && !isCreativeDepartment(assigneeInfo.dept) && String(me.role || "").toLowerCase() !== "admin") {
        showToast("Chỉ dành cho Creative", `Nhân sự "${assigneeInfo.name}" không thuộc phòng Creative.`, "warning", "warning");
        return;
    }

    const status = document.getElementById("taskStatus").value;
    let progress = Number(document.getElementById("taskProgress").value || 0);
    if (status === "Hoàn thành" && progress < 100) progress = 100;
    if (status === "Chưa bắt đầu" && progress === 100) progress = 0;

    let completedDate = document.getElementById("taskCompletedDate").value;
    if (status === "Hoàn thành" && !completedDate) {
        completedDate = toYMD(new Date());
    } else if (status !== "Hoàn thành" && !editId) {
        completedDate = "";
    }

    let plannedHours = parseHours(document.getElementById("taskPlannedHours").value);
    const actualHours = parseHours(document.getElementById("taskActualHours").value);
    const plannedQtyRaw = document.getElementById("taskPlannedQty").value.trim();
    const actualQtyRaw = document.getElementById("taskActualQty").value.trim();
    const selectedCategory = document.getElementById("taskCategory").value;
    let complexity = resolveTaskComplexity(
        document.getElementById("taskComplexity")?.value,
        plannedHours,
        selectedCategory
    );
    let complexityPoints = getComplexityPoints(complexity);
    const endDate = normalizeEndDate(date, document.getElementById("taskEndDate")?.value || "");
    const skipSunday = Boolean(endDate && document.getElementById("taskSkipSunday")?.checked);

    // Lịch riêng từng ngày (khung giờ + số giờ khác nhau) cho việc dài ngày
    const saveSpanDates = getTaskSpanDates({ date, endDate, skipSunday });
    let dailySchedule = null;
    let resolvedTimeSlot = parseTimeSlotInfo(document.getElementById("taskTimeSlot").value).normalized
        || document.getElementById("taskTimeSlot").value.trim()
        || "Linh hoạt";
    if (endDate && saveSpanDates.length >= 2 && modalDailyState.enabled) {
        dailySchedule = {};
        saveSpanDates.forEach(ymd => {
            const entry = modalDailyState.entries[ymd] || {};
            const rawSlot = String(entry.timeSlot || "").trim();
            dailySchedule[ymd] = {
                timeSlot: parseTimeSlotInfo(rawSlot).normalized || rawSlot || "Linh hoạt",
                hours: parseHours(entry.hours)
            };
        });
        plannedHours = round2(saveSpanDates.reduce((sum, ymd) => sum + dailySchedule[ymd].hours, 0));
        complexity = resolveTaskComplexity(document.getElementById("taskComplexity")?.value, plannedHours, selectedCategory);
        complexityPoints = getComplexityPoints(complexity);
        const firstSlot = dailySchedule[saveSpanDates[0]].timeSlot;
        const allSame = saveSpanDates.every(ymd => dailySchedule[ymd].timeSlot === firstSlot);
        resolvedTimeSlot = allSame && firstSlot ? firstSlot : "Theo từng ngày";
    }

    const basePayload = {
        date,
        endDate,
        skipSunday,
        dailySchedule,
        weekday: getWeekdayLabel(date),
        assignee: assigneeInfo.name,
        assigneeId: assigneeInfo.empId,
        department: assigneeInfo.dept,
        approver: document.getElementById("taskApprover").value.trim(),
        title,
        category: selectedCategory,
        complexity,
        complexityPoints,
        source: document.getElementById("taskSource").value,
        timeSlot: resolvedTimeSlot,
        deadline: document.getElementById("taskDeadline").value || "",
        priority: document.getElementById("taskPriority").value,
        plannedHours,
        plannedQtyRaw,
        plannedQty: parseQty(plannedQtyRaw),
        unit: document.getElementById("taskUnit").value,
        linkedOrderCode: document.getElementById("taskLinkedOrder").value.trim(),
        description: document.getElementById("taskDescription").value.trim(),
        status,
        progress: Math.max(0, Math.min(100, progress)),
        actualHours,
        hoursDiff: round2(actualHours - plannedHours),
        actualQtyRaw,
        actualQty: parseQty(actualQtyRaw),
        completedDate,
        resultLink: document.getElementById("taskResultLink").value.trim(),
        blocker: document.getElementById("taskBlocker").value.trim(),
        nextStep: document.getElementById("taskNextStep").value.trim(),
        updatedAt: serverTimestamp(),
        updatedBy: me.name || "Hệ thống"
    };

    if (canManage) {
        basePayload.approvalStatus = document.getElementById("taskApprovalStatus").value;
    } else if (!editId) {
        basePayload.approvalStatus = "Chưa duyệt";
    }

    const saveBtn = document.getElementById("btnSaveScheduleTask");
    const saveContBtn = document.getElementById("btnSaveAndContinueTask");
    if (saveBtn) saveBtn.disabled = true;
    if (saveContBtn) saveContBtn.disabled = true;

    try {
        if (editId) {
            await updateDoc(doc(db, "schedule_tasks", editId), basePayload);
            showToast("Đã cập nhật!", `Công việc "${title}" đã được lưu.`, "check_circle", "success");
            if (window.logActivity) {
                window.logActivity("update", "Cập nhật lịch làm việc", `${me.name} cập nhật việc "${title}" (${status})`);
            }
            closeScheduleTaskModal();
        } else {
            const extraChecked = Array.from(document.querySelectorAll('input[name="taskExtraAssignees"]:checked'))
                .map(el => el.value)
                .filter(Boolean);
            const targetNames = [assigneeInfo.name, ...extraChecked.filter(n => n !== assigneeInfo.name)];

            await Promise.all(targetNames.map(name => {
                const info = resolveMemberInfo(name);
                return addDoc(collection(db, "schedule_tasks"), {
                    ...basePayload,
                    assignee: info.name,
                    assigneeId: info.empId,
                    department: info.dept,
                    createdBy: me.name || info.name,
                    createdAt: serverTimestamp()
                });
            }));

            showToast("Đã thêm việc!", `Đã lưu lịch cho ${targetNames.length} thành viên.`, "check_circle", "success");
            if (window.logActivity) {
                window.logActivity("create", "Thêm việc vào lịch", `${me.name} thêm "${title}" cho ${targetNames.join(", ")}`);
            }

            if (keepOpen) {
                ["taskTitle", "taskTimeSlot", "taskPlannedHours", "taskPlannedQty", "taskLinkedOrder", "taskDescription", "taskResultLink", "taskBlocker", "taskNextStep"].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) el.value = "";
                });
                const phEl = document.getElementById("taskPlannedHours");
                if (phEl) phEl.dataset.auto = "1";
                document.getElementById("taskStatus").value = "Chưa bắt đầu";
                document.getElementById("taskProgress").value = 0;
                document.getElementById("taskProgressRange").value = 0;
                const endClearEl = document.getElementById("taskEndDate");
                if (endClearEl) endClearEl.value = "";
                const skipClearEl = document.getElementById("taskSkipSunday");
                if (skipClearEl) skipClearEl.checked = false;
                modalDailyState.enabled = false;
                modalDailyState.entries = {};
                updateTaskMultiDayHint();
                updateHoursDiffHint();
                document.getElementById("taskTitle")?.focus();
            } else {
                closeScheduleTaskModal();
            }
        }
    } catch (err) {
        console.error("[ScheduleManager] Save error:", err);
        showToast("Lỗi lưu dữ liệu", err.message || "Không thể kết nối Firestore", "error", "error");
    } finally {
        if (saveBtn) saveBtn.disabled = false;
        if (saveContBtn) saveContBtn.disabled = false;
    }
}

export async function quickCycleTaskStatus(taskId, event) {
    if (event) event.stopPropagation();
    const task = state.tasks.find(t => t.id === taskId);
    if (!task || !canEditTask(task)) {
        showToast("Chỉ xem", "Bạn chỉ có thể đổi trạng thái công việc của mình.", "lock", "warning");
        return;
    }

    const cycle = ["Chưa bắt đầu", "Đang làm", "Hoàn thành"];
    const nextIdx = (cycle.indexOf(task.status) + 1) % cycle.length;
    const nextStatus = cycle[nextIdx];
    const updates = {
        status: nextStatus,
        progress: nextStatus === "Hoàn thành" ? 100 : nextStatus === "Đang làm" ? Math.max(task.progress || 0, 50) : 0,
        completedDate: nextStatus === "Hoàn thành" ? (task.completedDate || toYMD(new Date())) : "",
        updatedAt: serverTimestamp()
    };

    try {
        await updateDoc(doc(db, "schedule_tasks", taskId), updates);
        showToast("Đã cập nhật", `"${task.title}" → ${nextStatus}`, "task_alt", "success");
    } catch (err) {
        console.error(err);
        showToast("Lỗi cập nhật", err.message, "error", "error");
    }
}

function refreshOpenScorecard() {
    const scorecard = document.getElementById("memberScorecardDialog");
    if (scorecard?.open && state.activeScorecardMember) {
        setTimeout(() => openMemberScorecard(state.activeScorecardMember), 250);
    }
}

function updateCompleteHoursDiffHint(plannedHours) {
    const hintEl = document.getElementById("completeHoursDiffHint");
    if (!hintEl) return;
    const actual = parseHours(document.getElementById("completeActualHours")?.value);
    const diff = round2(actual - (Number(plannedHours) || 0));
    const sign = diff > 0 ? "+" : "";
    hintEl.textContent = `Chênh lệch: ${sign}${formatNum(diff)} giờ`;
    hintEl.classList.toggle("text-amber-600", diff > 0);
    hintEl.classList.toggle("dark:text-amber-400", diff > 0);
    hintEl.classList.toggle("text-emerald-600", diff <= 0 && actual > 0);
    hintEl.classList.toggle("dark:text-emerald-400", diff <= 0 && actual > 0);
    hintEl.classList.toggle("text-slate-400", diff <= 0 && actual <= 0);
}

function updateCompleteDeadlineHint(deadlineYMD) {
    const hintEl = document.getElementById("completeDeadlineHint");
    if (!hintEl) return;
    const done = document.getElementById("completeCompletedDate")?.value;
    hintEl.classList.remove("text-emerald-600", "dark:text-emerald-400", "text-rose-600", "dark:text-rose-400");
    if (!deadlineYMD || !done) {
        hintEl.textContent = "";
        return;
    }
    const onTime = done <= deadlineYMD;
    hintEl.textContent = onTime
        ? `✓ Đúng hạn (Hạn: ${formatDisplayDate(deadlineYMD)})`
        : `⚠ Trễ hạn (Hạn: ${formatDisplayDate(deadlineYMD)})`;
    if (onTime) hintEl.classList.add("text-emerald-600", "dark:text-emerald-400");
    else hintEl.classList.add("text-rose-600", "dark:text-rose-400");
}

function updateCompleteLinkPreview() {
    const linkEl = document.getElementById("completeResultLink");
    const previewEl = document.getElementById("completeResultLinkPreview");
    if (!linkEl || !previewEl) return;
    const safe = safeUrl(linkEl.value);
    previewEl.classList.toggle("hidden", !safe);
    if (safe) previewEl.href = safe;
}

/** Open the Actuals & Approval dialog (entry point for every "Hoàn thành" button). */
export function openCompleteTaskModal(taskId, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault?.();
    }
    const task = state.tasks.find(t => t.id === taskId);
    if (!task || !canEditTask(task)) {
        showToast("Chỉ xem", "Bạn chỉ có thể đổi trạng thái công việc của mình.", "lock", "warning");
        return;
    }
    initNativeDialogs();
    const dialog = document.getElementById("completeTaskDialog");
    if (!dialog) return;

    const canManage = canManageAll();
    const isAlreadyDone = task.status === "Hoàn thành";
    const el = id => document.getElementById(id);

    el("completeTaskId").value = task.id;
    dialog.dataset.plannedHours = String(task.plannedHours || 0);
    dialog.dataset.deadline = task.deadline || "";

    // Summary
    el("completeSummaryTitle").textContent = task.title || "";
    const catEl = el("completeSummaryCategory");
    const catStyle = CATEGORY_COLORS[task.category] || CATEGORY_COLORS["Khác"];
    catEl.className = `px-2 py-0.5 rounded-md border ${catStyle.badge}`;
    catEl.textContent = task.category || "Khác";
    el("completeSummaryAssignee").textContent = task.assignee || "";
    el("completeSummarySchedule").textContent = `${formatTaskDateRange(task)} · ${formatDailyScheduleSummary(task, 4) || task.timeSlot || "Linh hoạt"}`;
    const orderEl = el("completeSummaryOrder");
    const orderCode = String(task.linkedOrderCode || "").replace(/^#/, "").trim();
    orderEl.textContent = orderCode ? `#${orderCode}` : "";
    orderEl.classList.toggle("hidden", !orderCode);
    const plannedParts = [];
    if (task.plannedHours) plannedParts.push(`${formatNum(task.plannedHours)}h dự kiến`);
    if (task.plannedQtyRaw) plannedParts.push(`${task.plannedQtyRaw} ${task.unit || ""}`.trim() + " kế hoạch");
    if (task.deadline) plannedParts.push(`Deadline ${formatDisplayDate(task.deadline)}`);
    el("completeSummaryPlanned").textContent = plannedParts.length ? `Kế hoạch: ${plannedParts.join(" · ")}` : "";

    el("completeTaskDialogTitle").textContent = isAlreadyDone
        ? "Cập nhật thực tế & Nghiệm thu"
        : "Hoàn thành công việc — Thực tế & Nghiệm thu";
    el("completeTaskDialogSubtitle").textContent = isAlreadyDone
        ? "Công việc đã hoàn thành — chỉnh sửa số liệu thực tế hoặc duyệt nghiệm thu"
        : "Cập nhật kết quả thực tế trước khi xác nhận hoàn thành";
    el("btnConfirmCompleteTaskLabel").textContent = isAlreadyDone ? "Lưu thực tế & Nghiệm thu" : "Xác nhận Hoàn thành";
    el("btnReopenFromComplete").classList.toggle("hidden", !isAlreadyDone);

    // Prefill actuals
    el("completeCompletedDate").value = task.completedDate || toYMD(new Date());
    el("completeActualHours").value = task.actualHours > 0 ? task.actualHours : (task.plannedHours > 0 ? task.plannedHours : "");
    el("completeActualQty").value = String(task.actualQtyRaw || "").trim() || String(task.plannedQtyRaw || "").trim();
    el("completeUnitBadge").textContent = task.unit ? `(${task.unit})` : "";
    el("completePlannedQtyHint").textContent = task.plannedQtyRaw ? `Kế hoạch: ${task.plannedQtyRaw} ${task.unit || ""}`.trim() : "";
    const pct = isAlreadyDone ? (task.progress ?? 100) : 100;
    el("completeProgress").value = pct;
    el("completeProgressRange").value = pct;
    const approvalEl = el("completeApprovalStatus");
    approvalEl.value = task.approvalStatus || "Chưa duyệt";
    approvalEl.disabled = !canManage;
    el("completeApprovalHint").classList.toggle("hidden", canManage);
    el("completeResultLink").value = task.resultLink || "";
    el("completeBlocker").value = task.blocker || "";
    el("completeNextStep").value = task.nextStep || "";

    updateCompleteHoursDiffHint(task.plannedHours || 0);
    updateCompleteDeadlineHint(task.deadline || "");
    updateCompleteLinkPreview();

    if (!dialog.open) dialog.showModal();
    const focusId = isAlreadyDone && canManage ? "completeApprovalStatus" : (isAlreadyDone ? "completeResultLink" : "completeActualHours");
    el(focusId)?.focus();
}

export function closeCompleteTaskModal() {
    document.getElementById("completeTaskDialog")?.close();
}

export async function submitCompleteTaskModal(event) {
    if (event) event.preventDefault();
    const taskId = document.getElementById("completeTaskId")?.value;
    const task = state.tasks.find(t => t.id === taskId);
    if (!task || !canEditTask(task)) {
        showToast("Từ chối", "Bạn không có quyền cập nhật công việc này.", "block", "error");
        return;
    }
    if (inFlightTaskToggle.has(taskId)) return;
    inFlightTaskToggle.add(taskId);

    const me = getCurrentUser();
    const wasDone = task.status === "Hoàn thành";
    const actualHours = parseHours(document.getElementById("completeActualHours").value);
    const actualQtyRaw = document.getElementById("completeActualQty").value.trim();
    const progress = Math.max(0, Math.min(100, Number(document.getElementById("completeProgress").value || 100)));

    const updates = {
        status: "Hoàn thành",
        progress: progress || 100,
        completedDate: document.getElementById("completeCompletedDate").value || toYMD(new Date()),
        actualHours,
        hoursDiff: round2(actualHours - (task.plannedHours || 0)),
        actualQtyRaw,
        actualQty: parseQty(actualQtyRaw),
        resultLink: document.getElementById("completeResultLink").value.trim(),
        blocker: document.getElementById("completeBlocker").value.trim(),
        nextStep: document.getElementById("completeNextStep").value.trim(),
        updatedBy: me.name || task.assignee,
        updatedAt: serverTimestamp()
    };
    if (canManageAll()) {
        updates.approvalStatus = document.getElementById("completeApprovalStatus").value;
    }

    const confirmBtn = document.getElementById("btnConfirmCompleteTask");
    if (confirmBtn) confirmBtn.disabled = true;
    try {
        await updateDoc(doc(db, "schedule_tasks", taskId), updates);
        showToast(
            wasDone ? "Đã cập nhật nghiệm thu!" : "Đã hoàn thành & lưu thực tế!",
            `"${task.title}"`,
            "task_alt",
            "success"
        );
        if (window.logActivity) {
            window.logActivity("update", wasDone ? "Cập nhật thực tế & nghiệm thu" : "Hoàn thành công việc", `${me.name} ${wasDone ? "cập nhật" : "hoàn thành"} "${task.title}" (${formatNum(actualHours)}h, SL ${actualQtyRaw || "0"})`);
        }
        closeCompleteTaskModal();
        refreshOpenScorecard();
    } catch (err) {
        console.error(err);
        showToast("Lỗi cập nhật", err.message, "error", "error");
    } finally {
        inFlightTaskToggle.delete(taskId);
        if (confirmBtn) confirmBtn.disabled = false;
    }
}

export async function reopenTaskFromCompleteModal() {
    const taskId = document.getElementById("completeTaskId")?.value;
    const task = state.tasks.find(t => t.id === taskId);
    if (!task || !canEditTask(task)) {
        showToast("Từ chối", "Bạn không có quyền cập nhật công việc này.", "block", "error");
        return;
    }
    if (inFlightTaskToggle.has(taskId)) return;
    inFlightTaskToggle.add(taskId);
    const me = getCurrentUser();
    try {
        await updateDoc(doc(db, "schedule_tasks", taskId), {
            status: "Đang làm",
            progress: 50,
            completedDate: "",
            updatedBy: me.name || task.assignee,
            updatedAt: serverTimestamp()
        });
        showToast("Đã mở lại việc", `"${task.title}" → Đang làm`, "undo", "info");
        if (window.logActivity) {
            window.logActivity("update", "Mở lại công việc", `${me.name} mở lại "${task.title}"`);
        }
        closeCompleteTaskModal();
        refreshOpenScorecard();
    } catch (err) {
        console.error(err);
        showToast("Lỗi cập nhật", err.message, "error", "error");
    } finally {
        inFlightTaskToggle.delete(taskId);
    }
}

/** Every completion button routes here: open the Actuals & Approval dialog first. */
export function toggleTaskComplete(taskId, event) {
    openCompleteTaskModal(taskId, event);
}

export async function inlineUpdateTaskField(taskId, field, rawValue) {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return;
    if (field === "approvalStatus" && !canManageAll()) {
        showToast("Từ chối", "Chỉ Quản lý hoặc Admin mới được duyệt nghiệm thu.", "block", "error");
        renderListSchedule();
        return;
    }
    if (field !== "approvalStatus" && !canEditTask(task)) {
        showToast("Từ chối", "Bạn không có quyền sửa công việc của thành viên khác.", "block", "error");
        renderListSchedule();
        return;
    }

    const updates = { updatedAt: serverTimestamp() };
    if (field === "actualHours") {
        const hrs = parseHours(rawValue);
        updates.actualHours = hrs;
        updates.hoursDiff = round2(hrs - (task.plannedHours || 0));
    } else if (field === "actualQty") {
        updates.actualQtyRaw = String(rawValue || "").trim();
        updates.actualQty = parseQty(rawValue);
    } else if (field === "status") {
        updates.status = rawValue;
        if (rawValue === "Hoàn thành") {
            updates.progress = 100;
            if (!task.completedDate) updates.completedDate = toYMD(new Date());
        } else if (rawValue === "Chưa bắt đầu") {
            updates.progress = 0;
        }
    } else if (field === "approvalStatus") {
        updates.approvalStatus = rawValue;
    }

    try {
        await updateDoc(doc(db, "schedule_tasks", taskId), updates);
        showToast("Đã lưu thay đổi", `${task.title}`, "check_circle", "success");
    } catch (err) {
        console.error(err);
        showToast("Lỗi lưu", err.message, "error", "error");
    }
}

export async function confirmDeferTask() {
    const editId = document.getElementById("taskEditId").value;
    const targetDate = document.getElementById("taskDeferDate")?.value;
    const task = state.tasks.find(t => t.id === editId);
    if (!task || !canEditTask(task)) return;
    if (!targetDate) {
        showToast("Thiếu ngày dời", "Vui lòng chọn ngày muốn chuyển việc sang.", "warning", "warning");
        return;
    }

    const me = getCurrentUser();
    const deferShift = shiftTaskSpanDates(task, diffYmdDays(task.date, targetDate));
    const nextDate = deferShift.date || targetDate;
    const nextEndDate = deferShift.endDate || "";
    const nextSkipSunday = Boolean(task.skipSunday && nextEndDate);
    const nextDailySchedule = shiftTaskDailySchedule(task, nextDate, nextEndDate);
    try {
        await updateDoc(doc(db, "schedule_tasks", editId), {
            status: "Chưa xong — dời sang ngày khác",
            updatedAt: serverTimestamp(),
            updatedBy: me.name || "Hệ thống"
        });

        await addDoc(collection(db, "schedule_tasks"), {
            date: nextDate,
            endDate: nextEndDate,
            skipSunday: nextSkipSunday,
            dailySchedule: nextDailySchedule,
            weekday: getWeekdayLabel(nextDate),
            assignee: task.assignee,
            assigneeId: task.assigneeId || "",
            department: task.department || "",
            approver: task.approver || "",
            title: task.title,
            category: task.category || "Khác",
            complexity: task.complexity || resolveTaskComplexity("", task.plannedHours, task.category),
            complexityPoints: task.complexityPoints || getComplexityPoints(resolveTaskComplexity(task.complexity, task.plannedHours, task.category)),
            source: task.source || "Trong KH tháng",
            timeSlot: task.timeSlot || "Linh hoạt",
            deadline: task.deadline || "",
            priority: task.priority || "Trung bình",
            plannedHours: task.plannedHours || 0,
            plannedQtyRaw: task.plannedQtyRaw || "",
            plannedQty: task.plannedQty || 0,
            unit: task.unit || "Việc",
            linkedOrderCode: task.linkedOrderCode || "",
            description: task.description || "",
            status: "Chưa bắt đầu",
            progress: 0,
            actualHours: 0,
            hoursDiff: round2(-(task.plannedHours || 0)),
            actualQtyRaw: "",
            actualQty: 0,
            completedDate: "",
            resultLink: "",
            approvalStatus: "Chưa duyệt",
            blocker: task.blocker || "",
            nextStep: `Dời từ ngày ${formatDisplayDate(task.date)}`,
            createdBy: me.name || task.assignee,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });

        showToast("Đã dời lịch!", `Đã chuyển "${task.title}" sang ${formatTaskDateRange({ date: nextDate, endDate: nextEndDate, skipSunday: nextSkipSunday })}.`, "event_repeat", "success");
        closeScheduleTaskModal();
    } catch (err) {
        console.error(err);
        showToast("Lỗi dời lịch", err.message, "error", "error");
    }
}

export async function deleteScheduleTask() {
    const editId = document.getElementById("taskEditId").value;
    const task = state.tasks.find(t => t.id === editId);
    if (!task || !canEditTask(task)) {
        showToast("Từ chối", "Bạn không có quyền xóa công việc này.", "block", "error");
        return;
    }

    let confirmed = false;
    if (window.Swal) {
        const res = await window.Swal.fire({
            title: "Xóa công việc?",
            text: `Bạn chắc chắn muốn xóa "${task.title}" (${formatDisplayDate(task.date)})?`,
            icon: "warning",
            showCancelButton: true,
            confirmButtonColor: "#b80035",
            confirmButtonText: "Xóa việc",
            cancelButtonText: "Hủy"
        });
        confirmed = Boolean(res.isConfirmed);
    } else {
        confirmed = window.confirm(`Xóa công việc "${task.title}"?`);
    }
    if (!confirmed) return;

    try {
        await deleteDoc(doc(db, "schedule_tasks", editId));
        showToast("Đã xóa", `Đã xóa công việc "${task.title}".`, "delete", "info");
        if (window.logActivity) {
            window.logActivity("delete", "Xóa công việc trên lịch", `${getCurrentUser().name} đã xóa "${task.title}"`);
        }
        closeScheduleTaskModal();
    } catch (err) {
        console.error(err);
        showToast("Lỗi xóa", err.message, "error", "error");
    }
}

// ===== MEMBER SCORECARD MODAL =====

export function openMemberScorecard(rawName) {
    initNativeDialogs();
    const dialog = document.getElementById("memberScorecardDialog");
    if (!dialog) return;

    const info = resolveMemberInfo(rawName);
    state.activeScorecardMember = info.name;
    const today = new Date();
    const todayYMD = toYMD(today);
    const plus7YMD = toYMD(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7));
    const { label, tasks } = getMeasurementTasksScope();
    const memberTasks = tasks.filter(t => canonicalName(t.assignee) === info.name);
    const m = computeTaskMetrics(memberTasks, todayYMD, plus7YMD);

    document.getElementById("memberScorecardDialogTitle").textContent = info.name;
    document.getElementById("scorecardSubtitle").textContent = `${info.dept} · Kỳ đo lường: ${label}`;
    document.getElementById("scorecardAvatar").textContent = info.initials;

    const kpiGrid = document.getElementById("scorecardKpiGrid");
    if (kpiGrid) {
        const tiles = [
            { label: "Tổng việc", val: m.total, sub: `Xong ${m.completed} · Làm ${m.inProgress}` },
            { label: "% Hoàn thành", val: `${m.completionRate}%`, sub: `Phát sinh ${m.unplanned} việc (${m.unplannedRate}%)` },
            { label: "Điểm QĐ (S–XL)", val: `${m.earnedPoints} / ${m.plannedPoints}đ`, sub: `Đạt ${m.pointsRate}% trọng số độ khó` },
            { label: "Kỷ luật Deadline", val: `${m.onTime} / ${m.late}`, sub: `Quá hạn: ${m.overdue} việc` },
            { label: "Giờ công (TT / DK)", val: `${formatNum(m.actualHours)} / ${formatNum(m.plannedHours)}h`, sub: `Lệch ${m.hoursDiff > 0 ? "+" : ""}${formatNum(m.hoursDiff)}h` },
            { label: "Sản lượng & Duyệt", val: `${formatNum(m.actualQty)} / ${formatNum(m.plannedQty)}`, sub: `Đạt: ${m.approvedOk} · Sửa: ${m.needsFix} · Vướng: ${m.blockers}` }
        ];
        kpiGrid.innerHTML = tiles.map(tile => `
            <div class="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-700">
                <div class="text-[10px] font-black uppercase tracking-wider text-slate-400">${tile.label}</div>
                <div class="text-lg font-black text-slate-800 dark:text-slate-100 mt-1">${tile.val}</div>
                <div class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">${tile.sub}</div>
            </div>`).join("");
    }

    // Category Breakdown
    const catEl = document.getElementById("scorecardCategories");
    if (catEl) {
        const cats = {};
        memberTasks.forEach(t => { cats[t.category] = (cats[t.category] || 0) + 1; });
        const entries = Object.entries(cats).sort((a, b) => b[1] - a[1]);
        catEl.innerHTML = entries.length === 0
            ? `<p class="text-xs text-slate-400">Chưa có công việc trong kỳ.</p>`
            : entries.map(([cat, count]) => {
                const pct = m.total > 0 ? Math.round((count / m.total) * 100) : 0;
                const barCls = (CATEGORY_COLORS[cat] || CATEGORY_COLORS["Khác"]).bar;
                return `<div class="space-y-1">
                    <div class="flex justify-between text-xs font-bold">
                        <span>${escapeHtml(cat)}</span>
                        <span>${count} việc (${pct}%)</span>
                    </div>
                    <div class="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div class="h-full ${barCls}" style="width: ${pct}%"></div>
                    </div>
                </div>`;
            }).join("");
    }

    // Active Blockers & Links
    const blockersEl = document.getElementById("scorecardBlockers");
    if (blockersEl) {
        const blockerTasks = memberTasks.filter(t => t.blocker && t.blocker.trim());
        blockersEl.innerHTML = blockerTasks.length === 0
            ? `<p class="text-xs text-slate-400">Không có vướng mắc nào được ghi nhận.</p>`
            : blockerTasks.map(t => `<div class="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs">
                <div class="font-bold text-rose-800 dark:text-rose-200">${escapeHtml(formatTaskDateRange(t))} · ${escapeHtml(t.title)}</div>
                <div class="text-rose-700 dark:text-rose-300 mt-0.5">${escapeHtml(t.blocker)}</div>
            </div>`).join("");
    }

    const linksEl = document.getElementById("scorecardLinks");
    if (linksEl) {
        const linkedTasks = memberTasks.filter(t => safeUrl(t.resultLink));
        linksEl.innerHTML = linkedTasks.length === 0
            ? `<p class="text-xs text-slate-400">Chưa có link sản phẩm bàn giao.</p>`
            : linkedTasks.map(t => `<a href="${escapeHtml(safeUrl(t.resultLink))}" target="_blank" rel="noopener noreferrer"
                class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/60 dark:border-blue-800/50 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-100 transition-colors">
                <span class="truncate">${escapeHtml(formatTaskDateRange(t))} · ${escapeHtml(t.title)}</span>
                <span class="material-symbols-outlined text-[15px] shrink-0">open_in_new</span>
            </a>`).join("");
    }

    // Member Task List
    const listEl = document.getElementById("scorecardTaskList");
    if (listEl) {
        listEl.innerHTML = memberTasks.length === 0
            ? `<p class="text-xs text-slate-400 py-4 text-center">Chưa có công việc nào.</p>`
            : memberTasks.map(t => {
                const st = getStatusBadgeStyle(t.status, isOverdue(t, todayYMD));
                const isDone = t.status === "Hoàn thành";
                const rowEditable = canEditTask(t);
                const checkHtml = rowEditable
                    ? `<button type="button" aria-pressed="${isDone ? "true" : "false"}" aria-label="${isDone ? "Mở lại công việc" : "Đánh dấu hoàn thành công việc"} ${escapeHtml(t.title)}"
                            onclick="window.toggleTaskComplete('${escapeHtml(t.id)}', event)" class="task-complete-check shrink-0">
                            <span class="material-symbols-outlined task-complete-icon text-[18px]" aria-hidden="true">${isDone ? "check_circle" : "radio_button_unchecked"}</span>
                        </button>`
                    : "";
                return `<div class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors">
                    ${checkHtml}
                    <button type="button" onclick="window.closeMemberScorecard(); window.openScheduleTaskModal('${escapeHtml(t.id)}')" class="flex-1 min-w-0 text-left">
                        <div class="text-xs font-bold text-slate-800 dark:text-slate-100 truncate ${isDone ? "line-through opacity-70" : ""}">${escapeHtml(t.title)}</div>
                        <div class="text-[10px] text-slate-400">${escapeHtml(formatTaskDateRange(t))} · ${escapeHtml(formatDailyScheduleSummary(t, 3) || t.timeSlot)} · ${escapeHtml(t.category)}</div>
                    </button>
                    <span class="px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${st.pill}">${escapeHtml(t.status)}</span>
                </div>`;
            }).join("");
    }

    const filterBtn = document.getElementById("btnScorecardFilterCalendar");
    if (filterBtn) {
        filterBtn.onclick = () => {
            const userEl = document.getElementById("scheduleUserFilter");
            if (userEl) userEl.value = info.name;
            state.myTasksOnly = canonicalName(getCurrentUser().name) === info.name;
            closeMemberScorecard();
            renderReports();
        };
    }

    if (!dialog.open) dialog.showModal();
}

export function closeMemberScorecard() {
    document.getElementById("memberScorecardDialog")?.close();
}

// ===== EXCEL EXPORT & IMPORT (SHEETJS) =====

export function exportScheduleExcel() {
    if (!window.XLSX) {
        showToast("Đang tải thư viện Excel", "Vui lòng thử lại sau giây lát.", "hourglass_empty", "warning");
        return;
    }

    const { label, tasks } = getMeasurementTasksScope();
    const today = new Date();
    const todayYMD = toYMD(today);
    const plus7YMD = toYMD(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7));

    // Sheet 1: 23-column detailed plan matching team's Google Sheet structure
    const detailHeaders = [
        "Ngày", "Thứ", "Người thực hiện", "Người giao / duyệt", "Tên công việc",
        "Hạng mục / dự án", "Mô tả / kết quả bàn giao dự kiến", "Nguồn việc",
        "Khung giờ phải làm", "Deadline", "Mức ưu tiên", "Thời gian dự kiến (giờ)",
        "Số lượng kế hoạch", "Đơn vị tính", "Trạng thái", "% hoàn thành",
        "Số lượng thực tế", "Thời gian thực tế (giờ)", "Chênh lệch giờ",
        "Ngày hoàn thành thực tế", "Kết quả duyệt", "Vướng mắc cần hỗ trợ",
        "Việc tiếp theo / ngày mai", "Đến ngày"
    ];

    const detailRows = tasks.map(t => [
        formatDisplayDate(t.date),
        getWeekdayLabel(t.date),
        t.assignee,
        t.approver || "",
        t.title,
        t.category,
        t.description || t.resultLink || "",
        t.source,
        hasCustomDailySchedule(t) ? formatDailyScheduleSummary(t, 15) : t.timeSlot,
        t.deadline ? formatDisplayDate(t.deadline) : (t.deadlineNote || ""),
        t.priority,
        t.plannedHours || 0,
        t.plannedQtyRaw || t.plannedQty || 0,
        t.unit || "",
        t.status,
        `${t.progress || 0}%`,
        t.actualQtyRaw || t.actualQty || 0,
        t.actualHours || 0,
        t.hoursDiff || 0,
        t.completedDate ? formatDisplayDate(t.completedDate) : "",
        t.approvalStatus || "Chưa duyệt",
        t.blocker || "",
        t.nextStep || "",
        t.endDate ? formatDisplayDate(t.endDate) : ""
    ]);

    // Sheet 2: 14-column Member Measurement Dashboard
    const memberNames = [...new Set(tasks.map(t => canonicalName(t.assignee)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi"));
    const memberHeaders = [
        "Thành viên", "Tổng việc", "Hoàn thành", "Đang làm", "Chưa bắt đầu",
        "Quá hạn chưa xong", "Đúng hạn", "Trễ hạn", "% hoàn thành",
        "Giờ dự kiến", "Giờ thực tế", "Chênh lệch giờ", "SL kế hoạch", "SL thực tế",
        "Điểm QĐ kế hoạch", "Điểm QĐ đạt"
    ];
    const memberRows = memberNames.map(name => {
        const m = computeTaskMetrics(tasks.filter(t => canonicalName(t.assignee) === name), todayYMD, plus7YMD);
        return [
            name, m.total, m.completed, m.inProgress, m.notStarted,
            m.overdue, m.onTime, m.late, `${m.completionRate}%`,
            m.plannedHours, m.actualHours, m.hoursDiff, m.plannedQty, m.actualQty,
            m.plannedPoints, m.earnedPoints
        ];
    });

    const wb = window.XLSX.utils.book_new();
    const ws1 = window.XLSX.utils.aoa_to_sheet([detailHeaders, ...detailRows]);
    const ws2 = window.XLSX.utils.aoa_to_sheet([memberHeaders, ...memberRows]);
    window.XLSX.utils.book_append_sheet(wb, ws1, "Ke_hoach_chi_tiet");
    window.XLSX.utils.book_append_sheet(wb, ws2, "Do_luong_thanh_vien");

    const safeFileLabel = label.replace(/[\/\s]+/g, "_");
    window.XLSX.writeFile(wb, `NEVO_Lich_Lam_Viec_${safeFileLabel}.xlsx`);
    showToast("Đã xuất Excel!", `Xuất thành công ${tasks.length} công việc (${label}).`, "download_done", "success");
}

export function triggerScheduleExcelImport() {
    if (!canCreateOwn()) {
        showToast("Chỉ dành cho Creative", "Chỉ thành viên thuộc phòng Creative mới được nhập lịch làm việc.", "lock", "warning");
        return;
    }
    document.getElementById("scheduleExcelInput")?.click();
}

async function handleScheduleExcelFile(file) {
    if (!file || !window.XLSX) return;
    try {
        const buffer = await file.arrayBuffer();
        const wb = window.XLSX.read(buffer, { type: "array" });
        const sheetName = wb.SheetNames.find(n => n.toLowerCase().includes("kế hoạch") || n.toLowerCase().includes("ke_hoach")) || wb.SheetNames[0];
        const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: "" });

        // Find header row starting with "Ngày"
        let headerIdx = rows.findIndex(r => String(r[0] || "").trim().toLowerCase() === "ngày");
        if (headerIdx === -1) headerIdx = 0;

        const me = getCurrentUser();
        const canManage = canManageAll();
        const docsToAdd = [];

        for (let i = headerIdx + 1; i < rows.length; i++) {
            const r = rows[i];
            const title = String(r[4] || "").trim();
            const dateYMD = normalizeDateYMD(r[0]);
            if (!title || !dateYMD) continue;

            const rawAssignee = canManage ? String(r[2] || "").trim() : me.name;
            const info = resolveMemberInfo(rawAssignee || me.name);
            const desc = String(r[6] || "").trim();
            const urlMatch = desc.match(/https?:\/\/\S+/);
            const rawSource = String(r[7] || "").trim();
            const source = rawSource.toLowerCase().includes("phát sinh") ? "Việc phát sinh" : "Trong KH tháng";
            const deadlineRaw = String(r[9] || "").trim();
            const deadlineYMD = normalizeDateYMD(deadlineRaw);
            const plannedHours = parseHours(r[11]);
            const actualHours = parseHours(r[17]);
            const plannedQtyRaw = String(r[12] || "").trim();
            const actualQtyRaw = String(r[16] || "").trim();
            const status = SCHEDULE_STATUSES.includes(String(r[14] || "").trim())
                ? String(r[14]).trim()
                : "Chưa bắt đầu";

            docsToAdd.push({
                date: dateYMD,
                endDate: normalizeEndDate(dateYMD, r[23]),
                skipSunday: false,
                weekday: getWeekdayLabel(dateYMD),
                assignee: info.name,
                assigneeId: info.empId,
                department: info.dept,
                approver: String(r[3] || "").trim(),
                title,
                category: resolveScheduleCategory(r[5], title, "Khác"),
                description: desc,
                resultLink: urlMatch ? urlMatch[0] : "",
                source,
                timeSlot: String(r[8] || "").trim() || "Linh hoạt",
                deadline: deadlineYMD,
                deadlineNote: deadlineYMD ? "" : deadlineRaw,
                priority: SCHEDULE_PRIORITIES.includes(String(r[10] || "").trim()) ? String(r[10]).trim() : "Trung bình",
                plannedHours,
                plannedQtyRaw,
                plannedQty: parseQty(plannedQtyRaw),
                unit: String(r[13] || "").trim() || "Việc",
                status,
                progress: status === "Hoàn thành" ? 100 : (parseInt(String(r[15] || "0").replace("%", ""), 10) || 0),
                actualQtyRaw,
                actualQty: parseQty(actualQtyRaw),
                actualHours,
                hoursDiff: round2(actualHours - plannedHours),
                completedDate: normalizeDateYMD(r[19]),
                approvalStatus: canManage && SCHEDULE_APPROVALS.includes(String(r[20] || "").trim())
                    ? String(r[20]).trim()
                    : "Chưa duyệt",
                blocker: String(r[21] || "").trim(),
                nextStep: String(r[22] || "").trim(),
                createdBy: me.name || "Import Excel",
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
        }

        if (docsToAdd.length === 0) {
            showToast("Không có dữ liệu hợp lệ", "File Excel cần cột A là Ngày và cột E là Tên công việc.", "warning", "warning");
            return;
        }

        for (let i = 0; i < docsToAdd.length; i += 10) {
            const chunk = docsToAdd.slice(i, i + 10);
            await Promise.all(chunk.map(payload => addDoc(collection(db, "schedule_tasks"), payload)));
        }

        showToast("Nhập Excel thành công!", `Đã thêm ${docsToAdd.length} công việc vào Lịch làm việc.`, "upload_file", "success");
        if (window.logActivity) {
            window.logActivity("create", "Nhập lịch từ Excel", `${me.name} vừa import ${docsToAdd.length} công việc.`);
        }
    } catch (err) {
        console.error("[ScheduleManager] Excel import error:", err);
        showToast("Lỗi nhập Excel", err.message || "Không đọc được file", "error", "error");
    }
}

// ===== BULK SCHEDULE ENGINE (DAY & WEEK BATCH ENTRY) =====

const bulkState = {
    mode: "day",
    targetDate: toYMD(new Date()),
    weekAnchor: toYMD(new Date()),
    nextUid: 1,
    rows: []
};

function makeEmptyBulkRow(overrides = {}) {
    const rawSlot = overrides.timeSlot && overrides.timeSlot !== "Linh hoạt" ? overrides.timeSlot : "";
    const cat = overrides.category || "Hình ảnh AI";
    const initHrs = overrides.plannedHours ?? "";
    const initComplexity = overrides.complexity || resolveTaskComplexity("", initHrs, cat);
    return {
        uid: bulkState.nextUid++,
        date: overrides.date || bulkState.targetDate || toYMD(new Date()),
        endDate: overrides.endDate || "",
        timeSlot: rawSlot,
        title: overrides.title || "",
        category: cat,
        priority: overrides.priority || "Trung bình",
        complexity: initComplexity,
        complexityAuto: overrides.complexity === undefined,
        plannedHours: initHrs,
        hoursAuto: overrides.hoursAuto ?? (overrides.plannedHours === undefined || overrides.plannedHours === ""),
        plannedQtyRaw: overrides.plannedQtyRaw || "",
        unit: overrides.unit || "Ảnh",
        linkedOrderCode: overrides.linkedOrderCode || "",
        description: overrides.description || ""
    };
}

function hasUnsavedBulkRows() {
    return bulkState.rows.some(r => String(r.title || "").trim() !== "");
}

function getBulkWeekDates() {
    const [y, m, d] = (bulkState.weekAnchor || toYMD(new Date())).split("-").map(Number);
    return getWeekDates(new Date(y, m - 1, d));
}

function updateBulkFooterSummary() {
    const summaryEl = document.getElementById("bulkFooterSummary");
    if (!summaryEl) return;

    const validRows = bulkState.rows.filter(r => String(r.title || "").trim() !== "");
    let repeatMultiplier = 1;
    if (bulkState.mode === "day") {
        const checkedRepeats = Array.from(document.querySelectorAll('input[name="bulkRepeatDate"]:checked'))
            .map(el => el.value)
            .filter(v => v && v !== bulkState.targetDate);
        repeatMultiplier = 1 + new Set(checkedRepeats).size;
    }

    const extraMembers = canManageAll()
        ? Array.from(document.querySelectorAll('input[name="bulkExtraAssignees"]:checked')).length
        : 0;
    const memberMultiplier = 1 + extraMembers;

    const totalTasks = validRows.length * repeatMultiplier * memberMultiplier;
    const totalHours = round2(
        validRows.reduce((s, r) => s + parseHours(r.plannedHours), 0) * repeatMultiplier * memberMultiplier
    );

    const totalPoints = validRows.reduce(
        (s, r) => s + getComplexityPoints(resolveTaskComplexity(r.complexity, parseHours(r.plannedHours), r.category)),
        0
    ) * repeatMultiplier * memberMultiplier;
    const totalQty = round2(
        validRows.reduce((s, r) => s + parseQty(r.plannedQtyRaw), 0) * repeatMultiplier * memberMultiplier
    );
    const qtyPart = totalQty > 0 ? ` · Tổng SL: ${formatNum(totalQty)}` : "";
    summaryEl.textContent = `Sẽ tạo: ${totalTasks} công việc · Tổng ${formatNum(totalHours)} giờ DK · ${totalPoints} điểm QĐ${qtyPart}`;
}

function renderBulkRepeatAndWeekUI() {
    const dayCfg = document.getElementById("bulkDayConfig");
    const weekCfg = document.getElementById("bulkWeekConfig");
    const repeatWrap = document.getElementById("bulkRepeatWrap");
    const repeatBox = document.getElementById("bulkRepeatWeekdays");
    const quickWeekBtns = document.getElementById("bulkQuickWeekdayBtns");
    const btnDay = document.getElementById("btnBulkModeDay");
    const btnWeek = document.getElementById("btnBulkModeWeek");
    const isWeek = bulkState.mode === "week";

    if (btnDay && btnWeek) {
        btnDay.classList.toggle("bg-primary", !isWeek);
        btnDay.classList.toggle("text-white", !isWeek);
        btnDay.classList.toggle("text-slate-500", isWeek);
        btnWeek.classList.toggle("bg-primary", isWeek);
        btnWeek.classList.toggle("text-white", isWeek);
        btnWeek.classList.toggle("text-slate-500", !isWeek);
    }

    if (dayCfg) dayCfg.classList.toggle("hidden", isWeek);
    if (weekCfg) weekCfg.classList.toggle("hidden", !isWeek);
    if (repeatWrap) repeatWrap.classList.toggle("hidden", isWeek);
    if (quickWeekBtns) quickWeekBtns.classList.toggle("hidden", !isWeek);
    if (quickWeekBtns && isWeek) quickWeekBtns.classList.add("flex");

    const dayWdEl = document.getElementById("bulkDayWeekday");
    if (dayWdEl) dayWdEl.textContent = getWeekdayLabel(bulkState.targetDate);

    // Build week dates from targetDate (Day mode) or weekAnchor (Week mode)
    const anchorStr = isWeek ? bulkState.weekAnchor : bulkState.targetDate;
    const [ay, am, ad] = (anchorStr || toYMD(new Date())).split("-").map(Number);
    const weekDates = getWeekDates(new Date(ay, am - 1, ad));
    const shortLabels = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];

    const rangeEl = document.getElementById("bulkWeekRangeLabel");
    if (rangeEl) {
        rangeEl.textContent = `${weekDates[0].getDate()}/${weekDates[0].getMonth() + 1} – ${weekDates[6].getDate()}/${weekDates[6].getMonth() + 1}`;
    }

    if (repeatBox && !isWeek) {
        repeatBox.innerHTML = weekDates.map((dt, idx) => {
            const ymd = toYMD(dt);
            const isMain = ymd === bulkState.targetDate;
            return `<label class="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-bold cursor-pointer ${isMain ? "bg-primary/10 border-primary/30 text-primary" : "bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"}">
                <input type="checkbox" name="bulkRepeatDate" value="${ymd}" ${isMain ? "checked disabled" : ""} class="rounded text-primary"/>
                <span>${shortLabels[idx]} (${dt.getDate()}/${dt.getMonth() + 1})</span>
            </label>`;
        }).join("");
    }

    if (quickWeekBtns && isWeek) {
        quickWeekBtns.innerHTML = weekDates.map((dt, idx) => {
            const ymd = toYMD(dt);
            return `<button type="button" data-quick-day="${ymd}"
                class="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-primary hover:bg-primary hover:text-white text-[10px] font-black transition-colors">
                + ${shortLabels[idx]}
            </button>`;
        }).join("");
    }
}

function renderBulkDraftTable() {
    const headEl = document.getElementById("bulkDraftHead");
    const bodyEl = document.getElementById("bulkDraftBody");
    if (!headEl || !bodyEl) return;

    const isWeek = bulkState.mode === "week";
    const weekDates = getBulkWeekDates();
    const weekDayOpts = weekDates.map(dt => {
        const ymd = toYMD(dt);
        return { ymd, label: `${getWeekdayLabel(ymd)} (${dt.getDate()}/${dt.getMonth() + 1})` };
    });

    headEl.innerHTML = `<tr class="bg-slate-50 dark:bg-slate-800 text-[10px] font-black text-slate-500 uppercase tracking-wider border-b border-slate-200 dark:border-slate-700">
        <th scope="col" class="py-2.5 px-2 text-center w-10 min-w-[40px] whitespace-nowrap">#</th>
        ${isWeek ? `<th scope="col" class="py-2.5 px-2 min-w-[148px] w-[155px] whitespace-nowrap">Ngày / Thứ</th><th scope="col" class="py-2.5 px-2 min-w-[140px] w-[146px] whitespace-nowrap" title="Tùy chọn: để trống nếu việc chỉ làm 1 ngày">Đến ngày</th>` : ""}
        <th scope="col" class="py-2.5 px-2 min-w-[148px] w-[155px] whitespace-nowrap">Khung giờ</th>
        <th scope="col" class="py-2.5 px-2 min-w-[260px] whitespace-nowrap">Tên công việc *</th>
        <th scope="col" class="py-2.5 px-2 min-w-[155px] w-[165px] whitespace-nowrap">Hạng mục</th>
        <th scope="col" class="py-2.5 px-2 min-w-[116px] w-[124px] whitespace-nowrap">Ưu tiên</th>
        <th scope="col" class="py-2.5 px-2 min-w-[98px] w-[104px] whitespace-nowrap" title="Độ khó công việc (S=1đ, M=2đ, L=4đ, XL=8đ)">Độ khó</th>
        <th scope="col" class="py-2.5 px-2 min-w-[92px] w-24 whitespace-nowrap">Giờ DK</th>
        <th scope="col" class="py-2.5 px-2 min-w-[96px] w-24 whitespace-nowrap">SL KH</th>
        <th scope="col" class="py-2.5 px-2 min-w-[125px] w-[135px] whitespace-nowrap">Đơn vị</th>
        <th scope="col" class="py-2.5 px-2 min-w-[115px] w-[125px] whitespace-nowrap">Mã đơn</th>
        <th scope="col" class="py-2.5 px-2 min-w-[180px] whitespace-nowrap">Mô tả / Link</th>
        <th scope="col" class="py-2.5 px-2 text-center w-[76px] min-w-[76px] whitespace-nowrap">Thao tác</th>
    </tr>`;

    bodyEl.innerHTML = bulkState.rows.map((r, idx) => {
        if (isWeek && !weekDayOpts.some(o => o.ymd === r.date)) {
            r.date = weekDayOpts[0].ymd;
        }
        return `<tr data-row-idx="${idx}" class="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
            <td class="py-1.5 px-2 text-center text-[11px] font-black text-slate-400">${idx + 1}</td>
            ${isWeek ? `<td class="py-1.5 px-1.5">
                <select data-field="date" aria-label="Ngày dòng ${idx + 1}" class="bulk-grid-input">
                    ${weekDayOpts.map(o => `<option value="${o.ymd}" ${r.date === o.ymd ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}
                </select>
            </td>` : ""}
            ${isWeek ? `<td class="py-1.5 px-1.5">
                <input type="date" data-field="endDate" aria-label="Đến ngày dòng ${idx + 1} (để trống nếu 1 ngày)" min="${escapeHtml(r.date)}" value="${escapeHtml(r.endDate || "")}" class="bulk-grid-input"/>
            </td>` : ""}
            <td class="py-1.5 px-1.5">
                <input type="text" data-field="timeSlot" aria-label="Khung giờ dòng ${idx + 1}" list="scheduleTimeSlotsDatalist" value="${escapeHtml(r.timeSlot)}" placeholder="Linh hoạt / 8h30-10h" class="bulk-grid-input"/>
            </td>
            <td class="py-1.5 px-1.5">
                <input type="text" data-field="title" aria-label="Tên công việc dòng ${idx + 1}" value="${escapeHtml(r.title)}" placeholder="Nhập tên công việc..." class="bulk-grid-input"/>
            </td>
            <td class="py-1.5 px-1.5">
                <select data-field="category" aria-label="Hạng mục dòng ${idx + 1}" class="bulk-grid-input">
                    ${SCHEDULE_CATEGORIES.map(c => `<option value="${escapeHtml(c)}" ${r.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                </select>
            </td>
            <td class="py-1.5 px-1.5">
                <select data-field="priority" aria-label="Ưu tiên dòng ${idx + 1}" class="bulk-grid-input">
                    ${SCHEDULE_PRIORITIES.map(p => `<option value="${escapeHtml(p)}" ${r.priority === p ? "selected" : ""}>${escapeHtml(p)}</option>`).join("")}
                </select>
            </td>
            <td class="py-1.5 px-1.5">
                <select data-field="complexity" aria-label="Độ khó dòng ${idx + 1}" class="bulk-grid-input">
                    ${SCHEDULE_COMPLEXITIES.map(c => `<option value="${c.code}" ${(r.complexity || "M") === c.code ? "selected" : ""}>${escapeHtml(c.shortLabel)}</option>`).join("")}
                </select>
            </td>
            <td class="py-1.5 px-1.5">
                <input type="number" step="any" min="0" data-field="plannedHours" aria-label="Giờ dự kiến dòng ${idx + 1}" value="${escapeHtml(r.plannedHours)}" placeholder="1.5" class="bulk-grid-input text-right"/>
            </td>
            <td class="py-1.5 px-1.5">
                <input type="text" data-field="plannedQtyRaw" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="Số lượng kế hoạch dòng ${idx + 1}" value="${escapeHtml(r.plannedQtyRaw)}" placeholder="10" class="bulk-grid-input text-right"/>
            </td>
            <td class="py-1.5 px-1.5">
                <select data-field="unit" aria-label="Đơn vị dòng ${idx + 1}" class="bulk-grid-input">
                    ${SCHEDULE_UNITS.map(u => `<option value="${escapeHtml(u)}" ${r.unit === u ? "selected" : ""}>${escapeHtml(u)}</option>`).join("")}
                </select>
            </td>
            <td class="py-1.5 px-1.5">
                <input type="text" data-field="linkedOrderCode" aria-label="Mã đơn dòng ${idx + 1}" list="scheduleOrdersDatalist" value="${escapeHtml(r.linkedOrderCode)}" placeholder="NV-..." class="bulk-grid-input"/>
            </td>
            <td class="py-1.5 px-1.5">
                <input type="text" data-field="description" aria-label="Mô tả dòng ${idx + 1}" value="${escapeHtml(r.description)}" placeholder="Mô tả / link..." class="bulk-grid-input"/>
            </td>
            <td class="py-1.5 px-1.5 text-center whitespace-nowrap">
                <button type="button" data-action="duplicate" title="Nhân bản dòng" class="p-1 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40 transition-colors">
                    <span class="material-symbols-outlined text-[15px]">content_copy</span>
                </button>
                <button type="button" data-action="remove" title="Xóa dòng" class="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors">
                    <span class="material-symbols-outlined text-[15px]">close</span>
                </button>
            </td>
        </tr>`;
    }).join("");

    updateBulkFooterSummary();
}

function renderBulkMultiAssign() {
    const wrap = document.getElementById("bulkMultiAssignWrapper");
    const list = document.getElementById("bulkMultiAssignList");
    const assigneeEl = document.getElementById("bulkAssignee");
    if (!wrap || !list || !assigneeEl) return;

    if (!canManageAll()) {
        wrap.classList.add("hidden");
        wrap.classList.remove("flex");
        list.innerHTML = "";
        return;
    }

    const mainAssignee = assigneeEl.value;
    const others = Array.from(assigneeEl.options).map(o => o.value).filter(n => n && n !== mainAssignee);
    wrap.classList.remove("hidden");
    wrap.classList.add("flex");
    list.innerHTML = others.map(name => `
        <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold cursor-pointer">
            <input type="checkbox" name="bulkExtraAssignees" value="${escapeHtml(name)}" class="rounded text-primary"/>
            <span>${escapeHtml(name)}</span>
        </label>`).join("");
}

function renderBulkOrderPicker() {
    const listEl = document.getElementById("bulkOrderPickerList");
    const badgeEl = document.getElementById("bulkOrderCountBadge");
    const showAllWrap = document.getElementById("bulkShowAllOrdersWrap");
    const showAllToggle = document.getElementById("bulkShowAllOrdersToggle");
    const searchVal = (document.getElementById("bulkOrderSearchInput")?.value || "").trim().toLowerCase();
    const assignee = document.getElementById("bulkAssignee")?.value || canonicalName(getCurrentUser().name);

    const canManage = canManageAll();
    if (showAllWrap) showAllWrap.classList.toggle("hidden", !canManage);

    const allOrdersForUser = getAssignedActiveOrders(assignee, canManage && Boolean(showAllToggle?.checked));
    if (badgeEl) badgeEl.textContent = String(getAssignedActiveOrders(assignee, false).length);
    if (!listEl) return;

    const filtered = allOrdersForUser.filter(o => {
        if (!searchVal) return true;
        return `${o.code || ""} ${o.title || ""} ${o.department || ""}`.toLowerCase().includes(searchVal);
    });

    if (filtered.length === 0) {
        listEl.innerHTML = `<div class="col-span-full py-4 text-center text-xs text-slate-400">Không có đơn hàng mở phù hợp cho ${escapeHtml(assignee)}.</div>`;
        return;
    }

    listEl.innerHTML = filtered.slice(0, 45).map(o => `
        <label class="flex items-start gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-800 border border-rose-200/60 dark:border-slate-700 hover:border-primary/50 cursor-pointer transition-colors">
            <input type="checkbox" name="bulkOrderPick" value="${escapeHtml(o.id)}" class="mt-0.5 rounded text-primary"/>
            <div class="min-w-0">
                <div class="flex items-center gap-1.5 text-[10px] font-black text-primary">
                    <span>#${escapeHtml(o.code || "")}</span>
                    <span class="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold">${escapeHtml(o.category || "Khác")}</span>
                </div>
                <p class="text-xs font-bold text-slate-800 dark:text-slate-100 line-clamp-1">${escapeHtml(o.title || "")}</p>
                <p class="text-[10px] text-slate-400">${o.deadline ? `Hạn: ${escapeHtml(formatDisplayDate(normalizeDateYMD(o.deadline)))}` : escapeHtml(o.status || "")}</p>
            </div>
        </label>`).join("");
}

function appendParsedOrPickedRows(newRows) {
    if (!newRows || newRows.length === 0) return;
    // Strip trailing completely blank rows before appending, or replace if all empty
    while (
        bulkState.rows.length > 0 &&
        !String(bulkState.rows[bulkState.rows.length - 1].title || "").trim()
    ) {
        bulkState.rows.pop();
    }
    bulkState.rows.push(...newRows);
    renderBulkDraftTable();
}

export function openBulkScheduleModal(opts = {}) {
    if (!canCreateOwn()) {
        showToast("Chỉ dành cho Creative", "Chỉ thành viên thuộc phòng Creative mới được thêm lịch làm việc.", "lock", "warning");
        return;
    }
    initNativeDialogs();
    refreshScheduleFilters();

    const dialog = document.getElementById("bulkScheduleDialog");
    if (!dialog) return;

    const me = getCurrentUser();
    const canManage = canManageAll();
    const mode = opts.mode === "week" ? "week" : "day";
    const fallbackDate = toYMD(state.anchorDate || new Date());
    const initDate = normalizeDateYMD(opts.date) || fallbackDate;

    bulkState.mode = mode;
    bulkState.targetDate = initDate;
    bulkState.weekAnchor = initDate;
    bulkState.rows = Array.from({ length: 5 }, () => makeEmptyBulkRow({ date: initDate }));

    const assigneeEl = document.getElementById("bulkAssignee");
    const targetAssignee = opts.assignee || (document.getElementById("scheduleUserFilter")?.value !== "all"
        ? document.getElementById("scheduleUserFilter").value
        : canonicalName(me.name));
    if (assigneeEl) {
        if (targetAssignee && !Array.from(assigneeEl.options).some(o => o.value === targetAssignee)) {
            const opt = document.createElement("option");
            opt.value = targetAssignee;
            opt.textContent = targetAssignee;
            assigneeEl.appendChild(opt);
        }
        assigneeEl.value = targetAssignee;
        assigneeEl.disabled = !canManage;
    }

    const targetDateEl = document.getElementById("bulkTargetDate");
    if (targetDateEl) targetDateEl.value = bulkState.targetDate;
    const weekAnchorEl = document.getElementById("bulkWeekAnchorDate");
    if (weekAnchorEl) weekAnchorEl.value = bulkState.weekAnchor;

    document.getElementById("bulkOrderPickerPanel")?.classList.add("hidden");
    document.getElementById("bulkPastePanel")?.classList.add("hidden");

    renderBulkMultiAssign();
    renderBulkRepeatAndWeekUI();
    renderBulkOrderPicker();
    renderBulkDraftTable();

    if (!dialog.open) dialog.showModal();
    document.querySelector('#bulkDraftBody input[data-field="title"]')?.focus();
}

export function closeBulkScheduleModal(force = false) {
    const dialog = document.getElementById("bulkScheduleDialog");
    if (!dialog || !dialog.open) return;
    if (!force && hasUnsavedBulkRows()) {
        if (!window.confirm("Bạn đang có công việc đã nhập chưa lưu. Đóng hộp thoại?")) return;
    }
    dialog.close();
}

export function setBulkScheduleMode(mode) {
    bulkState.mode = mode === "week" ? "week" : "day";
    if (bulkState.mode === "week") {
        bulkState.weekAnchor = bulkState.targetDate || bulkState.weekAnchor || toYMD(new Date());
        const weekEl = document.getElementById("bulkWeekAnchorDate");
        if (weekEl) weekEl.value = bulkState.weekAnchor;
    }
    renderBulkRepeatAndWeekUI();
    renderBulkDraftTable();
}

export function addBulkDraftRows(count = 1, presetDate = "") {
    const dateVal = presetDate || (bulkState.mode === "week" ? toYMD(getBulkWeekDates()[0]) : bulkState.targetDate);
    for (let i = 0; i < count; i++) {
        bulkState.rows.push(makeEmptyBulkRow({ date: dateVal }));
    }
    renderBulkDraftTable();
}

export function resetBulkDraftRows() {
    if (hasUnsavedBulkRows() && !window.confirm("Xóa toàn bộ nội dung đang nhập để làm mới 5 dòng trống?")) return;
    const defaultDate = bulkState.mode === "week" ? toYMD(getBulkWeekDates()[0]) : bulkState.targetDate;
    bulkState.rows = Array.from({ length: 5 }, () => makeEmptyBulkRow({ date: defaultDate }));
    renderBulkDraftTable();
}

function parseWeekdayToken(token, weekDates) {
    const t = String(token || "").trim().toLowerCase();
    const map = { "t2": 0, "thứ 2": 0, "t3": 1, "thứ 3": 1, "t4": 2, "thứ 4": 2, "t5": 3, "thứ 5": 3, "t6": 4, "thứ 6": 4, "t7": 5, "thứ 7": 5, "cn": 6, "chủ nhật": 6 };
    if (map[t] !== undefined && weekDates[map[t]]) return toYMD(weekDates[map[t]]);
    return "";
}

function parseBulkPasteText() {
    const raw = document.getElementById("bulkPasteInput")?.value || "";
    const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
        showToast("Chưa có nội dung", "Hãy dán ít nhất 1 dòng công việc trước khi tách.", "warning", "warning");
        return;
    }

    const weekDates = getBulkWeekDates();
    const defaultDate = bulkState.mode === "week" ? toYMD(weekDates[0]) : bulkState.targetDate;
    const parsedRows = [];

    lines.forEach(line => {
        // Strip leading bullets like "- ", "* ", "1. "
        let clean = line.replace(/^([-*•]|\d+[.)])\s+/, "").trim();
        let rowDate = defaultDate;

        // Check weekday prefix like "T2:" or "Thứ 4:"
        const wdMatch = clean.match(/^(t[2-7]|cn|thứ\s*[2-7]|chủ\s*nhật)\s*[:\-–]\s*(.+)$/i);
        if (wdMatch) {
            const matchedYmd = parseWeekdayToken(wdMatch[1].replace(/\s+/g, " "), weekDates);
            if (matchedYmd) rowDate = matchedYmd;
            clean = wdMatch[2].trim();
        }

        // Split by tab (Excel/Sheet paste) or pipe "|"
        const parts = clean.includes("\t")
            ? clean.split("\t").map(s => s.trim())
            : clean.split("|").map(s => s.trim());

        let titlePart = parts[0] || "";
        let timeSlot = "";
        const timePrefix = titlePart.match(/^(\d{1,2}(?::\d{1,2}|[hg]\d{0,2})\s*(?:[-–—~]|đến|to)\s*\d{1,2}(?::\d{1,2}|[hg]\d{0,2})|cả\s*ngày)\s+(.+)$/i);
        if (timePrefix) {
            const slotInfo = parseTimeSlotInfo(timePrefix[1]);
            timeSlot = slotInfo.normalized || timePrefix[1].trim();
            titlePart = timePrefix[2].trim();
        }

        if (!titlePart) return;
        const catGuess = resolveScheduleCategory(parts[1], titlePart, "Hình ảnh AI");
        const hasManualHrs = Boolean(parts[2] && String(parts[2]).trim());
        const hrs = hasManualHrs ? parseHours(parts[2]) : (timeSlot ? (parseTimeSlotInfo(timeSlot).hours ?? "") : "");
        const qty = parts[3] || "";
        const unit = SCHEDULE_UNITS.find(u => u.toLowerCase() === (parts[4] || "").toLowerCase()) || "Ảnh";
        const desc = parts[5] || "";

        parsedRows.push(makeEmptyBulkRow({
            date: rowDate,
            timeSlot,
            title: titlePart,
            category: catGuess,
            plannedHours: hrs,
            hoursAuto: !hasManualHrs,
            plannedQtyRaw: qty,
            unit,
            description: desc
        }));
    });

    if (parsedRows.length === 0) {
        showToast("Không tách được dòng nào", "Vui lòng kiểm tra lại định dạng văn bản vừa dán.", "warning", "warning");
        return;
    }

    appendParsedOrPickedRows(parsedRows);
    document.getElementById("bulkPasteInput").value = "";
    document.getElementById("bulkPastePanel")?.classList.add("hidden");
    showToast("Đã đưa vào bảng!", `Đã tách ${parsedRows.length} công việc vào bảng nhập liệu.`, "content_paste_go", "success");
}

function loadPrevWeekTemplate() {
    const assignee = canonicalName(document.getElementById("bulkAssignee")?.value || getCurrentUser().name);
    if (bulkState.mode !== "week") {
        bulkState.mode = "week";
        bulkState.weekAnchor = bulkState.targetDate || toYMD(new Date());
        const weekEl = document.getElementById("bulkWeekAnchorDate");
        if (weekEl) weekEl.value = bulkState.weekAnchor;
        renderBulkRepeatAndWeekUI();
    }

    const targetWeek = getBulkWeekDates();
    const prevWeekStart = new Date(targetWeek[0]);
    prevWeekStart.setDate(prevWeekStart.getDate() - 7);
    const prevWeekDates = getWeekDates(prevWeekStart);
    const prevWeekYmds = prevWeekDates.map(toYMD);

    const prevTasks = state.tasks.filter(
        t => canonicalName(t.assignee) === assignee && prevWeekYmds.includes(t.date)
    );

    if (prevTasks.length === 0) {
        showToast("Không có dữ liệu tuần trước", `${assignee} chưa có công việc nào trong tuần trước để sao chép.`, "info", "info");
        return;
    }

    const clonedRows = prevTasks.map(t => {
        const dayIdx = prevWeekYmds.indexOf(t.date);
        const mappedDate = toYMD(targetWeek[dayIdx >= 0 ? dayIdx : 0]);
        return makeEmptyBulkRow({
            date: mappedDate,
            timeSlot: t.timeSlot || "Linh hoạt",
            title: t.title,
            category: t.category || "Hình ảnh AI",
            priority: t.priority || "Trung bình",
            plannedHours: t.plannedHours || "",
            plannedQtyRaw: t.plannedQtyRaw || "",
            unit: t.unit || "Việc",
            linkedOrderCode: t.linkedOrderCode || "",
            description: t.description || ""
        });
    });

    appendParsedOrPickedRows(clonedRows);
    showToast("Đã sao chép khung tuần!", `Đã nạp ${clonedRows.length} việc từ tuần trước của ${assignee}.`, "history", "success");
}

function insertSelectedOrdersToBulk() {
    const pickedIds = Array.from(document.querySelectorAll('input[name="bulkOrderPick"]:checked')).map(el => el.value);
    if (pickedIds.length === 0) {
        showToast("Chưa chọn đơn hàng", "Hãy tick ít nhất 1 đơn hàng muốn đưa vào lịch.", "warning", "warning");
        return;
    }

    const normFn = window._normalizeDateToYMD || normalizeDateYMD;
    const weekYmds = getBulkWeekDates().map(toYMD);
    const fallbackDate = bulkState.mode === "week" ? weekYmds[0] : bulkState.targetDate;

    const pickedRows = pickedIds.map(id => {
        const o = (window.allOrdersData || []).find(x => x.id === id);
        if (!o) return null;
        const orderDate = normFn(o.deployDate) || normFn(o.deadline);
        const rowDate = bulkState.mode === "week"
            ? (weekYmds.includes(orderDate) ? orderDate : fallbackDate)
            : bulkState.targetDate;

        return makeEmptyBulkRow({
            date: rowDate,
            timeSlot: "Linh hoạt",
            title: o.title || `Đơn #${o.code || ""}`,
            category: mapOrderCategoryToSchedule(o.category, o.title),
            priority: "Cao",
            unit: "Việc",
            linkedOrderCode: o.code || "",
            description: o.content ? stripHtmlToText(o.content).slice(0, 200) : ""
        });
    }).filter(Boolean);

    appendParsedOrPickedRows(pickedRows);
    document.getElementById("bulkOrderPickerPanel")?.classList.add("hidden");
    showToast("Đã thêm đơn vào bảng!", `Đã đưa ${pickedRows.length} đơn hàng vào bảng lập lịch.`, "assignment_add", "success");
}

export async function submitBulkScheduleTasks() {
    if (!canCreateOwn()) {
        showToast("Chỉ dành cho Creative", "Chỉ thành viên thuộc phòng Creative mới được thêm lịch làm việc.", "lock", "warning");
        return;
    }

    const validRows = bulkState.rows.filter(r => String(r.title || "").trim() !== "");
    if (validRows.length === 0) {
        showToast("Bảng chưa có việc", "Vui lòng nhập ít nhất 1 tên công việc trước khi lưu.", "warning", "warning");
        return;
    }

    const me = getCurrentUser();
    const canManage = canManageAll();
    const rawAssignee = canManage
        ? (document.getElementById("bulkAssignee")?.value || me.name)
        : canonicalName(me.name);
    const extraAssignees = canManage
        ? Array.from(document.querySelectorAll('input[name="bulkExtraAssignees"]:checked')).map(el => el.value).filter(Boolean)
        : [];
    const targetMembers = [...new Set([canonicalName(rawAssignee), ...extraAssignees.map(canonicalName)])].filter(Boolean);

    const defaultSource = document.getElementById("bulkDefaultSource")?.value || "Trong KH tháng";
    const approver = (document.getElementById("bulkApprover")?.value || "").trim();

    let repeatDates = [bulkState.targetDate];
    if (bulkState.mode === "day") {
        const extraDates = Array.from(document.querySelectorAll('input[name="bulkRepeatDate"]:checked')).map(el => el.value).filter(Boolean);
        repeatDates = [...new Set([bulkState.targetDate, ...extraDates])].sort();
    }

    const payloads = [];
    targetMembers.forEach(memberName => {
        const info = resolveMemberInfo(memberName);
        validRows.forEach(r => {
            const datesForRow = bulkState.mode === "week" ? [r.date || bulkState.weekAnchor] : repeatDates;
            const plannedHours = parseHours(r.plannedHours);
            const rowCat = r.category || "Hình ảnh AI";
            const rowComplexity = resolveTaskComplexity(r.complexity, plannedHours, rowCat);
            const rowPoints = getComplexityPoints(rowComplexity);
            const plannedQtyRaw = String(r.plannedQtyRaw || "").trim();
            const desc = String(r.description || "").trim();
            const urlMatch = desc.match(/https?:\/\/\S+/);

            datesForRow.forEach(dateYMD => {
                payloads.push({
                    date: dateYMD,
                    endDate: bulkState.mode === "week" ? normalizeEndDate(dateYMD, r.endDate) : "",
                    skipSunday: false,
                    weekday: getWeekdayLabel(dateYMD),
                    assignee: info.name,
                    assigneeId: info.empId,
                    department: info.dept,
                    approver,
                    title: String(r.title).trim(),
                    category: rowCat,
                    complexity: rowComplexity,
                    complexityPoints: rowPoints,
                    source: defaultSource,
                    timeSlot: parseTimeSlotInfo(r.timeSlot).normalized || String(r.timeSlot || "").trim() || "Linh hoạt",
                    deadline: "",
                    priority: r.priority || "Trung bình",
                    plannedHours,
                    plannedQtyRaw,
                    plannedQty: parseQty(plannedQtyRaw),
                    unit: r.unit || "Việc",
                    linkedOrderCode: String(r.linkedOrderCode || "").trim(),
                    description: desc,
                    resultLink: urlMatch ? urlMatch[0] : "",
                    status: "Chưa bắt đầu",
                    progress: 0,
                    actualHours: 0,
                    hoursDiff: round2(-plannedHours),
                    actualQtyRaw: "",
                    actualQty: 0,
                    completedDate: "",
                    approvalStatus: "Chưa duyệt",
                    blocker: "",
                    nextStep: "",
                    createdBy: me.name || info.name,
                    updatedBy: me.name || info.name,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
            });
        });
    });

    const submitBtn = document.getElementById("btnSubmitBulkTasks");
    if (submitBtn) submitBtn.disabled = true;

    try {
        for (let i = 0; i < payloads.length; i += 10) {
            const chunk = payloads.slice(i, i + 10);
            await Promise.all(chunk.map(p => addDoc(collection(db, "schedule_tasks"), p)));
        }

        showToast("Đã lưu hàng loạt!", `Đã tạo thành công ${payloads.length} công việc lên Lịch làm việc.`, "playlist_add_check", "success");
        if (window.logActivity) {
            window.logActivity("create", "Thêm hàng loạt lịch làm việc", `${me.name} vừa thêm ${payloads.length} công việc (${bulkState.mode === "week" ? "Theo Tuần" : "Theo Ngày"}).`);
        }
        bulkState.rows = [];
        closeBulkScheduleModal(true);
    } catch (err) {
        console.error("[ScheduleManager] Bulk save error:", err);
        showToast("Lỗi lưu hàng loạt", err.message || "Không thể ghi lên Firestore", "error", "error");
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

// ===== EVENT BINDINGS & GLOBAL EXPORTS =====

function bindScheduleUIEvents() {
    const filterIds = [
        "scheduleDeptFilter",
        "scheduleUserFilter",
        "scheduleCategoryFilter",
        "scheduleStatusFilter",
        "scheduleSourceFilter",
        "kpiScopeSelect"
    ];
    filterIds.forEach(id => {
        document.getElementById(id)?.addEventListener("change", () => {
            if (id === "scheduleDeptFilter") refreshScheduleFilters();
            if (id === "scheduleUserFilter") {
                const me = canonicalName(getCurrentUser().name);
                state.myTasksOnly = document.getElementById(id).value === me;
                updateMyTasksButtonUI();
            }
            renderReports();
        });
    });

    document.getElementById("scheduleSearchInput")?.addEventListener("input", () => renderReports());

    document.getElementById("btnScheduleMyTasks")?.addEventListener("click", () => {
        state.myTasksOnly = !state.myTasksOnly;
        const userEl = document.getElementById("scheduleUserFilter");
        const myName = canonicalName(getCurrentUser().name);
        if (userEl) {
            if (state.myTasksOnly && myName) {
                if (!Array.from(userEl.options).some(o => o.value === myName)) {
                    const opt = document.createElement("option");
                    opt.value = myName;
                    opt.textContent = myName;
                    userEl.appendChild(opt);
                }
                userEl.value = myName;
            } else {
                userEl.value = "all";
            }
        }
        updateMyTasksButtonUI();
        renderReports();
    });

    document.getElementById("btnResetScheduleFilters")?.addEventListener("click", () => {
        state.myTasksOnly = false;
        ["scheduleDeptFilter", "scheduleUserFilter", "scheduleCategoryFilter", "scheduleStatusFilter", "scheduleSourceFilter"].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = "all";
        });
        const searchEl = document.getElementById("scheduleSearchInput");
        if (searchEl) searchEl.value = "";
        updateMyTasksButtonUI();
        refreshScheduleFilters();
        renderReports();
    });

    // Bộ lọc thu gọn trên mobile
    document.getElementById("btnToggleMobileScheduleFilters")?.addEventListener("click", (e) => {
        const panel = document.getElementById("scheduleAdvancedFilters");
        if (!panel) return;
        const open = panel.classList.contains("hidden");
        panel.classList.toggle("hidden", !open);
        panel.classList.toggle("grid", open);
        e.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
    });

    // Single modal form controls
    document.getElementById("scheduleTaskForm")?.addEventListener("submit", (e) => saveScheduleTask(e, false));
    document.getElementById("btnSaveAndContinueTask")?.addEventListener("click", () => {
        const form = document.getElementById("scheduleTaskForm");
        if (form && !form.reportValidity()) return;
        saveScheduleTask(null, true);
    });
    document.getElementById("btnToggleSingleOrderPicker")?.addEventListener("click", () => {
        const box = document.getElementById("singleOrderPickerBox");
        if (!box) return;
        box.classList.toggle("hidden");
        if (!box.classList.contains("hidden")) renderSingleOrderPicker();
    });
    document.getElementById("singleOrderPickerList")?.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-single-order-id]");
        if (!btn) return;
        const order = (window.allOrdersData || []).find(o => o.id === btn.dataset.singleOrderId);
        if (!order) return;
        const normFn = window._normalizeDateToYMD || normalizeDateYMD;
        document.getElementById("taskTitle").value = order.title || `Đơn #${order.code || ""}`;
        document.getElementById("taskCategory").value = mapOrderCategoryToSchedule(order.category, order.title);
        document.getElementById("taskLinkedOrder").value = order.code || "";
        if (order.deadline) document.getElementById("taskDeadline").value = normFn(order.deadline);
        if (order.content && !document.getElementById("taskDescription").value) {
            document.getElementById("taskDescription").value = stripHtmlToText(order.content);
        }
        document.getElementById("singleOrderPickerBox")?.classList.add("hidden");
    });

    document.getElementById("taskDate")?.addEventListener("change", (e) => {
        const w = document.getElementById("taskWeekdayBadge");
        if (w) w.textContent = getWeekdayLabel(e.target.value);
        updateTaskMultiDayHint();
    });
    document.getElementById("taskEndDate")?.addEventListener("change", updateTaskMultiDayHint);
    document.getElementById("taskEndDate")?.addEventListener("input", updateTaskMultiDayHint);
    document.getElementById("taskSkipSunday")?.addEventListener("change", updateTaskMultiDayHint);
    document.getElementById("btnToggleDailySchedule")?.addEventListener("click", () => {
        const dates = getModalSpanDates();
        if (dates.length < 2) return;
        modalDailyState.enabled = !modalDailyState.enabled;
        if (modalDailyState.enabled) {
            const slotRaw = document.getElementById("taskTimeSlot")?.value || "";
            const mainHours = parseHours(document.getElementById("taskPlannedHours")?.value);
            const even = mainHours > 0 ? round2(mainHours / dates.length) : "";
            dates.forEach(ymd => {
                if (!modalDailyState.entries[ymd]) {
                    modalDailyState.entries[ymd] = { timeSlot: slotRaw, hours: even, hoursAuto: !even };
                }
            });
        }
        updateTaskMultiDayHint();
    });
    document.getElementById("btnResetDailyScheduleEven")?.addEventListener("click", () => {
        const dates = getModalSpanDates();
        if (dates.length < 2) return;
        const total = parseHours(document.getElementById("taskPlannedHours")?.value);
        const even = total > 0 ? round2(total / dates.length) : "";
        const slotVal = document.getElementById("taskTimeSlot")?.value || "";
        dates.forEach(ymd => {
            modalDailyState.entries[ymd] = { timeSlot: slotVal, hours: even, hoursAuto: !even };
        });
        updateTaskMultiDayHint();
    });
    const onDailyRowEdit = (e) => {
        const row = e.target.closest?.("[data-daily-ymd]");
        const field = e.target?.dataset?.dailyField;
        if (!row || !field) return;
        const ymd = row.dataset.dailyYmd;
        const entry = modalDailyState.entries[ymd] || (modalDailyState.entries[ymd] = { timeSlot: "", hours: "", hoursAuto: true });
        if (field === "timeSlot") {
            const { normalized, nextHours, nextAuto } = computeSlotSync(e.target.value, entry.hours, entry.hoursAuto);
            if (e.type === "change" && normalized && normalized !== e.target.value) e.target.value = normalized;
            entry.timeSlot = e.target.value;
            entry.hours = nextHours;
            entry.hoursAuto = nextAuto;
            const hrsInput = row.querySelector('input[data-daily-field="hours"]');
            if (hrsInput && String(hrsInput.value) !== String(nextHours)) hrsInput.value = nextHours;
        } else if (field === "hours") {
            entry.hours = e.target.value;
            entry.hoursAuto = e.target.value.trim() === "";
        }
        syncDailyScheduleTotals(getModalSpanDates());
    };
    const dailyListEl = document.getElementById("taskDailyScheduleList");
    dailyListEl?.addEventListener("input", onDailyRowEdit);
    dailyListEl?.addEventListener("change", onDailyRowEdit);
    document.getElementById("btnClearTaskEndDate")?.addEventListener("click", () => {
        const endEl = document.getElementById("taskEndDate");
        const skipEl = document.getElementById("taskSkipSunday");
        if (endEl) endEl.value = "";
        if (skipEl) skipEl.checked = false;
        updateTaskMultiDayHint();
    });
    document.getElementById("taskStatus")?.addEventListener("change", (e) => {
        const st = e.target.value;
        const pInput = document.getElementById("taskProgress");
        const pRange = document.getElementById("taskProgressRange");
        const compInput = document.getElementById("taskCompletedDate");
        if (st === "Hoàn thành") {
            if (pInput) pInput.value = 100;
            if (pRange) pRange.value = 100;
            if (compInput && !compInput.value) compInput.value = toYMD(new Date());
        } else if (st === "Chưa bắt đầu") {
            if (pInput) pInput.value = 0;
            if (pRange) pRange.value = 0;
        }
    });
    document.getElementById("taskProgressRange")?.addEventListener("input", (e) => {
        const pInput = document.getElementById("taskProgress");
        if (pInput) pInput.value = e.target.value;
    });
    document.getElementById("taskProgress")?.addEventListener("input", (e) => {
        const pRange = document.getElementById("taskProgressRange");
        if (pRange) pRange.value = e.target.value;
    });
    document.getElementById("taskComplexity")?.addEventListener("change", (e) => {
        e.target.dataset.auto = "0";
    });
    document.getElementById("taskCategory")?.addEventListener("change", syncSingleComplexityAuto);

    const singleSlotEl = document.getElementById("taskTimeSlot");
    const syncSingleTimeSlot = (e) => {
        if (modalDailyState.enabled) return;
        const plannedEl = document.getElementById("taskPlannedHours");
        if (!plannedEl) return;
        const { normalized, nextHours, nextAuto } = computeSlotSync(
            e.target.value,
            plannedEl.value,
            plannedEl.dataset.auto === "1"
        );
        if (e.type === "change" && normalized && normalized !== e.target.value) {
            e.target.value = normalized;
        }
        if (String(plannedEl.value) !== String(nextHours)) {
            plannedEl.value = nextHours;
        }
        plannedEl.dataset.auto = nextAuto ? "1" : "0";
        syncSingleComplexityAuto();
        updateTaskMultiDayHint();
        updateHoursDiffHint();
    };
    singleSlotEl?.addEventListener("input", syncSingleTimeSlot);
    singleSlotEl?.addEventListener("change", syncSingleTimeSlot);

    document.getElementById("taskPlannedHours")?.addEventListener("input", (e) => {
        e.target.dataset.auto = e.target.value.trim() === "" ? "1" : "0";
        syncSingleComplexityAuto();
        updateTaskMultiDayHint();
        updateHoursDiffHint();
    });
    document.getElementById("taskActualHours")?.addEventListener("input", updateHoursDiffHint);

    document.getElementById("btnDeferScheduleTask")?.addEventListener("click", () => {
        const box = document.getElementById("taskDeferBox");
        const dateEl = document.getElementById("taskDeferDate");
        const curDate = document.getElementById("taskDate")?.value || toYMD(new Date());
        if (dateEl && !dateEl.value) {
            const [y, m, d] = curDate.split("-").map(Number);
            dateEl.value = toYMD(new Date(y, m - 1, d + 1));
        }
        box?.classList.toggle("hidden");
    });
    document.getElementById("btnConfirmDeferTask")?.addEventListener("click", confirmDeferTask);
    document.getElementById("btnDeleteScheduleTask")?.addEventListener("click", deleteScheduleTask);
    document.getElementById("btnQuickCompleteTask")?.addEventListener("click", (e) => {
        const btn = e.currentTarget;
        const form = document.getElementById("scheduleTaskForm");
        if (form && !form.reportValidity()) return;
        const reopen = btn.dataset.mode === "reopen";
        const statusEl = document.getElementById("taskStatus");
        const progEl = document.getElementById("taskProgress");
        const rangeEl = document.getElementById("taskProgressRange");
        const compEl = document.getElementById("taskCompletedDate");
        if (reopen) {
            if (statusEl) statusEl.value = "Đang làm";
            if (progEl) progEl.value = 50;
            if (rangeEl) rangeEl.value = 50;
            if (compEl) compEl.value = "";
            saveScheduleTask(null, false);
            return;
        }

        const hoursEl = document.getElementById("taskActualHours");
        const qtyEl = document.getElementById("taskActualQty");
        const linkEl = document.getElementById("taskResultLink");
        const hadActuals = Boolean(
            String(hoursEl?.value || "").trim() && Number(hoursEl.value) > 0
            || String(qtyEl?.value || "").trim()
            || String(linkEl?.value || "").trim()
        );

        if (statusEl) statusEl.value = "Hoàn thành";
        if (progEl) progEl.value = 100;
        if (rangeEl) rangeEl.value = 100;
        if (compEl && !compEl.value) compEl.value = toYMD(new Date());

        if (!hadActuals && btn.dataset.reviewed !== "1") {
            const plannedHoursVal = document.getElementById("taskPlannedHours")?.value;
            const plannedQtyVal = document.getElementById("taskPlannedQty")?.value;
            if (hoursEl && !String(hoursEl.value).trim() && plannedHoursVal) hoursEl.value = plannedHoursVal;
            if (qtyEl && !String(qtyEl.value).trim() && plannedQtyVal) qtyEl.value = plannedQtyVal;
            updateHoursDiffHint();
            btn.dataset.reviewed = "1";
            const section = document.getElementById("taskActualSection");
            section?.classList.add("actual-section-highlight");
            section?.scrollIntoView({ behavior: "smooth", block: "center" });
            hoursEl?.focus();
            const lbl = document.getElementById("btnQuickCompleteTaskLabel");
            if (lbl) lbl.textContent = "Xác nhận Hoàn thành & Lưu";
            showToast("Kiểm tra Thực tế & Nghiệm thu", "Vui lòng xác nhận giờ, sản lượng thực tế và link minh chứng rồi bấm xác nhận.", "fact_check", "info");
            return;
        }
        saveScheduleTask(null, false);
    });

    // Actuals & Approval dialog controls
    document.getElementById("completeTaskForm")?.addEventListener("submit", submitCompleteTaskModal);
    document.getElementById("completeActualHours")?.addEventListener("input", () => {
        const dlg = document.getElementById("completeTaskDialog");
        updateCompleteHoursDiffHint(Number(dlg?.dataset.plannedHours || 0));
    });
    const completeDateHandler = () => {
        const dlg = document.getElementById("completeTaskDialog");
        updateCompleteDeadlineHint(dlg?.dataset.deadline || "");
    };
    document.getElementById("completeCompletedDate")?.addEventListener("input", completeDateHandler);
    document.getElementById("completeCompletedDate")?.addEventListener("change", completeDateHandler);
    document.getElementById("completeProgressRange")?.addEventListener("input", (e) => {
        const pInput = document.getElementById("completeProgress");
        if (pInput) pInput.value = e.target.value;
    });
    document.getElementById("completeProgress")?.addEventListener("input", (e) => {
        const pRange = document.getElementById("completeProgressRange");
        if (pRange) pRange.value = e.target.value;
    });
    document.getElementById("completeResultLink")?.addEventListener("input", updateCompleteLinkPreview);
    document.getElementById("completeResultLink")?.addEventListener("change", updateCompleteLinkPreview);
    document.getElementById("btnReopenFromComplete")?.addEventListener("click", reopenTaskFromCompleteModal);
    document.getElementById("btnSwitchToFullEdit")?.addEventListener("click", () => {
        const taskId = document.getElementById("completeTaskId")?.value;
        closeCompleteTaskModal();
        if (taskId) openScheduleTaskModal(taskId);
    });

    document.getElementById("scheduleExcelInput")?.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (file) handleScheduleExcelFile(file);
        e.target.value = "";
    });

    // Bulk modal controls & delegated table events (preserves focus + Vietnamese IME)
    document.getElementById("bulkAssignee")?.addEventListener("change", () => {
        renderBulkMultiAssign();
        renderBulkOrderPicker();
    });
    document.getElementById("bulkTargetDate")?.addEventListener("change", (e) => {
        bulkState.targetDate = e.target.value || toYMD(new Date());
        renderBulkRepeatAndWeekUI();
        updateBulkFooterSummary();
    });
    document.getElementById("bulkWeekAnchorDate")?.addEventListener("change", (e) => {
        bulkState.weekAnchor = e.target.value || toYMD(new Date());
        renderBulkRepeatAndWeekUI();
        renderBulkDraftTable();
    });
    document.getElementById("btnBulkThisWeek")?.addEventListener("click", () => {
        bulkState.weekAnchor = toYMD(new Date());
        const el = document.getElementById("bulkWeekAnchorDate");
        if (el) el.value = bulkState.weekAnchor;
        renderBulkRepeatAndWeekUI();
        renderBulkDraftTable();
    });
    document.getElementById("btnBulkNextWeek")?.addEventListener("click", () => {
        const now = new Date();
        now.setDate(now.getDate() + 7);
        bulkState.weekAnchor = toYMD(now);
        const el = document.getElementById("bulkWeekAnchorDate");
        if (el) el.value = bulkState.weekAnchor;
        renderBulkRepeatAndWeekUI();
        renderBulkDraftTable();
    });
    document.getElementById("bulkRepeatWeekdays")?.addEventListener("change", updateBulkFooterSummary);
    document.getElementById("bulkMultiAssignList")?.addEventListener("change", updateBulkFooterSummary);
    document.getElementById("bulkQuickWeekdayBtns")?.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-quick-day]");
        if (!btn) return;
        addBulkDraftRows(1, btn.dataset.quickDay);
        const rows = document.querySelectorAll('#bulkDraftBody input[data-field="title"]');
        rows[rows.length - 1]?.focus();
    });

    document.getElementById("btnToggleBulkOrderPicker")?.addEventListener("click", () => {
        const panel = document.getElementById("bulkOrderPickerPanel");
        if (!panel) return;
        panel.classList.toggle("hidden");
        if (!panel.classList.contains("hidden")) renderBulkOrderPicker();
    });
    document.getElementById("bulkOrderSearchInput")?.addEventListener("input", renderBulkOrderPicker);
    document.getElementById("bulkShowAllOrdersToggle")?.addEventListener("change", renderBulkOrderPicker);
    document.getElementById("btnInsertSelectedOrdersToBulk")?.addEventListener("click", insertSelectedOrdersToBulk);

    document.getElementById("btnToggleBulkPaste")?.addEventListener("click", () => {
        const panel = document.getElementById("bulkPastePanel");
        if (!panel) return;
        panel.classList.toggle("hidden");
        if (!panel.classList.contains("hidden")) document.getElementById("bulkPasteInput")?.focus();
    });
    document.getElementById("btnParseBulkPaste")?.addEventListener("click", parseBulkPasteText);
    document.getElementById("btnLoadPrevWeekTemplate")?.addEventListener("click", loadPrevWeekTemplate);

    const bulkBody = document.getElementById("bulkDraftBody");
    if (bulkBody) {
        const syncField = (e) => {
            const target = e.target;
            const field = target?.dataset?.field;
            const tr = target?.closest("tr[data-row-idx]");
            if (!field || !tr) return;
            const idx = Number(tr.dataset.rowIdx);
            const row = bulkState.rows[idx];
            if (!row) return;

            if (field === "complexity") {
                row.complexity = target.value;
                row.complexityAuto = false;
            } else if (field === "plannedHours") {
                row.plannedHours = target.value;
                row.hoursAuto = String(target.value).trim() === "";
                if (row.complexityAuto) {
                    row.complexity = inferComplexityFromHours(parseHours(row.plannedHours), row.category);
                    const cSel = tr.querySelector('select[data-field="complexity"]');
                    if (cSel) cSel.value = row.complexity;
                }
            } else if (field === "timeSlot") {
                const { normalized, nextHours, nextAuto } = computeSlotSync(
                    target.value,
                    row.plannedHours,
                    Boolean(row.hoursAuto)
                );
                if (e.type === "change" && normalized && normalized !== target.value) {
                    target.value = normalized;
                }
                row.timeSlot = target.value;
                row.plannedHours = nextHours;
                row.hoursAuto = nextAuto;
                const hrsInput = tr.querySelector('input[data-field="plannedHours"]');
                if (hrsInput && String(hrsInput.value) !== String(nextHours)) {
                    hrsInput.value = nextHours;
                }
                if (row.complexityAuto) {
                    row.complexity = inferComplexityFromHours(parseHours(nextHours), row.category);
                    const cSel = tr.querySelector('select[data-field="complexity"]');
                    if (cSel) cSel.value = row.complexity;
                }
            } else {
                row[field] = target.value;
                if (field === "date" || field === "endDate") {
                    if (row.endDate && row.endDate <= row.date) row.endDate = "";
                    const endInput = tr.querySelector('input[data-field="endDate"]');
                    if (endInput) {
                        endInput.min = row.date || "";
                        if (String(endInput.value) !== String(row.endDate || "")) endInput.value = row.endDate || "";
                    }
                }
                if (field === "category" && row.complexityAuto) {
                    row.complexity = inferComplexityFromHours(parseHours(row.plannedHours), row.category);
                    const cSel = tr.querySelector('select[data-field="complexity"]');
                    if (cSel) cSel.value = row.complexity;
                }
            }
            updateBulkFooterSummary();
        };
        bulkBody.addEventListener("input", syncField);
        bulkBody.addEventListener("change", syncField);

        bulkBody.addEventListener("keydown", (e) => {
            if (e.isComposing) return;
            if (e.key !== "Enter" || e.target?.dataset?.field !== "title") return;
            e.preventDefault();
            const tr = e.target.closest("tr[data-row-idx]");
            const idx = Number(tr?.dataset?.rowIdx ?? -1);
            const allTitleInputs = bulkBody.querySelectorAll('input[data-field="title"]');
            if (idx >= 0 && idx + 1 < allTitleInputs.length) {
                allTitleInputs[idx + 1].focus();
            } else {
                const prevDate = bulkState.rows[idx]?.date || "";
                addBulkDraftRows(1, prevDate);
                const updatedInputs = bulkBody.querySelectorAll('input[data-field="title"]');
                updatedInputs[updatedInputs.length - 1]?.focus();
            }
        });

        bulkBody.addEventListener("click", (e) => {
            const btn = e.target.closest("button[data-action]");
            if (!btn) return;
            const tr = btn.closest("tr[data-row-idx]");
            const idx = Number(tr?.dataset?.rowIdx ?? -1);
            if (idx < 0 || !bulkState.rows[idx]) return;

            if (btn.dataset.action === "duplicate") {
                const clone = { ...bulkState.rows[idx], uid: bulkState.nextUid++ };
                bulkState.rows.splice(idx + 1, 0, clone);
                renderBulkDraftTable();
            } else if (btn.dataset.action === "remove") {
                if (bulkState.rows.length <= 1) {
                    bulkState.rows = [makeEmptyBulkRow({ date: bulkState.rows[0].date })];
                } else {
                    bulkState.rows.splice(idx, 1);
                }
                renderBulkDraftTable();
            }
        });
    }
}

// ===== DRAG & DROP RESCHEDULING (Lịch Tuần & Lịch Tháng) =====

let scheduleLiveTimer = 0;

function announceScheduleDnd(msg) {
    let live = document.getElementById("scheduleDndLiveRegion");
    if (!live) {
        live = document.createElement("div");
        live.id = "scheduleDndLiveRegion";
        live.className = "sr-only";
        live.setAttribute("aria-live", "polite");
        live.setAttribute("aria-atomic", "true");
        document.body.appendChild(live);
    }
    if (scheduleLiveTimer) clearTimeout(scheduleLiveTimer);
    live.textContent = "";
    scheduleLiveTimer = setTimeout(() => {
        live.textContent = msg;
        scheduleLiveTimer = 0;
    }, 80);
}

function resortTasksInPlace() {
    state.tasks.sort((a, b) => {
        if (a.date !== b.date) return (a.date || "").localeCompare(b.date || "");
        return (a.timeSlot || "").localeCompare(b.timeSlot || "");
    });
}

function rerenderActiveScheduleViews() {
    if (state.currentView === "week") renderWeeklySchedule();
    else if (state.currentView === "month") renderMonthlyCalendar();
    else renderListSchedule();
    renderSummaryAndMemberMeasurement();
}

export async function moveScheduleTaskToDate(taskId, rawTargetYmd, rawTargetAssignee = null, rawSourceYmd = null) {
    const task = state.tasks.find(t => t.id === taskId);
    const targetYmd = normalizeDateYMD(rawTargetYmd);
    if (!task || !targetYmd) return false;
    if (!canEditTask(task)) {
        showToast("Từ chối", "Bạn không có quyền đổi lịch công việc của thành viên khác.", "block", "error");
        return false;
    }

    const canManage = canManageAll();
    const nextMemberInfo = (rawTargetAssignee && canManage) ? resolveMemberInfo(rawTargetAssignee) : null;
    const nextAssignee = nextMemberInfo ? nextMemberInfo.name : task.assignee;
    const assigneeChanged = Boolean(nextMemberInfo && canonicalName(nextAssignee) !== canonicalName(task.assignee));

    const anchorSourceYmd = normalizeDateYMD(rawSourceYmd) || task.date;
    const deltaDays = diffYmdDays(anchorSourceYmd, targetYmd);
    const shifted = deltaDays === 0
        ? { date: task.date, endDate: task.endDate || "" }
        : shiftTaskSpanDates(task, deltaDays);
    if (!shifted.date) return false;

    if (shifted.date === task.date && shifted.endDate === (task.endDate || "") && !assigneeChanged) return false;

    const nextDailySchedule = deltaDays === 0 ? (task.dailySchedule || null) : shiftTaskDailySchedule(task, shifted.date, shifted.endDate);
    const snapshot = {
        date: task.date,
        endDate: task.endDate || "",
        dailySchedule: task.dailySchedule ? JSON.parse(JSON.stringify(task.dailySchedule)) : null,
        weekday: task.weekday,
        assignee: task.assignee,
        assigneeId: task.assigneeId,
        department: task.department
    };

    // Optimistic UI update (0ms)
    task.date = shifted.date;
    task.endDate = shifted.endDate;
    task.dailySchedule = nextDailySchedule;
    task.weekday = getWeekdayLabel(shifted.date);
    if (assigneeChanged && nextMemberInfo) {
        task.assignee = nextMemberInfo.name;
        task.assigneeId = nextMemberInfo.empId || "";
        task.department = nextMemberInfo.dept || task.department || "";
    }
    resortTasksInPlace();
    rerenderActiveScheduleViews();

    const targetReadable = shifted.endDate
        ? formatTaskDateRange({ date: shifted.date, endDate: shifted.endDate, skipSunday: task.skipSunday })
        : `${getWeekdayLabel(shifted.date)} (${formatDisplayDate(shifted.date)})`;
    announceScheduleDnd(`Đã chuyển công việc ${task.title} sang ${targetReadable}`);

    const me = getCurrentUser();
    const updates = {
        date: shifted.date,
        endDate: shifted.endDate,
        dailySchedule: nextDailySchedule,
        weekday: getWeekdayLabel(shifted.date),
        updatedAt: serverTimestamp(),
        updatedBy: me.name || "Hệ thống"
    };
    if (assigneeChanged && nextMemberInfo) {
        updates.assignee = nextMemberInfo.name;
        updates.assigneeId = nextMemberInfo.empId || "";
        updates.department = nextMemberInfo.dept || task.department || "";
    }

    try {
        await updateDoc(doc(db, "schedule_tasks", taskId), updates);
        if (assigneeChanged) {
            showToast("Đã chuyển lịch & người làm", `"${task.title}" → ${nextAssignee} · ${targetReadable}`, "drive_file_move", "success");
        } else {
            showToast("Đã chuyển ngày", `"${task.title}" → ${targetReadable}`, "event_repeat", "success");
        }
        if (window.logActivity) {
            window.logActivity("update", "Kéo thả đổi ngày lịch làm việc", `${me.name || "Thành viên"} chuyển "${task.title}" sang ${targetReadable}${assigneeChanged ? ` (${nextAssignee})` : ""}`);
        }
        return true;
    } catch (err) {
        console.error("[ScheduleManager] Move task error:", err);
        task.date = snapshot.date;
        task.endDate = snapshot.endDate;
        task.dailySchedule = snapshot.dailySchedule;
        task.weekday = snapshot.weekday;
        task.assignee = snapshot.assignee;
        task.assigneeId = snapshot.assigneeId;
        task.department = snapshot.department;
        resortTasksInPlace();
        rerenderActiveScheduleViews();
        showToast("Lỗi chuyển ngày", err.message || "Không thể lưu lên Firestore, đã hoàn tác.", "error", "error");
        return false;
    }
}

let dndInitialized = false;

function initScheduleDragAndDrop() {
    if (dndInitialized) return;
    dndInitialized = true;

    let suppressClickUntil = 0;

    // Chặn sự kiện click phát sinh ngay sau khi thả chuột kéo thẻ để không tự mở popup sửa việc
    window.addEventListener("click", (e) => {
        if (performance.now() < suppressClickUntil) {
            e.stopPropagation();
            e.preventDefault();
        }
    }, true);

    const dnd = {
        pointerId: null,
        started: false,
        startX: 0,
        startY: 0,
        lastX: 0,
        lastY: 0,
        offsetX: 16,
        offsetY: 16,
        cardWidth: 190,
        cardEl: null,
        captureEl: null,
        taskId: "",
        orderId: "",
        sourceYmd: "",
        sourceAssignee: "",
        titleText: "",
        ghostEl: null,
        ghostSubEl: null,
        hoveredCell: null,
        scrollRaf: 0,
        lastTs: 0
    };

    // Highlight đồng bộ tất cả thẻ "Ngày k/N" của cùng một công việc dài ngày
    let activeChainTaskId = "";
    const clearChainHover = () => {
        if (!activeChainTaskId) return;
        activeChainTaskId = "";
        document.querySelectorAll(".is-chain-hover").forEach(el => el.classList.remove("is-chain-hover"));
    };
    const setChainHover = (chainTaskId) => {
        if (activeChainTaskId === chainTaskId) return;
        clearChainHover();
        if (!chainTaskId || dnd.started) return;
        activeChainTaskId = chainTaskId;
        const escId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(chainTaskId) : chainTaskId;
        document.querySelectorAll(`[data-schedule-task-id="${escId}"][data-multiday="1"]`).forEach(el => {
            el.classList.add("is-chain-hover");
        });
    };

    const setHoveredCell = (nextCell) => {
        if (dnd.hoveredCell === nextCell) return;
        if (dnd.hoveredCell) dnd.hoveredCell.classList.remove("is-drop-over");
        dnd.hoveredCell = nextCell || null;
        if (dnd.hoveredCell) {
            dnd.hoveredCell.classList.add("is-drop-over");
            if (dnd.ghostSubEl) {
                let lbl = dnd.hoveredCell.dataset.dropLabel || formatDisplayDate(dnd.hoveredCell.dataset.dropYmd || "");
                if (dnd.taskId) {
                    const dragTask = state.tasks.find(t => t.id === dnd.taskId);
                    if (dragTask?.endDate && dragTask.endDate > dragTask.date) {
                        const hoverYmd = dnd.hoveredCell.dataset.dropYmd || "";
                        const preview = shiftTaskSpanDates(dragTask, diffYmdDays(dnd.sourceYmd || dragTask.date, hoverYmd));
                        if (preview.date && preview.endDate) {
                            lbl = formatTaskDateRange({ date: preview.date, endDate: preview.endDate, skipSunday: dragTask.skipSunday }, false);
                        }
                    }
                }
                const targetOwner = dnd.hoveredCell.dataset.dropAssignee || "";
                const ownerChanged = targetOwner && dnd.sourceAssignee && canonicalName(targetOwner) !== canonicalName(dnd.sourceAssignee);
                dnd.ghostSubEl.textContent = `→ ${lbl}${ownerChanged ? ` · ${targetOwner}` : ""}`;
            }
        } else if (dnd.ghostSubEl) {
            dnd.ghostSubEl.textContent = "Kéo tới cột ngày muốn chuyển...";
        }
    };

    const resolveDropCellAtPoint = (clientX, clientY) => {
        const hit = document.elementFromPoint(clientX, clientY);
        if (!hit) return null;
        const cell = hit.closest(".schedule-drop-cell[data-drop-ymd]");
        if (!cell) return null;
        const targetYmd = cell.dataset.dropYmd || "";
        if (!targetYmd) return null;
        const targetAssignee = cell.dataset.dropAssignee || "";
        if (targetAssignee && dnd.sourceAssignee && canonicalName(targetAssignee) !== canonicalName(dnd.sourceAssignee)) {
            if (!canManageAll()) return null;
        }
        const sameDay = targetYmd === dnd.sourceYmd;
        const sameOwner = !targetAssignee || !dnd.sourceAssignee || canonicalName(targetAssignee) === canonicalName(dnd.sourceAssignee);
        if (sameDay && sameOwner) return null; // Skip no-op drop
        return cell;
    };

    const runAutoScroll = (ts) => {
        if (!dnd.started) { dnd.scrollRaf = 0; return; }
        const dt = dnd.lastTs ? Math.min((ts - dnd.lastTs) / 1000, 0.05) : 0.016;
        dnd.lastTs = ts;

        const edge = 64;
        const maxSpeed = 520; // px/s
        let scrolled = false;

        // Vertical window scroll
        if (dnd.lastY < edge) {
            const ratio = Math.min(1, (edge - dnd.lastY) / edge);
            window.scrollBy(0, -Math.round(maxSpeed * ratio * dt));
            scrolled = true;
        } else if (dnd.lastY > window.innerHeight - edge) {
            const ratio = Math.min(1, (dnd.lastY - (window.innerHeight - edge)) / edge);
            window.scrollBy(0, Math.round(maxSpeed * ratio * dt));
            scrolled = true;
        }

        // Horizontal container scroll (tablet / narrow laptop)
        const hWrap = document.getElementById("weeklyDesktopWrap");
        if (hWrap && hWrap.scrollWidth > hWrap.clientWidth + 4) {
            const rect = hWrap.getBoundingClientRect();
            if (dnd.lastX < rect.left + edge && hWrap.scrollLeft > 0) {
                const ratio = Math.min(1, (rect.left + edge - dnd.lastX) / edge);
                hWrap.scrollLeft -= Math.round(maxSpeed * ratio * dt);
                scrolled = true;
            } else if (dnd.lastX > rect.right - edge && hWrap.scrollLeft < hWrap.scrollWidth - hWrap.clientWidth) {
                const ratio = Math.min(1, (dnd.lastX - (rect.right - edge)) / edge);
                hWrap.scrollLeft += Math.round(maxSpeed * ratio * dt);
                scrolled = true;
            }
        }

        if (scrolled) {
            setHoveredCell(resolveDropCellAtPoint(dnd.lastX, dnd.lastY));
        }
        dnd.scrollRaf = requestAnimationFrame(runAutoScroll);
    };

    const cleanupDrag = () => {
        document.removeEventListener("pointermove", onPointerMove);
        document.removeEventListener("pointerup", onPointerUp);
        document.removeEventListener("pointercancel", onPointerCancel);
        document.removeEventListener("keydown", onDragKeyDown, true);

        if (dnd.scrollRaf) {
            cancelAnimationFrame(dnd.scrollRaf);
            dnd.scrollRaf = 0;
        }
        if (dnd.captureEl && dnd.pointerId !== null) {
            try {
                if (dnd.captureEl.hasPointerCapture(dnd.pointerId)) {
                    dnd.captureEl.releasePointerCapture(dnd.pointerId);
                }
            } catch (_) { /* ignore */ }
        }
        setHoveredCell(null);
        if (dnd.cardEl) dnd.cardEl.classList.remove("is-drag-source");
        if (dnd.ghostEl) dnd.ghostEl.remove();
        document.documentElement.classList.remove("is-schedule-dragging");

        dnd.pointerId = null;
        dnd.started = false;
        dnd.cardEl = null;
        dnd.captureEl = null;
        dnd.ghostEl = null;
        dnd.ghostSubEl = null;
        dnd.taskId = "";
        dnd.orderId = "";
        dnd.lastTs = 0;
    };

    const startVisualDrag = () => {
        clearChainHover();
        dnd.started = true;
        document.documentElement.classList.add("is-schedule-dragging");
        if (dnd.cardEl) dnd.cardEl.classList.add("is-drag-source");

        const ghost = document.createElement("div");
        ghost.className = "schedule-drag-ghost";
        ghost.style.setProperty("--ghost-w", `${Math.round(Math.min(Math.max(dnd.cardWidth, 168), 240))}px`);
        ghost.innerHTML = `
            <div class="flex items-start gap-1.5">
                <span class="material-symbols-outlined text-[15px] text-primary shrink-0 mt-0.5" aria-hidden="true">drag_indicator</span>
                <div class="min-w-0 flex-1">
                    <p class="text-[11px] font-bold leading-snug line-clamp-2">${escapeHtml(dnd.titleText)}</p>
                    <p class="schedule-ghost-sub text-[9.5px] font-extrabold text-primary mt-1 truncate">Kéo tới cột ngày muốn chuyển...</p>
                </div>
            </div>`;
        document.body.appendChild(ghost);
        dnd.ghostEl = ghost;
        dnd.ghostSubEl = ghost.querySelector(".schedule-ghost-sub");

        announceScheduleDnd(`Đang kéo ${dnd.titleText}. Di chuyển tới ngày mới rồi thả chuột, hoặc nhấn Escape để hủy.`);
        dnd.lastTs = 0;
        dnd.scrollRaf = requestAnimationFrame(runAutoScroll);
    };

    const onPointerMove = (e) => {
        if (e.pointerId !== dnd.pointerId) return;
        dnd.lastX = e.clientX;
        dnd.lastY = e.clientY;

        if (!dnd.started) {
            if (Math.hypot(e.clientX - dnd.startX, e.clientY - dnd.startY) < 6) return;
            startVisualDrag();
        }

        if (dnd.ghostEl) {
            const x = Math.round(e.clientX - dnd.offsetX);
            const y = Math.round(e.clientY - dnd.offsetY);
            dnd.ghostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        setHoveredCell(resolveDropCellAtPoint(e.clientX, e.clientY));
    };

    const onPointerUp = (e) => {
        if (e.pointerId !== dnd.pointerId) return;
        if (!dnd.started) {
            cleanupDrag();
            return;
        }
        suppressClickUntil = performance.now() + 180;
        const dropCell = dnd.hoveredCell || resolveDropCellAtPoint(e.clientX, e.clientY);
        const taskId = dnd.taskId;
        const orderId = dnd.orderId;
        const fallbackAssignee = dnd.sourceAssignee;
        const sourceYmd = dnd.sourceYmd;
        cleanupDrag();

        if (!dropCell) return;
        const targetYmd = dropCell.dataset.dropYmd || "";
        const targetAssignee = dropCell.dataset.dropAssignee || fallbackAssignee;
        if (!targetYmd) return;

        if (taskId) {
            moveScheduleTaskToDate(taskId, targetYmd, targetAssignee, sourceYmd);
        } else if (orderId) {
            openScheduleFromOrder(orderId, targetYmd, targetAssignee);
        }
    };

    const onPointerCancel = (e) => {
        if (e.pointerId !== dnd.pointerId) return;
        if (dnd.started) {
            suppressClickUntil = performance.now() + 120;
            announceScheduleDnd("Đã hủy kéo thả công việc.");
        }
        cleanupDrag();
    };

    const onDragKeyDown = (e) => {
        if (e.key === "Escape" && dnd.pointerId !== null) {
            if (dnd.started) {
                e.preventDefault();
                e.stopPropagation();
                suppressClickUntil = performance.now() + 120;
                announceScheduleDnd("Đã hủy kéo thả công việc.");
            }
            cleanupDrag();
        }
    };

    const onContainerPointerDown = (e) => {
        if (!e.isPrimary || dnd.pointerId !== null) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;

        const handleEl = e.target.closest("[data-drag-handle]");
        if (!handleEl) {
            // Trên màn cảm ứng: chỉ kéo qua nút tay nắm để không cản trở thao tác vuốt cuộn trang
            if (e.pointerType === "touch") return;
            // Không bắt sự kiện kéo khi nhấn vào các nút thao tác con (tick hoàn thành, mã đơn, link...)
            if (e.target.closest("button, a, input, select, textarea, label")) return;
        }

        const cardEl = e.target.closest(".schedule-draggable-card");
        if (!cardEl) return;

        const taskId = cardEl.dataset.dragTaskId || "";
        const orderId = cardEl.dataset.dragOrderId || "";
        if (!taskId && !orderId) return;

        let titleText = "";
        if (taskId) {
            const task = state.tasks.find(t => t.id === taskId);
            if (!task || !canEditTask(task)) return;
            titleText = task.title || "Công việc";
        } else if (orderId) {
            const order = (window.allOrdersData || []).find(o => o.id === orderId);
            if (!order) return;
            titleText = `Đơn #${order.code || ""} · ${order.title || ""}`;
        }

        const rect = cardEl.getBoundingClientRect();
        dnd.pointerId = e.pointerId;
        dnd.started = false;
        dnd.startX = e.clientX;
        dnd.startY = e.clientY;
        dnd.lastX = e.clientX;
        dnd.lastY = e.clientY;
        dnd.cardWidth = rect.width || 190;
        dnd.offsetX = Math.min(Math.max(e.clientX - rect.left, 14), Math.min(dnd.cardWidth - 14, 180));
        dnd.offsetY = Math.min(Math.max(e.clientY - rect.top, 10), 28);
        dnd.cardEl = cardEl;
        dnd.captureEl = handleEl || null;
        dnd.taskId = taskId;
        dnd.orderId = orderId;
        dnd.sourceYmd = cardEl.dataset.dragSourceYmd || "";
        dnd.sourceAssignee = cardEl.dataset.dragAssignee || "";
        dnd.titleText = titleText;

        if (handleEl) {
            try { handleEl.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }

        document.addEventListener("pointermove", onPointerMove);
        document.addEventListener("pointerup", onPointerUp);
        document.addEventListener("pointercancel", onPointerCancel);
        document.addEventListener("keydown", onDragKeyDown, true);
    };

    // Hỗ trợ bàn phím trợ năng: nhấn Alt + Mũi tên Trái/Phải trên thẻ hoặc nút kéo để lùi/tiến 1 ngày
    const onContainerKeyDown = async (e) => {
        if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        const cardEl = e.target.closest(".schedule-draggable-card[data-drag-task-id]");
        if (!cardEl) return;
        const taskId = cardEl.dataset.dragTaskId;
        const task = state.tasks.find(t => t.id === taskId);
        if (!task || !canEditTask(task)) return;

        e.preventDefault();
        const delta = e.key === "ArrowLeft" ? -1 : 1;
        const keySourceYmd = cardEl.dataset.dragSourceYmd || task.date;
        const nextYmd = shiftYmdByDays(keySourceYmd, delta);
        if (!nextYmd) return;

        await moveScheduleTaskToDate(taskId, nextYmd, null, keySourceYmd);
        requestAnimationFrame(() => {
            const escId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(taskId) : taskId;
            const movedHandle = document.querySelector(`.schedule-draggable-card[data-drag-task-id="${escId}"][data-schedule-task-ymd="${nextYmd}"] [data-drag-handle]`)
                || document.querySelector(`.schedule-draggable-card[data-drag-task-id="${escId}"] [data-drag-handle]`);
            movedHandle?.focus({ preventScroll: true });
        });
    };

    ["unscheduledOrdersInbox", "weeklyScheduleContainer", "monthlyCalendarContainer"].forEach(id => {
        const container = document.getElementById(id);
        if (!container) return;
        container.addEventListener("pointerdown", onContainerPointerDown);
        container.addEventListener("keydown", onContainerKeyDown);
        if (id !== "unscheduledOrdersInbox") {
            container.addEventListener("pointerover", (e) => {
                if (dnd.started) return;
                const chainEl = e.target.closest?.('[data-schedule-task-id][data-multiday="1"]');
                if (chainEl) setChainHover(chainEl.dataset.scheduleTaskId || "");
                else clearChainHover();
            });
            container.addEventListener("pointerleave", clearChainHover);
        }
    });
}

function updateMyTasksButtonUI() {
    const btn = document.getElementById("btnScheduleMyTasks");
    if (!btn) return;
    btn.classList.toggle("bg-primary", state.myTasksOnly);
    btn.classList.toggle("text-white", state.myTasksOnly);
    btn.classList.toggle("border-primary", state.myTasksOnly);
    btn.classList.toggle("bg-white", !state.myTasksOnly);
    btn.classList.toggle("text-slate-600", !state.myTasksOnly);
}

// Register globals for HTML onclick attributes & cross-module callbacks
window.switchScheduleView = switchScheduleView;
window.renderWeeklySchedule = renderWeeklySchedule;
window.renderMonthlyCalendar = renderMonthlyCalendar;
window.renderListSchedule = renderListSchedule;
window.renderCategoryStats = renderCategoryStats;
window.renderReports = renderReports;
window.renderUnscheduledOrdersInbox = renderUnscheduledOrdersInbox;
window.toggleUnscheduledInbox = toggleUnscheduledInbox;
window.isCurrentUserCreativeOrAdmin = isCurrentUserCreativeOrAdmin;
window.returnToScheduleFromOrder = returnToScheduleFromOrder;
window.clearScheduleReturnContext = clearScheduleReturnContext;
window.jumpToOrderFromSchedule = jumpToOrderFromSchedule;
window.changeWeek = changeWeek;
window.changeMonth = changeMonth;
window.navigateSchedulePeriod = navigateSchedulePeriod;
window.setScheduleDensity = setScheduleDensity;
window.toggleScheduleMemberCollapse = toggleScheduleMemberCollapse;
window.toggleScheduleDayExpand = toggleScheduleDayExpand;
window.moveScheduleTaskToDate = moveScheduleTaskToDate;
window.selectMobileWeekDay = selectMobileWeekDay;
window.selectMobileMonthDay = selectMobileMonthDay;
window.refreshScheduleFilters = refreshScheduleFilters;
window.openScheduleTaskModal = openScheduleTaskModal;
window.closeScheduleTaskModal = closeScheduleTaskModal;
window.openBulkScheduleModal = openBulkScheduleModal;
window.closeBulkScheduleModal = closeBulkScheduleModal;
window.setBulkScheduleMode = setBulkScheduleMode;
window.addBulkDraftRows = addBulkDraftRows;
window.resetBulkDraftRows = resetBulkDraftRows;
window.submitBulkScheduleTasks = submitBulkScheduleTasks;
window.openMemberScorecard = openMemberScorecard;
window.closeMemberScorecard = closeMemberScorecard;
window.quickCycleTaskStatus = quickCycleTaskStatus;
window.toggleTaskComplete = toggleTaskComplete;
window.openCompleteTaskModal = openCompleteTaskModal;
window.closeCompleteTaskModal = closeCompleteTaskModal;
window.inlineUpdateTaskField = inlineUpdateTaskField;
window.jumpToOrderByCode = jumpToOrderByCode;
window.openScheduleFromOrder = openScheduleFromOrder;
window.exportScheduleExcel = exportScheduleExcel;
window.triggerScheduleExcelImport = triggerScheduleExcelImport;

function initScheduleManager() {
    initNativeDialogs();
    bindScheduleUIEvents();
    initScheduleDragAndDrop();
    syncTopNavHeightVar();
    updateDensityButtonsUI();
    updateMobileFilterBadge();
    let resizeRaf = 0;
    window.addEventListener("resize", () => {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; syncTopNavHeightVar(); });
    }, { passive: true });
    // Đổi giữa desktop/mobile (xoay máy, đổi kích thước): dựng lại giao diện phù hợp
    const viewportMq = window.matchMedia(DESKTOP_MQ);
    const onViewportChange = () => {
        syncTopNavHeightVar();
        if (window.currentPage !== "reports" || !canViewSchedule()) return;
        if (state.currentView === "week") renderWeeklySchedule();
        else if (state.currentView === "month") renderMonthlyCalendar();
    };
    if (viewportMq.addEventListener) viewportMq.addEventListener("change", onViewportChange);
    else if (viewportMq.addListener) viewportMq.addListener(onViewportChange);
    startTasksListener();
    if (canViewSchedule() && window.currentPage === "reports") {
        renderReports();
    }
    if (window._pendingScheduleAction) {
        const pending = window._pendingScheduleAction;
        window._pendingScheduleAction = null;
        if (pending.type === "bulk") {
            openBulkScheduleModal(pending.opts || {});
        } else if (pending.type === "single") {
            openScheduleTaskModal(pending.taskId ?? null, pending.prefill || {});
        }
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initScheduleManager);
} else {
    initScheduleManager();
}
