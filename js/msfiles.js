// Document files kept in the company's Microsoft 365 (a SharePoint library),
// reached through Microsoft Graph as the signed-in person. Microsoft decides
// what that person may open; the hub holds no key of its own.
//
// The person connects once per browser: the hub sends them to Microsoft, which
// hands back a one-time code (the single-page-app flow with PKCE, so no secret
// exists anywhere). The token stays in this tab and is renewed quietly.
//
// Where the library is (tenant, app and site ids) is not in this public code:
// it is read from the hub's settings after sign-in.

const GRAPH = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com";
// What the hub asks Microsoft for depends on what is switched on: the document
// library, the person's own calendar (read only), or both.
const SCOPES = { files: "https://graph.microsoft.com/Sites.Selected", calendar: "https://graph.microsoft.com/Calendars.Read" };
const TOKEN = "ms-files";            // this tab: { access, exp, refresh }
const PENDING = "ms-files-pending";  // this tab, while away at Microsoft
const RESULT = "ms-files-result";    // this tab: why the last connect failed
const TRIED = "ms-files-tried";      // this tab: the quiet connect ran once
const KNOWN = "ms-files-known";      // this browser has connected before

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SITE = /^[a-z0-9.-]+,[0-9a-f-]{36},[0-9a-f-]{36}$/i;
const FOLDER = /^[^"*:<>?\\|#%]{1,120}$/;

let cfg = null;
let cal = null;
let driveId = null;

// Settings are typed by a person, and their values end up inside addresses, so
// anything that isn't exactly the expected shape switches the feature off.
export function setup(value) {
  const v = value && typeof value === "object" ? value : {};
  const folder = typeof v.folder === "string" ? v.folder.replace(/^\/+|\/+$/g, "") : "";
  cfg = GUID.test(v.tenant || "") && GUID.test(v.client || "") && SITE.test(v.site || "") && (!folder || FOLDER.test(folder))
    ? { tenant: v.tenant, client: v.client, site: v.site, folder }
    : null;
  driveId = null;
}
export const on = () => Boolean(cfg);
// Reading the person's own Outlook calendar needs only the tenant and the app.
export function setupCalendar(value) {
  const v = value && typeof value === "object" ? value : {};
  cal = GUID.test(v.tenant || "") && GUID.test(v.client || "") ? { tenant: v.tenant, client: v.client } : null;
}
export const calendarOn = () => Boolean(cal);
const app = () => cfg || cal;
const scope = () => [cfg && SCOPES.files, cal && SCOPES.calendar, "offline_access"].filter(Boolean).join(" ");

const read = (store, key) => { try { return JSON.parse(store.getItem(key) || "null"); } catch { return null; } };
const write = (store, key, value) => { try { store.setItem(key, JSON.stringify(value)); } catch { /* storage may be blocked */ } };
const drop = (store, key) => { try { store.removeItem(key); } catch { /* ignore */ } };

const redirectUri = () => new URL("ms.html", location.href.split(/[?#]/)[0]).href;
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

// ---------- connecting ----------
// Leaves for Microsoft. "silent" asks it to come straight back without showing
// anything, which works while the person is still signed in there.
export async function connect({ silent = false, hint = null } = {}) {
  const a = app();
  if (!a) return;
  const verifier = random(48);
  const state = random(18);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  write(sessionStorage, PENDING, { verifier, state, back: location.href, tenant: a.tenant, client: a.client, scope: scope() });
  const query = new URLSearchParams({
    client_id: a.client, response_type: "code", response_mode: "query", redirect_uri: redirectUri(),
    scope: scope(), state, code_challenge: challenge, code_challenge_method: "S256",
  });
  if (hint) query.set("login_hint", hint);
  if (silent) query.set("prompt", "none");
  location.assign(`${LOGIN}/${a.tenant}/oauth2/v2.0/authorize?${query}`);
}

// Once per tab, and only in a browser that has connected before: a first
// connect is always a button, so a set-up mistake can't strand anyone on a
// Microsoft error page when the hub opens.
export function autoConnect(hint) {
  if (!app() || read(sessionStorage, TOKEN) || !read(localStorage, KNOWN) || read(sessionStorage, TRIED)) return false;
  write(sessionStorage, TRIED, 1);
  connect({ silent: true, hint });
  return true;
}

async function tokenRequest(tenant, fields) {
  const res = await fetch(`${LOGIN}/${tenant}/oauth2/v2.0/token`, { method: "POST", body: new URLSearchParams(fields) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw Object.assign(new Error("Microsoft refused the token request"), { code: body.error || "token" });
  write(sessionStorage, TOKEN, { access: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3000) * 1000, refresh: body.refresh_token || null, scope: fields.scope });
  return body.access_token;
}

// Runs on ms.html, the page Microsoft returns to: swaps the one-time code for
// a token, then goes back to where the person was.
export async function finish() {
  const q = new URLSearchParams(location.search);
  const pending = read(sessionStorage, PENDING);
  drop(sessionStorage, PENDING);
  history.replaceState(null, "", location.pathname);
  let problem = "";
  if (!pending || !q.get("state") || q.get("state") !== pending.state) problem = "state";
  else if (q.get("error")) problem = String(q.get("error")).replace(/[^a-z_]/gi, "").slice(0, 40) || "refused";
  else {
    try {
      await tokenRequest(pending.tenant, {
        client_id: pending.client, grant_type: "authorization_code", code: q.get("code") || "",
        redirect_uri: redirectUri(), code_verifier: pending.verifier, scope: pending.scope || `${SCOPES.files} offline_access`,
      });
      write(localStorage, KNOWN, 1);
    } catch (err) { problem = err.code || "token"; }
  }
  write(sessionStorage, RESULT, problem);
  // Only ever back into the hub itself.
  let back = new URL("./", location.href).href;
  try { if (pending && new URL(pending.back).origin === location.origin) back = pending.back; } catch { /* keep the default */ }
  location.replace(back);
}

// Why the last connect didn't work, in plain words; null when it did (or none ran).
export function takeError() {
  const code = read(sessionStorage, RESULT);
  drop(sessionStorage, RESULT);
  if (!code) return null;
  // A quiet connect that needs the person is not an error: the button is there.
  if (["interaction_required", "login_required", "consent_required"].includes(code)) return null;
  if (code === "access_denied") return "Microsoft didn't allow it. Ask your Microsoft 365 admin whether the hub has been given access.";
  return `Microsoft didn't connect (${code}). Try again, or ask a hub admin if it keeps happening.`;
}

let renewing = null;
async function token(need = SCOPES.files) {
  const t = read(sessionStorage, TOKEN);
  const a = app();
  if (!t || !a) return null;
  // A token from before something was switched on doesn't cover it: the person connects again.
  const has = t.scope || `${SCOPES.files} offline_access`;
  if (!has.split(" ").includes(need)) return null;
  if (t.exp - Date.now() > 60000) return t.access;
  if (!t.refresh) { drop(sessionStorage, TOKEN); return null; }
  renewing = renewing || tokenRequest(a.tenant, { client_id: a.client, grant_type: "refresh_token", refresh_token: t.refresh, scope: has })
    .catch(() => { drop(sessionStorage, TOKEN); return null; })
    .finally(() => { renewing = null; });
  return renewing;
}
export const connected = async (kind = "files") => Boolean(await token(SCOPES[kind]));
export function forget() { drop(sessionStorage, TOKEN); drop(sessionStorage, TRIED); drop(localStorage, KNOWN); }

// ---------- the library ----------
async function graph(path, { method = "GET", body = null, type = null, headers = {}, need = SCOPES.files } = {}) {
  const access = await token(need);
  if (!access) throw Object.assign(new Error("Not connected to Microsoft"), { code: "disconnected" });
  const res = await fetch(path.startsWith("https://") ? path : GRAPH + path, {
    method, body, headers: { Authorization: "Bearer " + access, ...(type ? { "Content-Type": type } : {}), ...headers },
  });
  if (res.status === 401) drop(sessionStorage, TOKEN);
  if (!res.ok) throw Object.assign(new Error(`Microsoft answered ${res.status}`), { code: res.status });
  return res.status === 204 ? null : res.json();
}
// Reads from the signed-in person's own calendar. Times come back in UTC.
export const calendarGet = (path) => graph(path, { need: SCOPES.calendar, headers: { Prefer: 'outlook.timezone="UTC"' } });
async function drive() {
  if (!driveId) driveId = (await graph(`/sites/${cfg.site}/drive?$select=id`)).id;
  return driveId;
}
const enc = (path) => path.split("/").map(encodeURIComponent).join("/");
const FIELDS = "$select=id,name,size,webUrl,file,lastModifiedDateTime";
const item = (i) => ({ id: i.id, name: i.name, size: i.size || 0, url: i.webUrl, type: i.file?.mimeType || "", modified: i.lastModifiedDateTime || null });

// Every file in the library's folder (not in folders under it).
export async function list() {
  const d = await drive();
  let next = cfg.folder ? `/drives/${d}/root:/${enc(cfg.folder)}:/children?${FIELDS}&$top=200` : `/drives/${d}/root/children?${FIELDS}&$top=200`;
  const out = [];
  // Follows Microsoft's "next page" links, which must point back at Graph.
  for (let page = 0; next && page < 20; page++) {
    const data = await graph(next);
    out.push(...(data.value || []).filter((i) => i.file).map(item));
    next = typeof data["@odata.nextLink"] === "string" && data["@odata.nextLink"].startsWith(GRAPH + "/") ? data["@odata.nextLink"] : null;
  }
  return out;
}

// The picture Microsoft draws for a file: { url, w, h }, or null if it has
// none (yet). The address it gives is short-lived, so the picture is copied
// into this tab; if that copy is refused, the address is used as it is.
export async function thumb(id) {
  let t;
  try { t = await graph(`/drives/${await drive()}/items/${encodeURIComponent(id)}/thumbnails/0/large`); } catch { return null; }
  if (!t || !t.url) return null;
  let url = t.url;
  try {
    const res = await fetch(t.url);
    if (res.ok) url = URL.createObjectURL(await res.blob());
  } catch { /* use the address itself */ }
  return { url, w: t.width || null, h: t.height || null };
}

export async function upload(name, blob, type) {
  const path = (cfg.folder ? cfg.folder + "/" : "") + name;
  return item(await graph(`/drives/${await drive()}/root:/${enc(path)}:/content`, { method: "PUT", body: blob, type: type || "application/octet-stream" }));
}
// A new version of the same file. Microsoft keeps the earlier ones in the file's history.
export async function replace(id, blob, type) {
  return item(await graph(`/drives/${await drive()}/items/${encodeURIComponent(id)}/content`, { method: "PUT", body: blob, type: type || "application/octet-stream" }));
}
// Goes to the site's recycle bin, where an admin can bring it back.
export async function remove(id) {
  await graph(`/drives/${await drive()}/items/${encodeURIComponent(id)}`, { method: "DELETE" });
}
