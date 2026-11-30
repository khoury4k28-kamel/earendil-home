// Who leads what, read from the Teams tab: the teams there (each with a lead
// and members) and the reporting lines of the corporate structure. The
// calendar uses it to decide whose calendars a person sees and who may put
// things on a team's or the company's.

import { state, byId, sortByName } from "./store.js";

const first = (name) => String(name || "").trim().split(/\s+/)[0] || "";
const hasLines = () => state.people.some((p) => p.reports_to && byId("people", p.reports_to));

// A team read from the reporting lines is named after the role its people
// share (say "Design"), when two or more of them have the same one. Otherwise it is
// named after its lead. Adding the team on the Teams tab, with the same lead,
// gives it whatever name is typed there.
function sharedRole(reports) {
  const roles = reports.map((r) => String(r.title || "").trim());
  return reports.length > 1 && roles[0] && roles.every((r) => r.toLowerCase() === roles[0].toLowerCase()) ? roles[0] : "";
}

// Every team: the ones on the Teams tab, then one for each person who has
// people reporting to them (that person and their direct reports), unless a
// team on the Teams tab already has them as its lead.
export function allTeams() {
  const out = state.teams.map((t) => ({
    key: t.id, name: t.name, lead: byId("people", t.lead_id) ? t.lead_id : null,
    members: [...new Set([t.lead_id, ...state.people.filter((p) => p.team_id === t.id).map((p) => p.id)].filter((id) => byId("people", id)))],
  }));
  const leads = new Set(out.map((t) => t.lead).filter(Boolean));
  for (const p of sortByName(state.people)) {
    const reports = state.people.filter((x) => x.reports_to === p.id && x.id !== p.id);
    if (!reports.length || leads.has(p.id)) continue;
    out.push({ key: "line:" + p.id, name: sharedRole(reports) || `${first(p.name)}'s team`, lead: p.id, members: [p.id, ...sortByName(reports).map((r) => r.id)] });
  }
  return out;
}
export const teamByKey = (key) => allTeams().find((t) => t.key === key) || null;
// The teams a person is in or leads, the ones they lead first.
export const teamsOf = (personId) => (personId ? allTeams().filter((t) => t.members.includes(personId)).sort((a, b) => (b.lead === personId) - (a.lead === personId)) : []);
export const leadsTeam = (personId, key) => Boolean(personId && teamByKey(key)?.lead === personId);

// The company's leads: the people at the top of the corporate structure, who
// report to nobody. Until any reporting line is set, nobody can be told
// apart, so everyone counts.
export function companyLeads() {
  if (!hasLines()) return sortByName(state.people);
  return sortByName(state.people.filter((p) => !p.reports_to || !byId("people", p.reports_to)));
}
export const isCompanyLead = (personId) => Boolean(personId && companyLeads().some((p) => p.id === personId));
