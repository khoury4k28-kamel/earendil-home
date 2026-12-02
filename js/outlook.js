// Meetings from the signed-in person's own Outlook calendar, offered for the
// hub's calendar. The hub reads the next two weeks as that person, in their
// browser, and keeps nothing: only a meeting they press Add on is saved.
//
// Left out: anything marked private in Outlook, anything cancelled or
// declined, and entries with nobody else in them.

import * as ms from "./msfiles.js";
import { state, personForEmail, outlookKnown } from "./store.js";
import { refresh } from "./ui.js";

const DAYS_AHEAD = 14;
const STALE = 10 * 60 * 1000;
const FIELDS = "id,iCalUId,subject,start,end,isAllDay,location,onlineMeeting,attendees,organizer,sensitivity,isCancelled,type,seriesMasterId,responseStatus";

// status: idle · loading · ready · disconnected · error
let box = { status: "idle", items: [], known: new Map(), at: 0, error: null };

export const outlookOn = () => Boolean(ms.calendarOn() && state.meetingsReady && state.meetingsOutlook && state.me.id);
export const outlookStatus = () => box;

// ---------- reading ----------
// Microsoft answers in UTC, with more decimals than a date needs.
const moment = (t) => { const d = t?.dateTime ? new Date(String(t.dateTime).slice(0, 19) + "Z") : null; return d && !Number.isNaN(d.getTime()) ? d : null; };
const pad = (n) => String(n).padStart(2, "0");
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const address = (a) => String(a?.emailAddress?.address || "").trim().toLowerCase();
const text = (v, max) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max);

// Who an address is: a teammate (by the email on their profile, or one the
// hub can place within the company's own addresses) or an outside contact.
function place(emails) {
  const mine = String(state.me.email || "").toLowerCase();
  const domain = mine.split("@")[1] || "";
  const people = new Set(), contacts = new Set();
  let unknown = 0;
  for (const email of emails) {
    if (!email) continue;
    const person = state.people.find((p) => String(p.email || "").toLowerCase() === email) || (domain && email.endsWith("@" + domain) ? personForEmail(email) : null);
    if (person) { people.add(person.id); continue; }
    const contact = state.contacts.find((c) => String(c.email || "").toLowerCase() === email);
    if (contact) contacts.add(contact.id); else unknown++;
  }
  if (state.me.id) people.add(state.me.id);
  return { people_ids: [...people], contact_ids: [...contacts], unknown };
}

// A series the hub can hold as "every week": one day a week, every week, still running.
function weekly(master) {
  const p = master?.recurrence?.pattern, r = master?.recurrence?.range;
  if (!p || p.type !== "weekly" || Number(p.interval) !== 1 || (p.daysOfWeek || []).length !== 1) return false;
  return !r || r.type === "noEnd" || (r.type === "endDate" && String(r.endDate || "") > localDay(new Date(Date.now() + 28 * 86400000)));
}

function shape(e, master) {
  const allDay = Boolean(e.isAllDay);
  const start = moment(e.start), end = moment(e.end);
  if (!start) return null;
  const where = text(e.location?.displayName, 200);
  const link = String(e.onlineMeeting?.joinUrl || "");
  const repeats = Boolean(e.seriesMasterId);
  const series = repeats && weekly(master) && master.iCalUId;
  return {
    key: series ? "series:" + master.iCalUId : e.iCalUId,
    title: text(e.subject, 200) || "Meeting",
    day: allDay ? String(e.start.dateTime).slice(0, 10) : localDay(start),
    starts_at: allDay ? null : start.toISOString(),
    ends_at: allDay ? null : (end && end > start ? end : new Date(start.getTime() + 3600000)).toISOString(),
    location: /^microsoft teams/i.test(where) ? "" : where,
    link: /^https:\/\//i.test(link) ? link : "",
    repeat: series ? "weekly" : null,
    oneOf: repeats && !series,           // repeats in Outlook in a way the hub can't hold: this adds one date
    group: e.seriesMasterId || e.id,
    ...place([address(e.organizer), ...(e.attendees || []).map(address)]),
  };
}

async function read() {
  const from = new Date(), to = new Date(from.getTime() + DAYS_AHEAD * 86400000);
  let url = `/me/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}&$select=${FIELDS}&$orderby=start/dateTime&$top=100`;
  const raw = [];
  for (let page = 0; url && page < 3; page++) {
    const res = await ms.calendarGet(url);
    raw.push(...(res.value || []));
    const next = res["@odata.nextLink"];
    url = typeof next === "string" && next.startsWith("https://graph.microsoft.com/") ? next : null;
  }
  const wanted = raw.filter((e) => e && e.iCalUId && !e.isCancelled && (e.sensitivity || "normal") === "normal"
    && (e.attendees || []).length > 0 && e.responseStatus?.response !== "declined");
  // What a repeating meeting's pattern is lives on its series, not on each date.
  const masters = new Map();
  await Promise.all([...new Set(wanted.map((e) => e.seriesMasterId).filter(Boolean))].slice(0, 25).map(async (id) => {
    try { masters.set(id, await ms.calendarGet(`/me/events/${encodeURIComponent(id)}?$select=iCalUId,recurrence`)); } catch { /* treated as one date */ }
  }));
  // A repeating meeting is offered once, at its next date.
  const seen = new Set();
  const items = [];
  for (const e of wanted) {
    const item = shape(e, masters.get(e.seriesMasterId));
    if (!item || seen.has(item.group)) continue;
    seen.add(item.group);
    items.push(item);
  }
  return items;
}

let loading = null;
export function loadOutlook({ force = false } = {}) {
  if (!outlookOn()) return null;
  if (loading) return loading;
  if (!force && box.status !== "idle" && Date.now() - box.at < STALE) return null;
  box = { ...box, status: box.items.length ? box.status : "loading" };
  loading = (async () => {
    try {
      if (!(await ms.connected("calendar"))) { box = { status: "disconnected", items: [], known: new Map(), at: Date.now(), error: ms.takeError() }; return; }
      const items = await read();
      // Which of these a teammate has already put on the hub.
      const rows = (await outlookKnown(items.map((i) => i.key))) || [];
      box = { status: "ready", items, known: new Map(rows.map((r) => [r.outlook_id, r])), at: Date.now(), error: null };
    } catch (err) {
      const gone = err.code === "disconnected" || err.code === 401;
      box = { status: gone ? "disconnected" : "error", items: [], known: new Map(), at: Date.now(),
        error: gone ? null : err.code === 403 ? "Microsoft says the hub may not read this calendar yet. Ask your Microsoft 365 admin." : "Your Outlook calendar couldn't be read. Check your connection and try again." };
    }
  })().finally(() => { loading = null; refresh(); });
  return loading;
}

// ---------- what to offer ----------
const dismissedKey = () => "outlook-dismissed:" + (state.me.id || "");
const dismissed = () => { try { return new Set(JSON.parse(localStorage.getItem(dismissedKey()) || "[]")); } catch { return new Set(); } };
export function dismiss(key, on = true) {
  const set = dismissed();
  if (on) set.add(key); else set.delete(key);
  try { localStorage.setItem(dismissedKey(), JSON.stringify([...set].slice(-300))); } catch { /* storage may be blocked */ }
  refresh();
}

// Each Outlook meeting, with where it stands: "new" (not on the hub),
// "changed" (on the hub, set up by the viewer, and since moved or renamed in
// Outlook) or "there" (a teammate has already put it on the hub).
export function suggestions() {
  if (box.status !== "ready") return [];
  const gone = dismissed();
  const out = [];
  for (const item of box.items) {
    if (gone.has(item.key)) continue;
    const own = state.meetings.find((m) => m.outlook_id === item.key);
    if (own) {
      const sameTime = item.starts_at ? new Date(own.starts_at || 0).getTime() === new Date(item.starts_at).getTime() : !own.starts_at && own.day === item.day;
      const differs = !own.repeat && own.owner_id === state.me.id && (own.title !== item.title || !sameTime);
      if (differs) out.push({ ...item, state: "changed", meeting: own });
      continue;
    }
    const theirs = box.known.get(item.key);
    out.push(theirs ? { ...item, state: "there", owner_id: theirs.owner_id } : { ...item, state: "new" });
  }
  return out;
}
