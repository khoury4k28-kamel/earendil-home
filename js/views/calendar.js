// Calendar: meetings, tasks with a due date, project due dates and the
// company's dates, on one calendar. A person sees three: their own, their
// team's and the company's, as a month, a week or a list. Anyone adds to their
// own; a team's lead adds to the team's; the company's leads add to the company's. A meeting's time is kept as
// one exact moment, so each person sees it on their own clock.

import { h, avatar, toast, refresh, openDialog, kv, parseDate, plural } from "../ui.js";
import { state, byId, create, update, remove, askMeeting, personName, connectFiles } from "../store.js";
import { outlookOn, outlookStatus, loadOutlook, suggestions, dismiss } from "../outlook.js";
import { openForm } from "../form.js";
import { fieldsFor } from "../schema.js";
import { editRecord, openPerson, openContact } from "../detail.js";
import { workOf, isOn, isSub } from "../work.js";
import { deviceZone } from "../places.js";
import { teamsOf, teamByKey, leadsTeam, companyLeads, isCompanyLead } from "../structure.js";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const KINDS = [["meeting", "Meetings"], ["task", "Tasks"], ["date", "Dates"]];

// ---------- days ----------
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
const today = () => iso(new Date());
const clock = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
const mins = (d) => d.getHours() * 60 + d.getMinutes();
const short = (d) => `${DAYS[(d.getDay() + 6) % 7]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
const zoneCity = (tz) => String(tz || "").split("/").pop().replace(/_/g, " ");

// ---------- what this browser remembers: the view, whose calendar, the kinds shown ----------
const saved = (() => { try { return JSON.parse(localStorage.getItem("calendar") || "{}"); } catch { return {}; } })();
let view = ["month", "week", "list"].includes(saved.view) ? saved.view : (window.innerWidth < 760 ? "list" : "month");
let scope = saved.scope || null;            // "mine" | "team:<key>" | "company"; null until chosen
let hidden = new Set(saved.hidden || []);
let cursor = new Date();                     // a day inside the month or week on screen
const keep = () => { try { localStorage.setItem("calendar", JSON.stringify({ view, scope, hidden: [...hidden] })); } catch { /* storage may be blocked */ } };

// Which calendar is showing: the viewer's own, one of their teams', or the
// company's. It opens on their own; someone the hub can't place sees the company's.
function who() {
  const me = state.me.id;
  const [kind, key] = String(scope || "").split(/:(.*)/s);
  if (me && kind === "team") { const t = teamsOf(me).find((x) => x.key === key); if (t) return { kind, key, team: t }; }
  if (kind === "company" || !me) return { kind: "company" };
  return { kind: "mine" };
}
// Which calendar a meeting was put on.
const placeOf = (m) => (m.company_wide ? "company" : m.team_id ? "team" : "mine");
const canAddTo = (w) => Boolean(state.me.id && (w.kind === "mine" || (w.kind === "team" && w.team.lead === state.me.id) || (w.kind === "company" && isCompanyLead(state.me.id))));
// A meeting is changed by whoever set it up, or by the lead of the calendar it is on.
const canEdit = (m) => { const me = state.me.id; const on = placeOf(m);
  return Boolean(me && (m.owner_id === me || (on === "company" && isCompanyLead(me)) || (on === "team" && leadsTeam(me, m.team_id)))); };
// A meeting on a person's own calendar is private (they and the people in it
// see it) or public: the whole company sees it and anyone may ask to join.
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";
const isPublic = (m) => Boolean(state.meetingsOpen && m.open && placeOf(m) === "mine");
const inIt = (m, id = state.me.id) => Boolean(id && (m.owner_id === id || (m.people_ids || []).includes(id)));
// Someone looking at a public meeting they are not in sees when and where,
// not the call link or the notes, until whoever set it up lets them in.
const guest = (m) => isPublic(m) && !inIt(m);
const asked = (m) => Boolean(state.me.id && (m.asked || (m.asks || []).includes(state.me.id)));
const askers = (m) => (isPublic(m) && canEdit(m) ? (m.asks || []).map((x) => byId("people", x)).filter(Boolean) : []);
// Can the viewer add a meeting to the calendar showing?
const adding = () => meetingsReady() && canAddTo(who());
const leadNames = (w) => (w.kind === "team" ? [byId("people", w.team.lead)?.name] : companyLeads().map((p) => p.name)).filter(Boolean);

// ---------- meetings ----------
export const meetingsReady = () => state.meetingsReady;
const startOf = (m) => (m.starts_at ? new Date(m.starts_at) : null);
const endOf = (m) => { const s = startOf(m); const e = m.ends_at ? new Date(m.ends_at) : null; return s && (e && e > s ? e : new Date(s.getTime() + 60 * 60000)); };
// The day a meeting falls on for this viewer: a timed one by their own clock.
const dayOf = (m) => (startOf(m) ? iso(startOf(m)) : m.day);

// ---------- meetings that repeat every week ----------
// A weekly meeting keeps its first occurrence and the time zone it was set in,
// so "Monday at noon" stays at noon there when the clocks change. Each
// occurrence is the same meeting on a later day.
function wallParts(date, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(date).map((x) => [x.type, +x.value]));
  return { y: parts.year, mo: parts.month, d: parts.day, h: parts.hour, mi: parts.minute };
}
// The exact moment a clock in that zone reads this day and time.
function zoned(y, mo, d, h, mi, tz) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) { const p = wallParts(new Date(t), tz); t += want - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi); }
  return new Date(t);
}
const safeZone = (tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return deviceZone() || "UTC"; } };
// The meeting as it falls on each day between two days: itself if it doesn't repeat.
function occurrences(m, from, to) {
  if (m.repeat !== "weekly") return [m];
  const s = startOf(m);
  const out = [];
  if (!s) {
    for (let d = parseDate(m.day); d && iso(d) <= to && out.length < 200; d = addDays(d, 7)) if (iso(d) >= from) out.push({ ...m, day: iso(d), series: m });
    return out;
  }
  const tz = safeZone(m.tz);
  const w = wallParts(s, tz);
  const length = endOf(m) - s;
  // Start near the window, not at the first occurrence, so an old series stays quick.
  const skip = Math.max(0, Math.floor((parseDate(from) - s) / (7 * 864e5)) - 1);
  for (let k = skip; k < skip + 200; k++) {
    const day = new Date(Date.UTC(w.y, w.mo - 1, w.d + 7 * k));
    const at = zoned(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), w.h, w.mi, tz);
    if (iso(at) > to) break;
    if (iso(at) >= from) out.push({ ...m, day: iso(at), starts_at: at.toISOString(), ends_at: new Date(at.getTime() + length).toISOString(), series: m });
  }
  return out;
}

// Is this meeting on a person's own calendar: they are in it, they set it up,
// it is one of their teams', or it is the company's.
export function meetingFor(m, personId) {
  if (!byId("people", personId)) return false;
  const on = placeOf(m);
  if (on === "company") return true;
  if (on === "team") return teamsOf(personId).some((t) => t.key === m.team_id);
  return m.owner_id === personId || (m.people_ids || []).includes(personId);
}
export const meetingsOn = (day, personId) => state.meetings.filter((m) => (personId ? meetingFor(m, personId) : placeOf(m) === "company"))
  .flatMap((m) => occurrences(m, iso(addDays(parseDate(day), -1)), iso(addDays(parseDate(day), 1)))).filter((m) => dayOf(m) === day)
  .sort((a, b) => (a.starts_at || "").localeCompare(b.starts_at || ""));

// ---------- everything on the calendar, in one shape ----------
function entries() {
  const w = who();
  const me = state.me.id;
  const members = w.kind === "team" ? new Set(w.team.members) : null;
  // Is something that belongs to these people on the calendar showing?
  const has = (ids) => (w.kind === "mine" ? ids.includes(me) : w.kind === "team" ? ids.some((id) => members.has(id)) : false);
  const myTeamKeys = new Set(teamsOf(me).map((t) => t.key));
  const out = [];
  // Repeating meetings are laid out from a little before what is on screen to a few months on.
  const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const from = iso(addDays(new Date(Math.min(monthStart, new Date())), -8));
  const to = iso(addDays(new Date(Math.max(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0), new Date())), 100));
  for (const series of state.meetings) {
    const on = placeOf(series);
    if (!(on === "company" || (w.kind === "mine" && meetingFor(series, me)) || (w.kind === "team" && on === "team" && series.team_id === w.key) || (w.kind === "company" && isPublic(series)))) continue;
    for (const m of occurrences(series, from, to)) {
      const day = dayOf(m);
      if (!day) continue;
      const s = startOf(m);
      // One occurrence of a weekly meeting can't be moved by itself: the series is edited.
      out.push({ key: "m:" + m.id + ":" + day, kind: "meeting", day, title: m.title, rec: m, start: s, end: endOf(m), sort: s ? pad(s.getHours()) + pad(s.getMinutes()) : "0000", fixed: !canEdit(series) || Boolean(m.series), flag: guest(series) ? "guest" : null,
        open: () => openMeeting(series.id, m), move: (to) => moveMeeting(series, to) });
    }
  }
  for (const t of state.tasks) {
    const work = workOf(t);
    const dated = Boolean(parseDate(t.due));
    if (!dated && (t.status === "done" || isSub(t))) continue;
    // A task with no owner follows its project to whoever is on it. The
    // company's calendar carries only the tasks marked company-wide.
    const on = w.kind === "company" ? Boolean(t.company_wide)
      : t.owner_id ? has([t.owner_id])
      : (w.kind === "team" && t.team_id === w.key) || Boolean(work && has([work.rec.owner_id, ...(work.rec.people_ids || [])].filter(Boolean)));
    if (!on) continue;
    out.push({ key: "t:" + t.id, kind: "task", day: dated ? t.due.slice(0, 10) : "", title: t.title, rec: t, done: t.status === "done", sort: "9", sub: work?.name || "", work,
      open: () => (work ? (location.hash = `work/${work.kind}:${work.id}`) : editRecord("tasks", t)),
      move: (to) => moveDue("tasks", t, "due", to) });
  }
  for (const p of state.projects) {
    if (!parseDate(p.due) || p.status === "done" || !has([p.owner_id, ...(p.people_ids || [])].filter(Boolean))) continue;
    out.push({ key: "p:" + p.id, kind: "date", flag: "due", day: p.due.slice(0, 10), title: p.name + " due", rec: p, sort: "8",
      open: () => { location.hash = `work/project:${p.id}`; }, move: (to) => moveDue("projects", p, "due", to) });
  }
  for (const m of state.milestones) {
    if (!parseDate(m.date) || (m.team_id && !((w.kind === "team" && m.team_id === w.key) || (w.kind === "mine" && myTeamKeys.has(m.team_id))))) continue;
    out.push({ key: "d:" + m.id, kind: "date", flag: m.kind === "external" ? "outside" : "ours", day: m.date.slice(0, 10), title: m.title, rec: m, done: m.status === "done", sort: "7",
      open: () => editRecord("milestones", m), move: (to) => moveDue("milestones", m, "date", to, { date_label: null }) });
  }
  return out.filter((e) => !hidden.has(e.kind)).sort((a, b) => a.day.localeCompare(b.day) || a.sort.localeCompare(b.sort) || a.title.localeCompare(b.title));
}
const byDay = (list) => { const map = new Map(); for (const e of list) if (e.day) (map.get(e.day) || map.set(e.day, []).get(e.day)).push(e); return map; };

// ---------- moving things to another day, with a way back ----------
function moveDue(table, rec, field, to, extra = {}) {
  const before = { [field]: rec[field] ?? null, ...Object.fromEntries(Object.keys(extra).map((k) => [k, rec[k] ?? null])) };
  update(table, rec.id, { [field]: to, ...extra });
  toast(to ? `${before[field] ? "Moved to" : "Due"} ${short(parseDate(to))}.` : "Date taken off.", ["Undo", () => update(table, rec.id, before)]);
}
function moveMeeting(m, to) {
  const before = { day: m.day, starts_at: m.starts_at || null, ends_at: m.ends_at || null };
  const s = startOf(m);
  const d = parseDate(to);
  let patch = { day: to };
  if (s) {
    const ns = new Date(d.getFullYear(), d.getMonth(), d.getDate(), s.getHours(), s.getMinutes());
    patch = { day: to, starts_at: ns.toISOString(), ends_at: new Date(ns.getTime() + (endOf(m) - s)).toISOString() };
  }
  update("meetings", m.id, patch);
  toast(`${m.title} moved to ${short(d)}.`, ["Undo", () => update("meetings", m.id, before)]);
}
let dragged = null;
const draggable = (e) => (e.fixed ? {} : { draggable: "true", ondragstart: (ev) => { dragged = e; ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", e.title); },
  ondragend: () => { dragged = null; document.querySelectorAll(".cal--over").forEach((el) => el.classList.remove("cal--over")); } });
const dropDay = (day) => ({
  ondragover: (ev) => { if (dragged && (day || dragged.kind === "task")) { ev.preventDefault(); ev.currentTarget.classList.add("cal--over"); } },
  ondragleave: (ev) => { if (!ev.currentTarget.contains(ev.relatedTarget)) ev.currentTarget.classList.remove("cal--over"); },
  ondrop: (ev) => { ev.preventDefault(); ev.currentTarget.classList.remove("cal--over"); const e = dragged; dragged = null; if (e && e.day !== day && (day || e.kind === "task")) e.move(day || null); },
});

// ---------- add / edit a meeting ----------
// The form asks for a day and, if it has one, a start and an end on the
// person's own clock. Those become one exact moment.
function fromForm(v) {
  const { date, from, to, belongs, on, repeat, sees, ...rest } = v;
  const d = parseDate(date);
  const at = (hhmm) => { const [hh, mm] = hhmm.split(":").map(Number); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm); };
  const s = from ? at(from) : null;
  let e = s && to ? at(to) : null;
  if (s && e && e <= s) e = addDays(e, 1);   // ends after midnight
  const [kind, id] = String(belongs || "").split(/:(.*)/s);
  const open = on === "mine" && sees === "public";
  return { ...rest, ...(state.meetingsOpen ? { open, ...(open ? {} : { asks: [] }) } : {}), repeat: repeat || null, company_wide: on === "company", team_id: on === "company" || on === "mine" ? null : on, day: date, starts_at: s ? s.toISOString() : null, ends_at: s ? (e || new Date(s.getTime() + 60 * 60000)).toISOString() : null,
    deal_id: kind === "deal" ? id : null, project_id: kind === "project" ? id : null };
}
export function editMeeting(meeting, defaults = {}) {
  if (!meetingsReady()) { toast("Meetings switch on once the database has their table."); return; }
  if (meeting ? !canEdit(meeting) : !state.me.id) { toast(meeting ? "Only whoever set this up, or that calendar's lead, can change it." : "The hub doesn't know who you are yet. Pick yourself on Home first."); return; }
  const me = state.me.id;
  // The calendars this person may put a meeting on.
  const calendars = [{ value: "mine", label: "My calendar" },
    ...teamsOf(me).filter((t) => t.lead === me).map((t) => ({ value: t.key, label: `${t.name} (everyone on the team sees it)` })),
    ...(isCompanyLead(me) ? [{ value: "company", label: "Company (everyone sees it)" }] : [])];
  const w = who();
  const here = canAddTo(w) ? (w.kind === "team" ? w.key : w.kind) : "mine";
  const at = meeting ? (placeOf(meeting) === "team" ? meeting.team_id : placeOf(meeting)) : defaults.on || here;
  // A meeting already on a calendar this person doesn't lead keeps its place.
  if (!calendars.some((c) => c.value === at)) calendars.push({ value: at, label: at === "company" ? "Company" : teamByKey(at)?.name || "Team" });
  const base = meeting || { people_ids: at === "mine" && me ? [me] : [], contact_ids: [], ...defaults };
  const s = startOf(base), e = s && endOf(base);
  const record = { ...base, on: at, calendars, canOpen: state.meetingsOpen, sees: base.open ? "public" : "private", date: base.date || (meeting ? dayOf(base) : base.day) || today(), from: base.from || (s ? `${pad(s.getHours())}:${pad(s.getMinutes())}` : ""),
    to: base.to || (e ? `${pad(e.getHours())}:${pad(e.getMinutes())}` : ""), belongs: base.deal_id ? "deal:" + base.deal_id : base.project_id ? "project:" + base.project_id : "" };
  openForm({
    title: meeting ? "Edit meeting" : "Add meeting",
    fields: fieldsFor("meetings", record),
    record,
    saveLabel: meeting ? "Save" : "Add meeting",
    onSave: async (raw) => {
      const values = fromForm(raw);
      // A weekly meeting holds its time in the zone it was first set in.
      values.tz = values.repeat ? meeting?.tz || deviceZone() || null : null;
      if (meeting) return update("meetings", meeting.id, values);
      // A meeting brought in from Outlook keeps Outlook's id for it.
      const row = await create("meetings", { owner_id: me, ...values, ...(defaults.keep || {}) });
      // Show the calendar it went on, at its day.
      if (row) { scope = row.company_wide ? "company" : row.team_id ? "team:" + row.team_id : "mine"; keep(); cursor = parseDate(dayOf(row)); refresh(); }
      return row;
    },
    onDelete: meeting ? async () => {
      const copy = { ...meeting };
      await remove("meetings", meeting.id);
      toast(meeting.repeat ? "Weekly meeting deleted, every week of it." : "Meeting deleted.", ["Undo", () => create("meetings", copy)]);
    } : null,
  });
}

// When a meeting is, in words: "Tue 1 Dec · 9:30–10:15", or "all day".
function whenText(m) {
  const s = startOf(m);
  if (!s) return `${short(parseDate(m.day))} · all day`;
  return `${short(s)} · ${clock(s)}–${clock(endOf(m))}`;
}
// The same moment on a teammate's clock, where the hub knows their time zone
// and it differs from this device's.
function theirTime(m, p) {
  const s = startOf(m);
  if (!s || !p.tz || p.tz === deviceZone()) return "";
  try { return `${new Intl.DateTimeFormat("en-GB", { timeZone: p.tz, hour: "numeric", minute: "2-digit" }).format(s)} in ${zoneCity(p.tz)}`; } catch { return ""; }
}
const safeLink = (url) => (/^https:\/\//i.test(String(url || "")) ? url : null);
const isTeams = (url) => /^https:\/\/([a-z0-9-]+\.)*teams\.(microsoft|live)\.com\//i.test(String(url || ""));
// The button that opens a meeting's call, wherever the meeting shows.
const joinBtn = (m, cls = "cal-join", long = false) => {
  const link = !guest(m) && safeLink(m.link);
  return link && h("a", { class: cls, href: link, target: "_blank", rel: "noopener noreferrer", title: isTeams(link) ? "Open the meeting in Microsoft Teams" : "Open the call",
    onclick: (ev) => ev.stopPropagation() }, long && isTeams(link) ? "Join on Teams" : "Join");
};

// Whoever set a public meeting up says yes or no to someone who asked to join.
function answer(m, p, yes) {
  const before = { people_ids: m.people_ids || [], asks: m.asks || [] };
  const asks = before.asks.filter((x) => x !== p.id);
  update("meetings", m.id, yes ? { people_ids: [...new Set([...before.people_ids, p.id])], asks } : { asks });
  toast(yes ? `${firstName(p.name)} is in "${m.title}".` : `${firstName(p.name)} wasn't added to "${m.title}".`, ["Undo", () => update("meetings", m.id, before)]);
}
async function ask(m, on) {
  if (await askMeeting(m.id, on)) toast(on ? `Asked ${firstName(personName(m.owner_id)) || "the organiser"} to join "${m.title}".` : "You're no longer asking to join.");
}
const yesNo = (m, p, after = () => {}) => h("span", { class: "cal-req__btns" },
  h("button", { class: "btn btn--small btn--primary", type: "button", onclick: () => { after(); answer(m, p, true); } }, "Add"),
  h("button", { class: "btn btn--small", type: "button", onclick: () => { after(); answer(m, p, false); } }, "No"));

export function openMeeting(id, occurrence) {
  const series = byId("meetings", id);
  if (!series) return;
  const m = occurrence || series;
  const people = (m.people_ids || []).map((x) => byId("people", x)).filter(Boolean);
  const outside = (m.contact_ids || []).map((x) => byId("contacts", x)).filter(Boolean);
  const work = workOf(m);
  const g = guest(series);
  const link = !g && safeLink(m.link);
  const waiting = askers(series);
  const organiser = firstName(personName(series.owner_id)) || "the organiser";
  let close = () => {};
  const go = (fn) => () => { close(); fn(); };
  close = openDialog({
    title: m.title,
    body: h("div", { class: "block" }, kv([
      ["When", h("div", null, h("b", null, whenText(m)), startOf(m) && h("div", { class: "muted small" }, `Your time (${zoneCity(deviceZone()) || "this device"})`))],
      ["Repeats", series.repeat === "weekly" && `Every ${DAYS_LONG[((startOf(m) || parseDate(m.day)).getDay() + 6) % 7]}`],
      ["Where", m.location],
      [isTeams(link) ? "Teams" : "Link", link && h("div", { class: "mt-link" },
        h("a", { class: "link", href: link, target: "_blank", rel: "noopener noreferrer" }, isTeams(link) ? "Join on Microsoft Teams" : "Join the call"),
        h("button", { class: "btn btn--small", type: "button", onclick: () => navigator.clipboard.writeText(link).then(() => toast("Link copied."), () => toast("The link couldn't be copied.")) }, "Copy link"))],
      ["Calendar", placeOf(m) === "company" ? "Company" : placeOf(m) === "team" ? teamByKey(m.team_id)?.name || "Team" : `${m.owner_id === state.me.id ? "Mine" : `${personName(m.owner_id) || "A teammate"}'s`}${state.meetingsOpen ? (isPublic(series) ? " · public" : " · private") : ""}`],
      ["Asked to join", waiting.length > 0 && h("div", { class: "mt-who" }, waiting.map((p) => h("div", { class: "cal-req" },
        avatar(p.name, "s"), h("span", { class: "cal-req__main" }, p.name), yesNo(series, p, () => close()))))],
      ["To join", g && h("div", { class: "muted" }, asked(series) ? `You asked ${organiser}. The call link and notes show once you're added.` : `Ask ${organiser}. The call link and notes show once you're added.`)],
      ["Who", people.length > 0 && h("div", { class: "mt-who" },
        people.map((p) => h("button", { class: "mt-person", type: "button", onclick: go(() => openPerson(p.id)) },
          avatar(p.name, "s"), h("span", null, p.name), theirTime(m, p) && h("span", { class: "muted small" }, theirTime(m, p)))))],
      ["With", outside.length > 0 && h("div", { class: "mt-who" }, outside.map((c) => h("button", { class: "mt-person", type: "button", onclick: go(() => openContact(c.id)) },
        h("span", null, c.name), c.organisation && c.organisation !== c.name && h("span", { class: "muted small" }, c.organisation))))],
      ["Project", work && h("a", { class: "link", href: `#work/${work.kind}:${work.id}`, onclick: () => close() }, work.name)],
      ["Set up by", personName(m.owner_id)],
      ["Notes", !g && m.notes && h("div", { class: "prose" }, m.notes)],
    ])),
    foot: [h("div", { class: "actions" }), h("div", { class: "actions" },
      canEdit(series) && h("button", { class: "btn", type: "button", onclick: go(() => editMeeting(series)) }, series.repeat ? "Edit every week" : "Edit"),
      g && state.me.id && (asked(series)
        ? h("button", { class: "btn", type: "button", onclick: go(() => ask(series, false)) }, "Asked · take it back")
        : h("button", { class: "btn btn--primary", type: "button", onclick: go(() => ask(series, true)) }, "Ask to join")),
      joinBtn(m, "btn btn--primary", true))],
  });
}

// ---------- pieces ----------
const faces = (m, max = 3) => {
  const people = (m.people_ids || []).map((x) => byId("people", x)).filter(Boolean);
  if (!people.length) return null;
  return h("span", { class: "cal-faces" }, people.slice(0, max).map((p) => avatar(p.name, "s")), people.length > max && h("span", { class: "cal-faces__more num" }, "+" + (people.length - max)));
};
const mark = (e) => h("span", { class: `cal-mark cal-mark--${e.kind}` + (e.flag ? ` cal-mark--${e.flag}` : "") + (e.done ? " cal-mark--done" : ""), "aria-hidden": "true" });
const kindWord = (e) => (e.kind === "meeting" ? "Meeting" : e.kind === "task" ? "Task" : e.flag === "due" ? "Project due" : "Date");

// One line in a month cell.
function chip(e) {
  const timed = e.kind === "meeting" && e.start;
  return h("button", { class: `cal-chip cal-chip--${e.kind}` + (timed ? "" : " cal-chip--block") + (e.done ? " cal-chip--done" : ""), type: "button",
    title: `${kindWord(e)}: ${e.title}`, onclick: (ev) => { ev.stopPropagation(); e.open(); }, ...draggable(e) },
    mark(e), timed && h("span", { class: "cal-chip__time num" }, clock(e.start)), h("span", { class: "cal-chip__title" }, e.title));
}
// One row in a list (the List view and "Up next").
function line(e) {
  const m = e.kind === "meeting" ? e.rec : null;
  return h("div", { class: "cal-line" + (e.done ? " cal-line--done" : "") },
    h("button", { class: "cal-line__btn", type: "button", onclick: e.open },
      h("span", { class: "cal-line__time num" }, e.kind === "meeting" ? (e.start ? clock(e.start) : "All day") : ""),
      mark(e),
      h("span", { class: "cal-line__main" },
        h("span", { class: "cal-line__title" }, e.title),
        h("span", { class: "cal-line__sub" }, m ? [e.flag === "guest" && `${firstName(personName(m.owner_id)) || "A teammate"}'s${asked(m) ? ", asked" : ""}`, e.start && `until ${clock(e.end)}`, m.location].filter(Boolean).join(" · ") : e.sub || kindWord(e))),
      m && faces(m)),
    m && joinBtn(m));
}

// ---------- month ----------
const MAX_CHIPS = 3;
function monthView(map) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const start = monday(first);
  const weeks = Math.ceil(((first.getDay() + 6) % 7 + new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate()) / 7);
  const now = today();
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i);
    const day = iso(d);
    const list = map.get(day) || [];
    const shown = list.length > MAX_CHIPS ? list.slice(0, MAX_CHIPS - 1) : list;
    cells.push(h("div", { class: "cal-cell" + (adding() ? "" : " cal-cell--fixed") + (d.getMonth() !== cursor.getMonth() ? " cal-cell--out" : "") + (day === now ? " cal-cell--today" : "") + (i % 7 > 4 ? " cal-cell--rest" : ""),
      role: "gridcell", "aria-label": `${DAYS_LONG[i % 7]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${plural(list.length, "entry", "entries")}`,
      onclick: adding() ? () => editMeeting(null, { day }) : null, ...dropDay(day) },
      h("div", { class: "cal-cell__head" },
        h("button", { class: "cal-cell__n num", type: "button", title: "Open this week", onclick: (ev) => { ev.stopPropagation(); cursor = d; view = "week"; keep(); refresh(); } }, d.getDate() === 1 ? `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}` : d.getDate()),
        adding() && h("span", { class: "cal-cell__add", "aria-hidden": "true" }, "+")),
      shown.map(chip),
      list.length > shown.length && h("button", { class: "cal-more", type: "button", onclick: (ev) => { ev.stopPropagation(); cursor = d; view = "week"; keep(); refresh(); } }, `+${list.length - shown.length} more`)));
  }
  return h("div", { class: "cal-month", role: "grid", "aria-label": `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}` },
    h("div", { class: "cal-dow", role: "row" }, DAYS.map((d) => h("span", { role: "columnheader" }, d))),
    h("div", { class: "cal-grid cal-grid--" + weeks }, cells));
}

// ---------- week ----------
const HOUR = 52;   // pixels per hour
// Meetings that overlap share the column side by side.
function lanes(list) {
  const sorted = [...list].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  let group = [], groupEnd = 0;
  const flush = () => { const n = Math.max(1, ...group.map((g) => g.lane + 1)); for (const g of group) out.push({ ...g, of: n }); group = []; };
  for (const e of sorted) {
    if (group.length && e.start >= groupEnd) flush();
    const taken = new Set(group.filter((g) => g.e.end > e.start).map((g) => g.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    group.push({ e, lane });
    groupEnd = Math.max(groupEnd, +e.end);
  }
  flush();
  return out;
}
function weekView(map) {
  const start = monday(cursor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const now = new Date();
  const timed = (day) => (map.get(day) || []).filter((e) => e.kind === "meeting" && e.start);
  const loose = (day) => (map.get(day) || []).filter((e) => !(e.kind === "meeting" && e.start));
  // The hours shown: the working day, stretched to fit anything earlier or later.
  const all = days.flatMap((d) => timed(iso(d)));
  const from = Math.min(8, ...all.map((e) => e.start.getHours()));
  const to = Math.max(19, ...all.map((e) => (iso(e.end) !== e.day ? 24 : e.end.getHours() + (e.end.getMinutes() ? 1 : 0))));
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const top = (minutes) => ((minutes - from * 60) / 60) * HOUR;

  const head = h("div", { class: "cal-week__head" }, h("span", null),
    days.map((d, i) => h("div", { class: "cal-wday" + (iso(d) === iso(now) ? " cal-wday--today" : "") }, h("span", { class: "cal-wday__name" }, DAYS[i]), h("span", { class: "cal-wday__n num" }, d.getDate()))));
  const allday = h("div", { class: "cal-week__all" }, h("span", { class: "cal-week__label" }, days.some((d) => loose(iso(d)).length) ? "All day" : ""),
    days.map((d) => h("div", { class: "cal-allcell", ...dropDay(iso(d)) }, loose(iso(d)).map(chip))));
  const cols = days.map((d, i) => {
    const day = iso(d);
    const col = h("div", { class: "cal-col" + (adding() ? "" : " cal-col--fixed") + (i > 4 ? " cal-col--rest" : "") + (day === iso(now) ? " cal-col--today" : ""), style: `height:${hours.length * HOUR}px`, ...dropDay(day),
      // Pressing an empty time starts a meeting there, to the nearest half hour.
      onclick: (ev) => {
        if (ev.target !== col || !adding()) return;
        const m = Math.floor(((ev.offsetY / HOUR) * 60 + from * 60) / 30) * 30;
        editMeeting(null, { day, from: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, to: `${pad(Math.floor((m + 60) / 60) % 24)}:${pad(m % 60)}` });
      } },
      lanes(timed(day)).map(({ e, lane, of }) => {
        const a = top(mins(e.start));
        const b = iso(e.end) !== e.day ? hours.length * HOUR : top(mins(e.end));
        const tall = b - a >= 36;
        return h("button", { class: "cal-ev" + (tall ? "" : " cal-ev--short"), type: "button", title: `${e.title} · ${clock(e.start)}–${clock(e.end)}`,
          style: `top:${a}px;height:${Math.max(22, b - a - 2)}px;left:calc(${(lane / of) * 100}% + 2px);width:calc(${100 / of}% - 5px)`,
          onclick: (ev) => { ev.stopPropagation(); e.open(); }, ...draggable(e) },
          h("span", { class: "cal-ev__title" }, e.title),
          h("span", { class: "cal-ev__meta num" }, [`${clock(e.start)}–${clock(e.end)}`, tall && e.rec.location].filter(Boolean).join(" · ")),
          b - a >= 78 && h("span", { class: "cal-ev__foot" }, faces(e.rec, 4), joinBtn(e.rec)));
      }),
      day === iso(now) && mins(now) >= from * 60 && mins(now) <= to * 60 && h("span", { class: "cal-now", style: `top:${top(mins(now))}px`, "aria-hidden": "true" }));
    return col;
  });
  return h("div", { class: "cal-week" }, head, allday,
    h("div", { class: "cal-week__body" },
      h("div", { class: "cal-hours", style: `height:${hours.length * HOUR}px` }, hours.map((hr) => h("span", { class: "num", style: `top:${(hr - from) * HOUR}px` }, `${hr}:00`))),
      cols));
}

// ---------- list ----------
function dayLabel(day) {
  const d = parseDate(day);
  const diff = Math.round((d - parseDate(today())) / 864e5);
  return h("div", { class: "cal-day__head" }, h("b", null, diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : DAYS_LONG[(d.getDay() + 6) % 7]),
    h("span", { class: "muted" }, `${d.getDate()} ${MONTHS[d.getMonth()]}`));
}
function listView(map) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const from = iso(first), to = iso(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0));
  const days = [...map.keys()].filter((d) => d >= from && d <= to).sort();
  if (!days.length) return h("div", { class: "cal-none" }, h("b", null, `Nothing in ${MONTHS[cursor.getMonth()]}.`),
    adding() && h("button", { class: "btn btn--small", type: "button", onclick: () => editMeeting(null, { day: iso(first) < today() && today() <= to ? today() : iso(first) }) }, "Add meeting"));
  return h("div", { class: "cal-list" }, days.map((d) => h("section", { class: "cal-day" + (d === today() ? " cal-day--today" : "") }, dayLabel(d), h("div", { class: "cal-lines" }, map.get(d).map(line)))));
}

// ---------- up next: the coming meetings on this calendar ----------
function upNext(list) {
  // The next seven days only, so a meeting that repeats shows once.
  const now = new Date(), until = iso(addDays(now, 7));
  const next = list.filter((e) => e.kind === "meeting" && e.day <= until && (e.start ? e.end > now : e.day >= today()));
  if (!next.length) return null;
  const groups = byDay(next);
  return h("section", { class: "cal-rail__sec", "aria-label": "Up next" },
    h("h2", { class: "eyebrow" }, "Up next"),
    [...groups.keys()].map((d) => h("section", { class: "cal-day" }, dayLabel(d), h("div", { class: "cal-lines" }, groups.get(d).map(line)))));
}

// ---------- asked to join: people waiting on the viewer's public meetings ----------
function requests() {
  const rows = state.meetings.flatMap((m) => askers(m).map((p) => ({ m, p })));
  if (!rows.length) return null;
  return h("section", { class: "cal-rail__sec", "aria-label": "Asked to join" },
    h("h2", { class: "eyebrow" }, `Asked to join · ${rows.length}`),
    rows.map(({ m, p }) => h("div", { class: "cal-req" },
      avatar(p.name, "s"),
      h("button", { class: "cal-req__main", type: "button", onclick: () => openMeeting(m.id) },
        h("span", { class: "cal-line__title" }, p.name),
        h("span", { class: "cal-line__sub" }, `${m.title} · ${m.repeat === "weekly" ? "every week" : whenText(m)}`)),
      yesNo(m, p))));
}

// ---------- from your Outlook: meetings there that aren't on the hub ----------
// Shown on the Calendar and on Home. Add opens the meeting form, filled in, so
// the person chooses private or public; nothing is kept about the rest.
let outlookAll = false;
const OUTLOOK = 4;
export function outlookBox() {
  if (!outlookOn()) return null;
  loadOutlook();
  const st = outlookStatus();
  const head = (n) => h("h2", { class: "eyebrow" }, n ? `From your Outlook · ${n}` : "From your Outlook");
  const wrap = (...kids) => h("section", { class: "cal-rail__sec cal-outlook", "aria-label": "From your Outlook" }, ...kids);
  if (st.status === "idle" || st.status === "loading") return wrap(head(0), h("div", { class: "muted small" }, "Reading your Outlook calendar…"));
  if (st.status === "disconnected") return wrap(head(0),
    h("div", { class: "muted small" }, st.error || "Connect to see your Outlook meetings here and put the ones you choose on the hub."),
    h("button", { class: "btn btn--small btn--primary", type: "button", onclick: () => connectFiles() }, "Connect to Microsoft"));
  if (st.status === "error") return wrap(head(0), h("div", { class: "muted small" }, st.error),
    h("button", { class: "btn btn--small", type: "button", onclick: () => loadOutlook({ force: true }) }, "Try again"));
  const rows = suggestions();
  if (!rows.length) return null;
  const when = (r) => [r.repeat ? `Every ${DAYS_LONG[((r.starts_at ? new Date(r.starts_at) : parseDate(r.day)).getDay() + 6) % 7]}` : short(r.starts_at ? new Date(r.starts_at) : parseDate(r.day)),
    r.starts_at ? `${clock(new Date(r.starts_at))}–${clock(new Date(r.ends_at))}` : "all day", r.oneOf && "this date only"].filter(Boolean).join(" · ");
  const add = (r) => editMeeting(null, { on: "mine", title: r.title, day: r.day, starts_at: r.starts_at, ends_at: r.ends_at, location: r.location, link: r.link,
    people_ids: r.people_ids, contact_ids: r.contact_ids, repeat: r.repeat, keep: { outlook_id: r.key, source: "outlook" } });
  const bring = (r) => { const m = r.meeting; const before = { title: m.title, day: m.day, starts_at: m.starts_at, ends_at: m.ends_at };
    update("meetings", m.id, { title: r.title, day: r.day, starts_at: r.starts_at, ends_at: r.ends_at });
    toast(`"${r.title}" now matches Outlook.`, ["Undo", () => update("meetings", m.id, before)]); };
  const shown = outlookAll ? rows : rows.slice(0, OUTLOOK);
  return wrap(head(rows.length),
    shown.map((r) => h("div", { class: "cal-req" },
      h("span", { class: "cal-req__main" },
        h("span", { class: "cal-line__title" }, r.title),
        h("span", { class: "cal-line__sub" }, r.state === "there" ? `On the hub already, from ${firstName(personName(r.owner_id)) || "a teammate"}` : r.state === "changed" ? `Changed in Outlook · ${when(r)}` : when(r))),
      h("span", { class: "cal-req__btns" },
        r.state === "new" && h("button", { class: "btn btn--small btn--primary", type: "button", onclick: () => add(r) }, "Add"),
        r.state === "changed" && h("button", { class: "btn btn--small btn--primary", type: "button", onclick: () => bring(r) }, "Update"),
        h("button", { class: "btn btn--small", type: "button", "aria-label": `Dismiss ${r.title}`, title: "Dismiss", onclick: () => { dismiss(r.key); toast("Dismissed.", ["Undo", () => dismiss(r.key, false)]); } }, "×")))),
    rows.length > OUTLOOK && h("button", { class: "link small", type: "button", onclick: () => { outlookAll = !outlookAll; refresh(); } }, outlookAll ? "Show fewer" : `Show all ${rows.length}`));
}

// ---------- no date yet: open tasks from Projects & Tasks, waiting for a day ----------
// Each drags onto a day (or takes a date typed on its row). A task dragged
// back here loses its date.
let trayAll = false;
const TRAY = 6;
function tray(list) {
  const waiting = list.filter((e) => e.kind === "task" && !e.day)
    .sort((a, b) => (a.sub || "~").localeCompare(b.sub || "~") || a.title.localeCompare(b.title));
  const anyDated = list.some((e) => e.kind === "task" && e.day);
  if (!waiting.length && !anyDated) return null;
  const shown = trayAll ? waiting : waiting.slice(0, TRAY);
  const row = (e) => {
    const date = h("input", { class: "cal-setdate", type: "date", "aria-label": `Due date for ${e.title}` });
    date.addEventListener("change", () => { if (date.value) e.move(date.value); });
    return h("div", { class: "cal-wait", ...draggable(e) },
      h("span", { class: "cal-wait__grip", "aria-hidden": "true" }, "⠿"),
      h("button", { class: "cal-wait__main", type: "button", onclick: e.open },
        h("span", { class: "cal-line__title" }, e.title),
        h("span", { class: "cal-line__sub" }, [e.sub || "No project", personName(e.rec.owner_id)].filter(Boolean).join(" · "))),
      date);
  };
  return h("section", { class: "cal-rail__sec cal-tray", "aria-label": "Tasks with no date", ...dropDay("") },
    h("h2", { class: "eyebrow" }, waiting.length ? `No date yet · ${waiting.length}` : "No date yet"),
    waiting.length
      ? [h("div", { class: "muted small" }, "Drag a task onto a day."), h("div", { class: "cal-waits" }, shown.map(row)),
        waiting.length > TRAY && h("button", { class: "cal-more", type: "button", onclick: () => { trayAll = !trayAll; refresh(); } }, trayAll ? "Show fewer" : `+${waiting.length - TRAY} more`)]
      : h("div", { class: "muted small" }, "Every task has a date. Drag one here to take its date off."));
}

// ---------- the bar: whose calendar, and what shows ----------
function scopeRow() {
  const w = who();
  const set = (s) => () => { scope = s; keep(); refresh(); };
  const pill = (label, s, on, face) => h("button", { class: "cal-who" + (face ? " cal-who--face" : ""), type: "button", "aria-pressed": String(on), onclick: set(s) }, face, label);
  const me = byId("people", state.me.id);
  return h("div", { class: "cal-bar" },
    h("div", { class: "cal-whos", role: "group", "aria-label": "Which calendar" },
      me && pill("Mine", "mine", w.kind === "mine", avatar(me.name, "s")),
      me && teamsOf(me.id).map((t) => pill(t.name, "team:" + t.key, w.kind === "team" && w.key === t.key)),
      pill("Company", "company", w.kind === "company")),
    h("div", { class: "cal-kinds", role: "group", "aria-label": "Show" }, KINDS.map(([k, label]) =>
      h("button", { class: "cal-kind", type: "button", "aria-pressed": String(!hidden.has(k)),
        onclick: () => { hidden.has(k) ? hidden.delete(k) : hidden.add(k); keep(); refresh(); } },
        h("span", { class: `cal-mark cal-mark--${k}`, "aria-hidden": "true" }), label))));
}

function title() {
  if (view !== "week") return [h("b", null, MONTHS[cursor.getMonth()]), " ", cursor.getFullYear()];
  const a = monday(cursor), b = addDays(a, 6);
  const same = a.getMonth() === b.getMonth();
  return [h("b", null, same ? `${a.getDate()}–${b.getDate()} ${MONTHS[a.getMonth()]}` : `${a.getDate()} ${MONTHS[a.getMonth()].slice(0, 3)} – ${b.getDate()} ${MONTHS[b.getMonth()].slice(0, 3)}`), " ", b.getFullYear()];
}
function step(n) {
  cursor = view === "week" ? addDays(cursor, 7 * n) : new Date(cursor.getFullYear(), cursor.getMonth() + n, 1);
  refresh();
}

export function render() {
  const list = entries();
  const map = byDay(list);
  const parts = [requests(), outlookBox(), upNext(list), tray(list)].filter(Boolean);
  const rail = parts.length > 0 && h("aside", { class: "cal-rail" }, parts);
  const seg = (id, label) => h("button", { type: "button", "aria-pressed": String(view === id), onclick: () => { view = id; keep(); refresh(); } }, label);
  return h("main", { class: "page page--cal" },
    h("div", { class: "cal-head" },
      h("h1", { class: "cal-title" }, title()),
      h("div", { class: "cal-nav" },
        h("button", { class: "cal-arrow", type: "button", "aria-label": view === "week" ? "Previous week" : "Previous month", onclick: () => step(-1) }, "‹"),
        h("button", { class: "btn btn--small", type: "button", title: view === "week" ? "Go to this week" : "Go to this month", onclick: () => { cursor = new Date(); refresh(); } }, view === "week" ? "This week" : "This month"),
        h("button", { class: "cal-arrow", type: "button", "aria-label": view === "week" ? "Next week" : "Next month", onclick: () => step(1) }, "›")),
      h("div", { class: "cal-head__end" },
        h("div", { class: "seg", role: "group", "aria-label": "View" }, seg("month", "Month"), seg("week", "Week"), seg("list", "List")),
        adding() && h("button", { class: "btn btn--primary", type: "button", onclick: () => editMeeting(null, { day: today() }) }, "Add meeting"))),
    scopeRow(),
    !meetingsReady() && h("div", { class: "muted small" }, "Tasks and dates are shown. Meetings switch on once the database has their table."),
    meetingsReady() && !adding() && (() => { const w = who(); const names = leadNames(w);
      return h("div", { class: "muted small" }, !state.me.id ? "Pick yourself on Home to see your own calendar and add meetings."
        : names.length ? `${names.join(", ")} ${names.length === 1 ? "adds" : "add"} meetings to ${w.kind === "team" ? "this team's" : "the company"} calendar. Yours go on Mine.` : "This calendar has no lead yet. Yours go on Mine."); })(),
    h("div", { class: "cal-body" + (rail ? " cal-body--rail" : "") },
      h("div", { class: "cal-main" }, view === "month" ? monthView(map) : view === "week" ? weekView(map) : listView(map)),
      rail));
}
