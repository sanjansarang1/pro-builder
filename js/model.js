// Data model helpers. library.json = template + phrase library + settings; products.json = products.

export const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
export const newId = (prefix) => prefix + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);

export class UserError extends Error {}

export function approvedOf(ph) { return ph.versions.find((v) => v.status === "approved") || null; }
export function draftOf(ph) {
  for (let i = ph.versions.length - 1; i >= 0; i--) if (ph.versions[i].status === "draft") return ph.versions[i];
  return null;
}
export function latestOf(ph) { return ph.versions[ph.versions.length - 1]; }

/** Read-only index over a library object. */
export class Lib {
  constructor(L) {
    this.L = L;
    this.settings = L.settings || {};
    this.sec = new Map(L.sections.map((s) => [s.id, s]));
    this.children = new Map();
    for (const s of [...L.sections].sort((a, b) => a.order - b.order)) {
      const k = s.parent || null;
      if (!this.children.has(k)) this.children.set(k, []);
      this.children.get(k).push(s);
    }
    this.ph = new Map(L.phrases.map((p) => [p.id, p]));
    this.bySection = new Map();
    for (const p of [...L.phrases].sort((a, b) => a.order - b.order)) {
      if (!this.bySection.has(p.section)) this.bySection.set(p.section, []);
      this.bySection.get(p.section).push(p);
    }
  }
  kids(id) { return this.children.get(id || null) || []; }
  phrasesOf(secId) { return this.bySection.get(secId) || []; }
  isLeaf(id) { return this.kids(id).length === 0; }
  path(id) {
    const parts = [];
    let s = this.sec.get(id);
    while (s) { parts.unshift(s.title); s = this.sec.get(s.parent); }
    return parts.join(" › ");
  }
  flat(includeInactive = false, parent = null, depth = 0, out = []) {
    for (const s of this.kids(parent)) {
      if (!includeInactive && !s.active) continue;
      out.push([s, depth]);
      this.flat(includeInactive, s.id, depth + 1, out);
    }
    return out;
  }
  approved(pid) { const p = this.ph.get(pid); return p ? approvedOf(p) : null; }
  draft(pid) { const p = this.ph.get(pid); return p ? draftOf(p) : null; }
  bestText(pid) { const v = this.approved(pid) || this.draft(pid); return v ? v.text : ""; }
}

// ---------------------------------------------------------------- mutations on plain objects

export function addVersion(ph, text, who, reason = "", approve = false) {
  for (const v of ph.versions) if (v.status === "draft") v.status = "superseded";
  const n = Math.max(0, ...ph.versions.map((v) => v.n)) + 1;
  const v = { n, text, status: "draft", reason, by: who, at: nowIso(), approvedBy: null, approvedAt: null };
  ph.versions.push(v);
  if (approve) approveVersion(ph, n, who);
  return v;
}

export function approveVersion(ph, n, who) {
  const v = ph.versions.find((x) => x.n === n);
  if (!v || v.status !== "draft") throw new UserError("That version is no longer a pending draft.");
  for (const x of ph.versions) if (x.status === "approved") x.status = "superseded";
  v.status = "approved";
  v.approvedBy = who;
  v.approvedAt = nowIso();
  return v;
}

export function createPhrase(L, sectionId, label, text, who, { reason = "Created", approve = false, defaultInclude = false } = {}) {
  const same = L.phrases.filter((p) => p.section === sectionId);
  const ph = {
    id: newId("p"), section: sectionId, label, order: Math.max(0, ...same.map((p) => p.order)) + 10,
    defaultInclude, retired: false, created: nowIso(), versions: [],
  };
  addVersion(ph, text, who, reason, approve);
  L.phrases.push(ph);
  return ph;
}

export function canApprove(settings, version, me) {
  if (!version) return [false, "No draft"];
  const approvers = (settings.approvers || []).map((x) => x.toLowerCase());
  if (approvers.length && !approvers.includes((me || "").toLowerCase())) return [false, "Only listed approvers can approve (Settings)."];
  if (settings.fourEyes && version.by === me) return [false, "Four-eyes rule: someone other than the author must approve."];
  return [true, ""];
}

export function slug(s) {
  return (s || "").replace(/®/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "product";
}

export function usageCounts(P, includeArchived = false) {
  const c = new Map();
  for (const p of P.products) {
    if (p.archived && !includeArchived) continue;
    for (const ids of Object.values(p.picks || {})) for (const id of ids) c.set(id, (c.get(id) || 0) + 1);
  }
  return c;
}

export function nextRevision(p) {
  const issued = Math.max(0, ...(p.issued || []).map((d) => d.rev));
  return Math.max(issued, p.baseRevision || 0) + 1;
}

export function lastIssue(p) {
  const list = p.issued || [];
  return list.length ? list[list.length - 1] : null;
}
