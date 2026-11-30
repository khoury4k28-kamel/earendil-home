// Connect an AI tool to the hub.
//
// An AI tool that speaks the Model Context Protocol (MCP) can read the hub:
// projects, tasks, people, contacts, notes and the list of documents. It can
// change nothing, and it never sees anyone's Log. Each tool gets a key of its
// own, made here. The key is shown once; the database keeps only its
// fingerprint. Removing a connection stops its key at once.
//
// The other end is supabase/functions/hub-mcp.

import { h, toast, openDialog, fmtDate, ago } from "./ui.js";
import { state, connector } from "./store.js";
import { config } from "./config.js";

// Where the tool connects. Empty until the function is deployed and its
// address is set in config.js; preview shows a stand-in so the screen can be tried.
function address() {
  if (config.connectorFunction) return `${config.supabaseUrl}/functions/v1/${config.connectorFunction}`;
  return state.mode === "preview" ? "https://example.invalid/functions/v1/hub-connector" : "";
}

function copyButton(text, label = "Copy") {
  const b = h("button", { class: "btn btn--small", type: "button" }, label);
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Select and copy"; }
    setTimeout(() => { b.textContent = label; }, 1600);
  });
  return b;
}
function copyRow(label, value, note) {
  return h("div", { class: "conn__field" },
    h("div", { class: "conn__label" }, label, note && h("span", { class: "muted" }, " · " + note)),
    h("div", { class: "conn__value" }, h("code", { class: "conn__code" }, value), copyButton(value)));
}
// The settings most tools ask for, ready to paste.
const snippet = (url, key) => JSON.stringify({ mcpServers: { "company-hub": { url, headers: { Authorization: "Bearer " + key } } } }, null, 2);

export function openConnect() {
  const api = connector();
  const url = address();
  const box = h("div", { class: "conn" });
  let keys = null;      // null while loading
  let fresh = null;     // the key just made: shown this once
  let problem = "";

  const paint = () => {
    const kids = [
      h("p", null, "Lets an AI tool read the hub: projects, tasks, people, contacts, notes and the list of documents. It can't change anything, and it never sees anyone's Log."),
    ];
    if (!api || !url) {
      kids.push(h("div", { class: "empty" }, h("div", null, h("b", null, "The connector isn't switched on yet."), " It needs its function and its address in the hub's settings.")));
      box.replaceChildren(...kids);
      return;
    }
    if (fresh) {
      kids.push(h("section", { class: "conn__new" },
        h("div", { class: "h3" }, "Add this to your AI tool"),
        copyRow("Address", url),
        copyRow("Key", fresh.key, "shown once, copy it now"),
        h("div", { class: "conn__field" },
          h("div", { class: "conn__label" }, "Or paste the whole setting", h("span", { class: "muted" }, " · for tools that take a settings file")),
          h("div", { class: "conn__value conn__value--tall" }, h("pre", { class: "conn__code" }, snippet(url, fresh.key)), copyButton(snippet(url, fresh.key)))),
        h("div", { class: "muted small" }, "Treat the key like a password: anyone who has it can read the hub. Whatever the tool reads is sent to that tool's AI provider.")));
    }
    if (problem) kids.push(h("div", { class: "form-error" }, problem));
    if (keys === null) kids.push(h("div", { class: "muted" }, "Loading…"));
    else if (keys.length) {
      kids.push(h("div", { class: "eyebrow" }, "Your connections"),
        h("ul", { class: "conn__list" }, keys.map((k) => {
          const over = new Date(k.expires_at) < new Date();
          return h("li", { class: "conn__row" },
            h("div", { class: "conn__main" },
              h("div", null, h("b", null, k.label), h("span", { class: "muted" }, " · key ends " + (k.hint || "…"))),
              h("div", { class: "muted small" }, [
                k.last_used_at ? "Last used " + ago(k.last_used_at) : "Not used yet",
                over ? "Expired " + fmtDate(k.expires_at.slice(0, 10)) : "Works until " + fmtDate(k.expires_at.slice(0, 10)),
              ].join(" · "))),
            h("button", { class: "quiet", type: "button", onclick: () => drop(k) }, "Remove"));
        })));
    }
    const name = h("input", { class: "input", id: "conn-name", type: "text", maxlength: "60", placeholder: "Which tool is it for? e.g. Cursor", "aria-label": "Name for this connection" });
    const go = () => make(name.value);
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    kids.push(h("div", { class: "conn__add" }, name, h("button", { class: "btn btn--primary", type: "button", onclick: go }, keys && keys.length ? "Add a connection" : "Create a key")));
    box.replaceChildren(...kids);
  };

  const load = async () => {
    try { keys = await api.list(); } catch (err) { console.warn(err); keys = []; problem = "The connector isn't set up in the database yet."; }
    paint();
  };
  const make = async (label) => {
    problem = "";
    try { fresh = await api.create(label.trim() || "AI tool"); await load(); }
    catch (err) { console.warn(err); problem = /too many/.test(String(err?.message)) ? "You have ten connections already. Remove one first." : "The key couldn't be made."; paint(); }
  };
  const drop = async (k) => {
    try { await api.remove(k.id); if (fresh && fresh.id === k.id) fresh = null; toast(`"${k.label}" removed. Its key no longer works.`); await load(); }
    catch (err) { console.warn(err); problem = "That connection couldn't be removed."; paint(); }
  };

  paint();
  openDialog({ title: "Connect an AI tool", body: box });
  if (api && url) load();
}
