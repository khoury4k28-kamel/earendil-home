// Two ways to load and save the hub's data. Both expose the same calls, so the
// screens don't know which one is in use.

import { TABLES } from "./store.js";
import { config } from "./config.js";

const EMPTY = { settings: {}, people: [], teams: [], goals: [], milestones: [], tasks: [], projects: [], deals: [], contacts: [], activity: [] };

// Local preview: reads the private seed file. Nothing is saved.
async function optional(url) {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

export async function previewBackend(seedUrl, { documents, radar } = {}) {
  let seed = EMPTY;
  let seedMissing = false;
  try {
    const res = await fetch(seedUrl, { cache: "no-store" });
    if (!res.ok) throw new Error("Seed file not found");
    seed = { ...EMPTY, ...(await res.json()) };
  } catch (err) {
    console.warn(err);
    seedMissing = true;
  }
  // Documents and the radar are read-only extras; the hub works without them.
  const docs = documents ? await optional(documents) : null;
  if (docs) seed = { ...seed, documents: docs.documents || [], documentsUpdated: docs.updated || null, documentsBase: documents.replace(/[^/]*$/, "") };
  const news = radar ? await optional(radar) : null;
  if (news) seed = { ...seed, radar: news, radarBase: radar.replace(/[^/]*$/, "") };
  return {
    mode: "preview",
    seedMissing,
    me: { email: null, label: "Preview" },
    async loadAll() { return { ...seed, meetings: seed.meetings || [], meetingsReady: true, meetingsOpen: true, meetingsOutlook: true, logs: [], logsReady: true, slack_suggestions: [], slackReady: true, documentsEditable: true }; },
    // Files added in preview live in this browser tab only.
    async signFiles() { return {}; },
    async putFile() {},
    async removeFiles() {},
    async insert() {}, async update() {}, async remove() {}, async setSetting() {}, async askMeeting() {}, async outlookKnown() { return []; },
    // Stand-in connections, so the screen can be tried. These keys open nothing.
    connector: (() => {
      let rows = [];
      const rand = () => crypto.randomUUID().replaceAll("-", "");
      return {
        async list() { return rows; },
        async create(label) {
          const key = "preview_" + rand() + rand();
          const row = { id: rand(), label, hint: key.slice(-4), created_at: new Date().toISOString(), last_used_at: null, expires_at: new Date(Date.now() + 90 * 86400000).toISOString() };
          rows = [...rows, row];
          return { id: row.id, key };
        },
        async remove(id) { rows = rows.filter((r) => r.id !== id); },
      };
    })(),
    onChange() {},
  };
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("The sign-in service couldn't be loaded."));
    document.head.append(s);
  });
}

export async function supabaseClient(config) {
  if (!window.supabase) await loadScript(config.supabaseLib);
  // PKCE: Microsoft hands back a one-time code in "?code=", not tokens in the
  // "#" part of the address, which the hub uses for its own sections.
  return window.supabase.createClient(config.supabaseUrl, config.supabaseKey, { auth: { flowType: "pkce" } });
}

async function ok(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// Live: the Radar's pictures and the documents are files in two private
// storage buckets. Each file is opened through a signed address that works for
// a day and is only handed to people on the team list. Both are extras: if
// either is missing the hub still opens, without that part.
const DAY = 24 * 60 * 60;
async function storedJson(client, bucket, path) {
  const { data, error } = await client.storage.from(bucket).download(path);
  if (error || !data) return null;
  try { return JSON.parse(await data.text()); } catch { return null; }
}
async function signed(client, bucket, paths) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const { data, error } = await client.storage.from(bucket).createSignedUrls(list, DAY);
  if (error || !data) return {};
  return Object.fromEntries(data.filter((r) => r.signedUrl && !r.error).map((r) => [r.path, r.signedUrl]));
}
async function liveRadar(client) {
  const radar = await storedJson(client, "radar", "radar.json");
  if (!radar || !Array.isArray(radar.items)) return null;
  const urls = await signed(client, "radar", radar.items.map((it) => it.thumb));
  // A headline whose picture can't be opened is left out, as everywhere else.
  return { ...radar, items: radar.items.filter((it) => urls[it.thumb]).map((it) => ({ ...it, thumb: urls[it.thumb] })) };
}
// Documents are rows in the database. Until the first ones are moved there,
// the list the upload script left in storage is shown, read-only.
async function liveDocuments(client) {
  const { data: rows, error } = await client.from("documents").select("*");
  if (!error && rows.length) return { documents: rows, editable: true };
  const index = await storedJson(client, "documents", "index.json");
  if (index && Array.isArray(index.documents) && index.documents.length) return { documents: index.documents, updated: index.updated || null, editable: false };
  return { documents: [], editable: !error };
}

// Live: the shared Supabase database. Reads and writes run as the signed-in
// teammate, and the database's own rules decide what is allowed.
export function supabaseBackend(client, user) {
  return {
    mode: "live",
    me: { email: user.email, label: user.email },
    async loadAll() {
      const out = {};
      await Promise.all(TABLES.map(async (t) => { out[t] = await ok(client.from(t).select("*")); }));
      const rows = await ok(client.from("settings").select("*"));
      out.settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      const [radar, docs] = await Promise.all([liveRadar(client).catch(() => null), liveDocuments(client).catch(() => null)]);
      // Meetings are an extra: until their table exists, the calendar shows tasks and dates only.
      try { out.meetings = await ok(client.from("meetings").select("*")); out.meetingsReady = true; } catch { out.meetings = []; out.meetingsReady = false; }
      // Private or public meetings, and asking to join, need two more columns.
      // Someone outside a public meeting is sent only when and where it is and who is in it, never its link or notes.
      try {
        const mine = new Set(out.meetings.map((m) => m.id));
        const open = await ok(client.rpc("public_meetings"));
        out.meetings = [...out.meetings, ...open.filter((m) => !mine.has(m.id)).map((m) => ({ ...m, open: true, outline: true, contact_ids: [], asks: [] }))];
        out.meetingsOpen = out.meetingsReady;
      } catch { out.meetingsOpen = false; }
      // Meetings brought in from Outlook carry Outlook's own id for them.
      try { await ok(client.rpc("outlook_known", { p_ids: [] })); out.meetingsOutlook = out.meetingsReady; } catch { out.meetingsOutlook = false; }
      // The Log is an extra too: until its table exists, the hub opens without it.
      try { out.logs = await ok(client.from("logs").select("*")); out.logsReady = true; } catch { out.logs = []; out.logsReady = false; }
      // So is the Slack feed: what it suggests waits in its own table.
      try { out.slack_suggestions = await ok(client.from("slack_suggestions").select("*").eq("status", "open")); out.slackReady = true; } catch { out.slack_suggestions = []; out.slackReady = false; }
      if (radar) out.radar = radar;
      if (docs) { out.documents = docs.documents; out.documentsUpdated = docs.updated || null; out.documentsEditable = docs.editable; }
      return out;
    },
    signFiles: (bucket, paths) => signed(client, bucket, paths),
    async putFile(bucket, path, blob, type) {
      const { error } = await client.storage.from(bucket).upload(path, blob, { contentType: type, upsert: false, cacheControl: "3600" });
      if (error) throw error;
    },
    async removeFiles(bucket, paths) {
      if (!paths.length) return;
      const { error } = await client.storage.from(bucket).remove(paths);
      if (error) throw error;
    },
    insert: (table, row) => ok(client.from(table).insert(row)),
    update: (table, id, patch) => ok(client.from(table).update(patch).eq("id", id)),
    remove: (table, id) => ok(client.from(table).delete().eq("id", id)),
    setSetting: (key, value) => ok(client.from("settings").upsert({ key, value })),
    // Ask to join a public meeting, or take the ask back. The database only lets a person change their own name on the list.
    // Which of these Outlook meetings are on the hub already, whoever put them there.
    outlookKnown: (ids) => ok(client.rpc("outlook_known", { p_ids: ids.slice(0, 200) })),
    async askMeeting(id, on) { if ((await ok(client.rpc("meeting_ask", { p_meeting: id, p_on: on }))) === false) throw new Error("not allowed"); },
    // Has the reader work out what a log entry means. It saves its suggestion
    // on the entry and returns it; a failure carries a short code.
    // AI-tool connections. The database makes each key and keeps only its
    // fingerprint; a person sees and removes their own connections only.
    connector: {
      list: () => ok(client.from("mcp_keys").select("id, label, hint, created_at, last_used_at, expires_at").order("created_at")),
      create: (label) => ok(client.rpc("mcp_new_key", { p_label: label })),
      remove: (id) => ok(client.from("mcp_keys").delete().eq("id", id)),
    },
    async readLog(id, today) {
      const { data, error } = await client.functions.invoke(config.readLogFunction || "read-log", { body: { log_id: id, today } });
      if (error) {
        let code = "unreachable";
        try { code = (await error.context.json()).error || code; } catch { /* no body: the function wasn't reached */ }
        throw Object.assign(new Error("The entry couldn't be read"), { code });
      }
      return data.proposal;
    },
    // Who has the hub open right now. Each open tab announces itself on a
    // shared channel and the service drops it when the tab closes; nothing is
    // written to the database. "active" is false while the tab is in the background.
    // The channel is private: the database only lets people on the team list
    // join it (the "who is online" rules in supabase/schema.sql). Without that
    // rule the join is refused and the strip shows only the viewer.
    presence(cb) {
      const ch = client.channel("online", { config: { private: true, presence: { key: user.email } } });
      const mine = () => ({ email: user.email, active: !document.hidden });
      ch.on("presence", { event: "sync" }, () => {
        const seen = new Map();
        // What a tab says about itself is not trusted: an entry only counts
        // if its address is text and matches the key it joined under.
        for (const [key, metas] of Object.entries(ch.presenceState())) {
          for (const m of metas) {
            if (typeof m?.email !== "string" || m.email !== key) continue;
            seen.set(key, seen.get(key) || m.active === true);
          }
        }
        cb([...seen].map(([email, active]) => ({ email, active })));
      }).subscribe((status) => { if (status === "SUBSCRIBED") ch.track(mine()); });
      document.addEventListener("visibilitychange", () => { ch.track(mine()); });
    },
    onChange(cb) {
      client.channel("hub").on("postgres_changes", { event: "*", schema: "public" }, cb).subscribe();
    },
  };
}
