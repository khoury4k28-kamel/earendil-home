// The hub's data, held in memory, with one set of read and write calls that
// every screen uses. A "backend" (local preview or Supabase) does the saving.

import { toast } from "./ui.js";
import * as ms from "./msfiles.js";

export const TABLES = ["people", "teams", "goals", "milestones", "tasks", "projects", "deals", "contacts", "activity"];

export const state = {
  mode: null,          // "preview" | "live"
  me: { id: null, email: null, name: null, label: "" },
  settings: {},
  people: [], teams: [], goals: [], milestones: [], tasks: [], projects: [], deals: [], contacts: [], activity: [],
  documents: [], documentsBase: "", documentsUpdated: null,   // decks and materials
  documentsEditable: false,                                    // can documents be added and changed here?
  fileUrls: {},                                                // storage path -> an address the browser can open
  files: { on: false, connected: false, error: null },         // document files kept in Microsoft 365: switched on? connected in this tab?
  online: [],                                                  // teammates with the hub open now: { email, active }
  meetings: [], meetingsReady: false, meetingsOpen: false, meetingsOutlook: false,                          // meetings on the calendar, and whether the database can hold them
  logs: [], logsReady: false,                                  // the viewer's own log entries, and whether the database can hold them
  slack_suggestions: [], slackReady: false,                    // updates Slack messages imply, waiting for a person's yes or no
  radar: null, radarBase: "",                                  // { updated, items }: the week's headlines, and where their pictures are
};

let backend = null;
const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); }
function emit() { whoAmI(); for (const fn of listeners) fn(); }

// Who is looking at the hub. Signed in: the person whose profile carries the
// sign-in email. In local preview nobody is signed in, so a person can be
// picked to see the hub as they would ("view as").
let viewAs = null;
try { viewAs = localStorage.getItem("preview-as") || null; } catch { /* storage may be blocked */ }
// Initials (first and last), a first name, "first.last" or "flast" before the @
// point at that person, as long as only one person on the team fits. It saves typing an email onto
// every profile.
function guessByName(email) {
  const local = email.split("@")[0].toLowerCase().replace(/[^a-z.]/g, "");
  if (!local) return null;
  const hits = state.people.filter((p) => {
    const parts = String(p.name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s+/).filter(Boolean);
    const f = parts[0] || "", l = parts.length > 1 ? parts[parts.length - 1] : "";
    return [`${f[0] || ""}${l[0] || ""}`, f, l, `${f}.${l}`, `${f}${l}`, `${f[0]}${l}`, `${f[0]}.${l}`, `${f}${l[0] || ""}`, `${f}.${l[0] || ""}`].filter((x) => x && x !== ".").includes(local);
  });
  return hits.length === 1 ? hits[0] : null;
}
// The person behind a sign-in address: by the email on their profile, else by name.
export function personForEmail(email) {
  const e = String(email || "").toLowerCase();
  return e ? state.people.find((p) => (p.email || "").toLowerCase() === e) || guessByName(e) : null;
}
function whoAmI() {
  const email = (state.me.email || "").toLowerCase();
  // In preview, "view as" wins, so anyone's page can be checked.
  let person = state.mode === "preview" && viewAs ? state.people.find((p) => p.id === viewAs) || null : null;
  if (!person && email) person = personForEmail(email);
  state.me = { ...state.me, id: person ? person.id : null, name: person ? person.name : null, label: person ? person.name : state.me.email || state.me.fallback || "" };
}
export function setViewAs(id) {
  viewAs = id || null;
  try { viewAs ? localStorage.setItem("preview-as", viewAs) : localStorage.removeItem("preview-as"); } catch { /* ignore */ }
  emit();
}
export const viewingAs = () => (state.mode === "preview" ? viewAs : null);

export async function init(b) {
  backend = b;
  const data = await b.loadAll();
  state.mode = b.mode;
  state.settings = data.settings || {};
  for (const t of TABLES) state[t] = data[t] || [];
  state.documents = data.documents || [];
  state.documentsBase = data.documentsBase || "";
  state.documentsUpdated = data.documentsUpdated || null;
  state.documentsEditable = Boolean(data.documentsEditable);
  state.meetings = data.meetings || [];
  state.meetingsReady = Boolean(data.meetingsReady);
  state.meetingsOpen = Boolean(data.meetingsOpen);
  state.meetingsOutlook = Boolean(data.meetingsOutlook);
  state.logs = data.logs || [];
  state.logsReady = Boolean(data.logsReady);
  state.slack_suggestions = data.slack_suggestions || [];
  state.slackReady = Boolean(data.slackReady);
  state.radar = data.radar || null;
  state.radarBase = data.radarBase || "";
  await signDocuments();
  state.me = { id: null, email: b.me.email, name: null, label: "", fallback: b.me.label };
  // Document files in Microsoft 365: where they are is a team setting. A
  // browser that has connected before reconnects quietly (it leaves for
  // Microsoft and comes straight back); the files then load in the background.
  ms.setup(state.settings.microsoft_files);
  ms.setupCalendar(state.settings.microsoft_calendar);
  if (state.mode === "live" && ms.autoConnect(b.me.email)) return;
  loadMsFiles();
  b.onChange(applyRemote);
  if (b.presence) b.presence((list) => { state.online = list; emit(); });
  emit();
}

// Everyone with the hub open now, the viewer first. "active" is false when
// their tab is in the background. In preview nobody else can be online.
export function onlineNow() {
  const mine = (state.me.email || "").toLowerCase();
  const me = byId("people", state.me.id);
  const out = [{ id: me?.id || null, name: me?.name || state.me.email || "You", me: true, active: true }];
  for (const o of state.online) {
    if (typeof o.email !== "string" || o.email.toLowerCase() === mine) continue;
    const p = personForEmail(o.email);
    if (p && out.some((x) => x.id === p.id)) continue;
    out.push({ id: p?.id || null, name: p?.name || o.email, me: false, active: o.active });
  }
  return [out[0], ...out.slice(1).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name))];
}

function applyRemote({ table, eventType, new: row, old }) {
  if (table === "settings") {
    if (eventType === "DELETE") delete state.settings[old.key];
    else state.settings = { ...state.settings, [row.key]: row.value };
  } else if (TABLES.includes(table) || table === "documents" || table === "meetings" || table === "logs" || table === "slack_suggestions") {
    if (eventType === "DELETE") state[table] = state[table].filter((r) => r.id !== old.id);
    else if (state[table].some((r) => r.id === row.id)) state[table] = state[table].map((r) => (r.id === row.id ? row : r));
    else state[table] = [...state[table], row];
  } else return;
  emit();
  if (table === "documents") {
    signDocuments().then((added) => added && emit());
    if (state.files.connected && state.documents.some((d) => isMs(d.file) && !state.fileUrls[d.thumb])) loadMsFiles();
  }
  if (table === "settings" && (row || old).key === "microsoft_calendar") ms.setupCalendar(state.settings.microsoft_calendar);
  if (table === "settings" && (row || old).key === "microsoft_files") { ms.setup(state.settings.microsoft_files); loadMsFiles(); }
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

function failed(err, before, table) {
  console.error(err);
  state[table] = before;
  emit();
  toast("That change couldn't be saved. Check your connection and try again.");
}

export async function create(table, values) {
  const row = { id: newId(), ...values };
  const before = state[table];
  state[table] = [...before, row];
  emit();
  try { await backend.insert(table, row); } catch (err) { failed(err, before, table); return null; }
  return row;
}
// Which of these Outlook meetings are on the hub already (null if that can't be told).
export async function outlookKnown(ids) {
  if (!ids.length) return [];
  try { return await backend.outlookKnown(ids); } catch (err) { console.error(err); return null; }
}
// Ask to join someone's public meeting, or take the ask back.
export async function askMeeting(id, on) {
  const me = state.me.id;
  if (!me) return false;
  const before = state.meetings;
  state.meetings = before.map((m) => (m.id === id ? { ...m, asked: on, asks: [...(m.asks || []).filter((x) => x !== me), ...(on ? [me] : [])] } : m));
  emit();
  try { await backend.askMeeting(id, on); return true; } catch (err) { failed(err, before, "meetings"); return false; }
}
export async function update(table, id, patch, { quiet = false } = {}) {
  const before = state[table];
  state[table] = before.map((r) => (r.id === id ? { ...r, ...patch } : r));
  emit();
  try { await backend.update(table, id, patch); } catch (err) {
    if (quiet) { console.warn(err); state[table] = before; emit(); } else failed(err, before, table);
    return false;
  }
  return true;
}

// Notes where the signed-in person is opening the hub from: their device's
// time zone and the time. No GPS and no outside service. Written at most
// every half hour, and never shown as an error if it can't be saved.
export function recordPresence(tz) {
  const me = byId("people", state.me.id);
  if (!me || !tz) return;
  const fresh = me.seen_at && Date.now() - new Date(me.seen_at).getTime() < 30 * 60 * 1000;
  if (me.tz === tz && fresh) return;
  update("people", me.id, { tz, seen_at: new Date().toISOString() }, { quiet: true });
}
export async function remove(table, id) {
  const before = state[table];
  state[table] = before.filter((r) => r.id !== id);
  emit();
  try { await backend.remove(table, id); } catch (err) { failed(err, before, table); return false; }
  return true;
}
export async function saveSetting(key, value) {
  const before = state.settings;
  state.settings = { ...before, [key]: value };
  emit();
  try { await backend.setSetting(key, value); } catch (err) {
    console.error(err);
    state.settings = before;
    emit();
    toast("That change couldn't be saved. Check your connection and try again.");
  }
}
// Changes a row on this screen only, for something the database already holds.
export function setLocal(table, id, patch) {
  state[table] = state[table].map((r) => (r.id === id ? { ...r, ...patch } : r));
  emit();
}
// Asks the reader what a log entry means. Null where there is no reader (preview).
export const canReadLogs = () => Boolean(backend?.readLog);
export const readLog = (id, today) => backend.readLog(id, today);
// The viewer's AI-tool connections: list, create (returns the new key once), remove.
export const connector = () => backend?.connector || null;

export function addNote(entityType, entityId, body) {
  // author and created_at are sent so the note shows at once; the database
  // replaces both with the signed-in person and its own clock.
  return create("activity", {
    entity_type: entityType, entity_id: entityId, body,
    author: state.me.label || "Team", source: "manual", created_at: new Date().toISOString(),
  });
}

// ---------- documents: the files behind them ----------
// A document row names two files: the file itself and its thumbnail. They are
// either paths in the database's private storage, or, once the team's
// Microsoft 365 holds the files, "ms:<item id>" and "ms:<item id>#thumb".
// fileUrl turns either into an address the browser can open.
export const fileUrl = (path) => state.fileUrls[path] || (state.mode === "live" || isMs(path) ? "" : state.documentsBase + path);
const isMs = (path) => typeof path === "string" && path.startsWith("ms:");
const msId = (path) => path.slice(3).split("#")[0];
const msPaths = (id) => ({ file: `ms:${id}`, thumb: `ms:${id}#thumb` });
// Live: ask for signed addresses for any stored file that doesn't have one yet.
async function signDocuments() {
  if (state.mode !== "live") return false;
  const need = state.documents.flatMap((d) => [d.file, d.thumb]).filter((p) => p && !isMs(p) && !state.fileUrls[p]);
  if (!need.length) return false;
  try { state.fileUrls = { ...state.fileUrls, ...(await backend.signFiles("documents", need)) }; } catch (err) { console.warn(err); return false; }
  return true;
}
const slug = (text) => String(text).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "document";
const tail = () => Math.random().toString(36).slice(2, 8);
const EXT = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// ---------- documents in Microsoft 365 ----------
// What the library holds, as last listed: used to keep file names apart and to
// show files that were put straight into SharePoint.
let msItems = [];
const KIND = [[/pdf$/, "PDF"], [/^image\//, "Image"], [/presentation/, "Slides"], [/wordprocessing|msword/, "Document"], [/spreadsheet|excel/, "Spreadsheet"], [/^video\//, "Video"]];
const kindOf = (type) => (KIND.find(([re]) => re.test(type || "")) || [null, "File"])[1];
const titleOf = (name) => name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || name;
// A file in the library that no document row names yet shows with its file
// name as the title, until someone edits it. Its id never changes, so a pin holds.
const unfiled = (i) => ({
  id: "sp-" + i.id.toLowerCase(), title: titleOf(i.name), category: "New in SharePoint", audience: "internal", kind: kindOf(i.type),
  ...msPaths(i.id), size: i.size, date: (i.modified || "").slice(0, 10) || null, archive: false, unfiled: true,
});

export async function loadMsFiles() {
  const error = ms.takeError();
  if (!ms.on()) { state.files = { on: false, connected: false, error: null }; return; }
  if (!(await ms.connected())) { state.files = { on: true, connected: false, error }; emit(); return; }
  try { msItems = await ms.list(); } catch (err) {
    console.warn(err);
    const why = err.code === 403 || err.code === 404
      ? "Microsoft says this account can't open the document library. Ask your Microsoft 365 admin to add you to the site."
      : "The document library couldn't be read. Check your connection and reload.";
    state.files = { on: true, connected: err.code !== "disconnected" && err.code !== 401, error: err.code === "disconnected" || err.code === 401 ? null : why };
    emit();
    return;
  }
  state.files = { on: true, connected: true, error: null };
  const named = new Set(state.documents.filter((d) => !d.unfiled && isMs(d.file)).map((d) => msId(d.file)));
  state.documents = [...state.documents.filter((d) => !d.unfiled), ...msItems.filter((i) => !named.has(i.id)).map(unfiled)];
  const urls = { ...state.fileUrls };
  for (const i of msItems) urls[msPaths(i.id).file] = i.url;
  state.fileUrls = urls;
  emit();
  // Pictures arrive a few at a time; a document shows once its own is in.
  const need = msItems.filter((i) => !state.fileUrls[msPaths(i.id).thumb]);
  for (let at = 0; at < need.length; at += 6) {
    await Promise.all(need.slice(at, at + 6).map(async (i) => {
      const t = await ms.thumb(i.id);
      if (!t) return;
      state.documents = state.documents.map((d) => (d.unfiled && d.file === msPaths(i.id).file ? { ...d, w: t.w, h: t.h } : d));
      state.fileUrls = { ...state.fileUrls, [msPaths(i.id).thumb]: t.url };
    }));
    emit();
  }
}
// Sends the person to Microsoft to connect this browser; they come back to the same place.
export const connectFiles = () => ms.connect({ hint: state.me.email });
export const forgetFiles = () => ms.forget();

// A name nobody else in the library has: the file's own, with a few letters added if it is taken.
function freeName(wanted) {
  const clean = wanted.replace(/["*:<>?/\\|#%]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[.~]+/, "") || "document";
  const taken = new Set(msItems.map((i) => i.name.toLowerCase()));
  if (!taken.has(clean.toLowerCase())) return clean;
  const dot = clean.lastIndexOf(".");
  return dot > 0 ? `${clean.slice(0, dot)}-${tail()}${clean.slice(dot)}` : `${clean}-${tail()}`;
}
const extOf = (name) => (name.match(/\.([a-z0-9]+)$/i) || [, ""])[1].toLowerCase();

// Sends a file where the team keeps them and returns what the row needs.
// `over` is the path of the file it replaces, if any.
async function storeFiles(id, file, thumb, over = null) {
  const facts = { w: thumb.w, h: thumb.h, size: file.size, pages: thumb.pages || null, kind: file.type === "application/pdf" ? "PDF" : "Image" };
  if (ms.on()) {
    // Same kind of file: a new version of the same item, so Microsoft keeps
    // its history. Otherwise a new item under the new file's own name.
    const same = over && isMs(over) && msItems.find((i) => i.id === msId(over));
    const item = same && extOf(same.name) === EXT[file.type] ? await ms.replace(same.id, file, file.type) : await ms.upload(freeName(file.name || `${id}.${EXT[file.type]}`), file, file.type);
    msItems = [...msItems.filter((i) => i.id !== item.id), item];
    const paths = msPaths(item.id);
    // Whoever added it sees the picture drawn in this browser; teammates get Microsoft's.
    state.fileUrls = { ...state.fileUrls, [paths.file]: item.url, [paths.thumb]: URL.createObjectURL(thumb.blob) };
    return { ...paths, ...facts };
  }
  // The name ends in a few random letters, so a replaced file never shows an
  // old copy the browser kept.
  const stem = `${id}-${tail()}`;
  const paths = { file: `files/${stem}.${EXT[file.type]}`, thumb: `thumbs/${stem}.jpg` };
  await backend.putFile("documents", paths.file, file, file.type);
  try { await backend.putFile("documents", paths.thumb, thumb.blob, "image/jpeg"); } catch (err) {
    backend.removeFiles("documents", [paths.file]).catch(() => {});
    throw err;
  }
  // Whoever added it sees it at once, from the copy already in the browser.
  state.fileUrls = { ...state.fileUrls, [paths.file]: URL.createObjectURL(file), [paths.thumb]: URL.createObjectURL(thumb.blob) };
  return { ...paths, ...facts };
}
// Takes files away from wherever they are kept. In Microsoft 365 that means the recycle bin.
async function dropFiles(paths) {
  const stored = paths.filter((p) => p && !isMs(p));
  const items = [...new Set(paths.filter(isMs).map(msId))];
  if (stored.length) await backend.removeFiles("documents", stored);
  for (const id of items) { await ms.remove(id); msItems = msItems.filter((i) => i.id !== id); }
}

export async function addDocument(file, thumb, details) {
  const id = `${slug(details.title)}-${tail()}`;
  let stored;
  try { stored = await storeFiles(id, file, thumb); } catch (err) { console.error(err); return null; }
  const row = await create("documents", { id, ...details, ...stored, date: today(), archive: false });
  if (!row) dropFiles([stored.file, stored.thumb]).catch(() => {});
  return row;
}
// A new version of the same document: it keeps its place, its pins and its details.
export async function replaceDocumentFile(id, file, thumb) {
  const doc = byId("documents", id);
  if (!doc || doc.unfiled) return false;
  let stored;
  try { stored = await storeFiles(id, file, thumb, doc.file); } catch (err) { console.error(err); return false; }
  const done = await update("documents", id, { ...stored, date: today() });
  // Whichever copy lost goes, unless it is the very item that was just given a new version.
  const [gone, kept] = done ? [[doc.file, doc.thumb], [stored.file, stored.thumb]] : [[stored.file, stored.thumb], [doc.file, doc.thumb]];
  dropFiles(gone.filter((p) => !kept.includes(p))).catch((err) => console.warn(err));
  return done;
}
export async function removeDocument(id) {
  const doc = byId("documents", id);
  if (!doc) return false;
  if (doc.unfiled || isMs(doc.file)) {
    // The file first: a row with no file is tidy, a file with no row would come back as "new".
    try { await dropFiles([doc.file]); } catch (err) { console.error(err); toast("Microsoft didn't remove the file, so nothing was changed."); return false; }
    if (doc.unfiled) { state.documents = state.documents.filter((d) => d.id !== id); emit(); return true; }
    return remove("documents", id);
  }
  if (!(await remove("documents", id))) return false;
  dropFiles([doc.file, doc.thumb]).catch((err) => console.warn(err));
  return true;
}
// Saves the details of a document, giving a file found in SharePoint its row the first time.
export async function saveDocument(doc, values) {
  if (!doc.unfiled) return update("documents", doc.id, values);
  const { unfiled: _, ...row } = { ...doc, ...values };
  state.documents = state.documents.filter((d) => d.id !== doc.id);
  return Boolean(await create("documents", row));
}

// Documents still kept in the database's storage, and the one-off move of
// them into Microsoft 365. Each file is copied, checked, then the row is
// pointed at the new copy and the old one removed. Returns how many moved.
export const documentsToMove = () => (state.files.connected ? state.documents.filter((d) => !d.unfiled && !isMs(d.file) && state.fileUrls[d.file]) : []);
export async function moveToMicrosoft(onStep = () => {}) {
  const todo = documentsToMove();
  let moved = 0;
  for (const doc of todo) {
    onStep(moved, todo.length, doc);
    try {
      const res = await fetch(state.fileUrls[doc.file]);
      if (!res.ok) throw new Error("The stored file couldn't be opened");
      const blob = await res.blob();
      const item = await ms.upload(freeName(`${doc.title}.${extOf(doc.file) || "pdf"}`), blob, blob.type);
      if (item.size !== blob.size) { await ms.remove(item.id).catch(() => {}); throw new Error("The copy didn't match"); }
      msItems = [...msItems, item];
      const paths = msPaths(item.id);
      state.fileUrls = { ...state.fileUrls, [paths.file]: item.url, [paths.thumb]: state.fileUrls[doc.thumb] };
      if (!(await update("documents", doc.id, paths))) { await ms.remove(item.id).catch(() => {}); msItems = msItems.filter((i) => i.id !== item.id); continue; }
      await backend.removeFiles("documents", [doc.file, doc.thumb]).catch((err) => console.warn(err));
      moved++;
    } catch (err) { console.error(err); }
  }
  onStep(moved, todo.length, null);
  return { moved, total: todo.length };
}

// ---------- pinned documents: each person's own ----------
// Until someone pins or unpins anything they see the starting three. After
// that the list is theirs alone. Signed in, it is kept on their profile. In
// preview (or before the hub knows who is looking) it is kept in this browser,
// separately for each person viewed.
const pinKey = () => "pins:" + (state.me.id || "shared");
const pinsOnProfile = () => state.mode === "live" && Boolean(state.me.id);
export function pinnedDocs() {
  let ids = null;
  if (pinsOnProfile()) ids = byId("people", state.me.id)?.pinned_docs ?? null;
  else { try { ids = JSON.parse(localStorage.getItem(pinKey()) || "null"); } catch { ids = null; } }
  if (!Array.isArray(ids)) ids = state.documents.filter((d) => d.top).sort((a, b) => a.top - b.top).map((d) => d.id);
  return ids.filter((id) => state.documents.some((d) => d.id === id));
}
export function togglePin(id) {
  const now = pinnedDocs();
  const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
  if (pinsOnProfile()) return update("people", state.me.id, { pinned_docs: next });
  try { localStorage.setItem(pinKey(), JSON.stringify(next)); } catch { /* storage may be blocked */ }
  emit();
}

// ---------- pinned deals, projects and tasks: each person's own ----------
// One list of "kind:id" keys, so a pin made on any screen shows on every
// other. Signed in, it is kept on the person's profile once the people table
// has the `pins` column; until then, and in preview, it is kept in this browser.
const PIN_TABLE = { deal: "deals", project: "projects", task: "tasks" };
const workPinKey = () => "work-pins:" + (state.me.id || "shared");
const pinsOnRow = () => pinsOnProfile() && "pins" in (byId("people", state.me.id) || {});
function pinKeys() {
  let keys = null;
  if (pinsOnRow()) keys = byId("people", state.me.id).pins;
  else { try { keys = JSON.parse(localStorage.getItem(workPinKey()) || "null"); } catch { keys = null; } }
  return Array.isArray(keys) ? keys : [];
}
export const isPinned = (kind, id) => pinKeys().includes(kind + ":" + id);
// This person's pinned records of one kind, in the order they pinned them.
export const pinned = (kind) => pinKeys().filter((k) => k.startsWith(kind + ":")).map((k) => byId(PIN_TABLE[kind], k.slice(kind.length + 1))).filter(Boolean);
export function togglePinned(kind, id) {
  const key = kind + ":" + id;
  const now = pinKeys();
  // Keys whose record is gone are dropped on the way.
  const alive = (k) => { const i = k.indexOf(":"); return Boolean(byId(PIN_TABLE[k.slice(0, i)] || "", k.slice(i + 1))); };
  const next = (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]).filter(alive);
  if (pinsOnRow()) return update("people", state.me.id, { pins: next });
  try { localStorage.setItem(workPinKey(), JSON.stringify(next)); } catch { /* storage may be blocked */ }
  emit();
}

// ---------- lookups ----------
export const byId = (table, id) => (id ? state[table].find((r) => r.id === id) : null) || null;
export const personName = (id) => byId("people", id)?.name || "";
export const teamName = (id) => byId("teams", id)?.name || "";
export const isOpenDeal = (d) => d.stage !== "signed" && d.stage !== "closed";
export const dealsForPerson = (id) => state.deals.filter((d) => d.owner_id === id || (d.people_ids || []).includes(id));
export const dealsForContact = (id) => state.deals.filter((d) => (d.contact_ids || []).includes(id));
export const tasksForPerson = (id) => state.tasks.filter((t) => t.owner_id === id);
export const tasksForProject = (id) => state.tasks.filter((t) => t.project_id === id);
export const projectsForPerson = (id) => state.projects.filter((p) => p.owner_id === id || (p.people_ids || []).includes(id));
export const projectsForDeal = (id) => state.projects.filter((p) => p.deal_id === id);
export const notesFor = (type, id) => state.activity
  .filter((a) => a.entity_type === type && a.entity_id === id)
  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
export const sortByName = (rows) => [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name)));
