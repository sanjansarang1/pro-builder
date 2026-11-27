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

// ---------------------------------------------------------------- phrase codes: SECTION-SUBSECTION-NN
export const DEFAULT_ABBR = {
  "Chemical Inventories": "INV", "AUSTRALIA": "AU", "CANADA": "CA", "PEOPLE'S REPUBLIC OF CHINA": "CN", "EUROPEAN UNION": "EU",
  "SWITZERLAND": "CH", "JAPAN": "JP", "KOREA": "KR", "NEW ZEALAND": "NZ", "PHILIPPINES": "PH", "TAIWAN": "TW", "TURKEY": "TR",
  "UNITED KINGDOM": "UK", "UNITED STATES": "US",
  "Regulation 1223/2009 of 2009-11-30 on Cosmetic Products": "COS", "EU Classification and Labeling/ CMR": "CMR",
  "Plant/ Vegetal Materials": "PLANT", "California\u2019s Safe Drinking Water and Toxic Enforcement Act of 1986 (Proposition 65)": "P65",
  "Consumer Product Safety Improvement Act of 2008 (H.R. 4040)": "CPSIA", "Heavy metals, RoHS, WEEE, Waste packaging, CONEG": "HM",
  "European Chemicals Agency (ECHA) Substances of Concern": "ECHA", "UK REACH (HSE) Substances of Concern": "UKR",
  "Canadian Environmental Protection Act (CEPA) \u201cChallenge\u201d Substances": "CEPA", "Toys": "TOY", "Phthalates": "PHT", "PFAS": "PFAS",
  "Regulatory or Industry Lists": "LIST", "Substances and Chemicals": "SUB", "Introduction": "INTRO", "Substance list": "LIST",
  "Closing note": "CLOSE", "PRO Appendix": "APX", "Customer responsibility and disclaimer": "DISC", "Addresses": "ADDR",
};
const STOP = new Set(["of", "and", "the", "on", "in", "for", "to", "a", "an", "or"]);

/** Suggest an abbreviation for a section title. */
export function suggestAbbr(title) {
  if (DEFAULT_ABBR[title]) return DEFAULT_ABBR[title];
  const words = (title || "").replace(/[^A-Za-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w.toLowerCase()) && !/^\d+$/.test(w));
  if (!words.length) return "SEC";
  if (words.length === 1) return words[0].slice(0, 5).toUpperCase();
  const caps = words.find((w) => /^[A-Z0-9]{2,6}$/.test(w));
  if (caps) return caps;
  return words.map((w) => w[0]).join("").slice(0, 5).toUpperCase();
}

export const cleanAbbr = (s) => (s || "").toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 8);
export const cleanCode = (s) => (s || "").toUpperCase().replace(/[^A-Z0-9-]+/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");

/** "INV-KR" for KOREA under Chemical Inventories; "PFAS" for a top-level section. */
export function codePrefix(L, secId) {
  const byId = new Map(L.sections.map((s) => [s.id, s]));
  const parts = [];
  let s = byId.get(secId);
  while (s) { parts.unshift(s.abbr || suggestAbbr(s.title)); s = byId.get(s.parent); }
  return parts.join("-");
}

/** Next free code in a section: prefix-NN (numbers are never reused, even for retired phrases). */
export function nextCode(L, secId) {
  const prefix = codePrefix(L, secId);
  const used = new Set(L.phrases.map((p) => p.code).filter(Boolean));
  let n = 0;
  for (const p of L.phrases) {
    const m = p.code && p.code.startsWith(prefix + "-") && /^(\d+)$/.exec(p.code.slice(prefix.length + 1));
    if (m) n = Math.max(n, +m[1]);
  }
  let code;
  do { n++; code = `${prefix}-${String(n).padStart(2, "0")}`; } while (used.has(code));
  return code;
}

/** Give every section an abbreviation and every phrase a code. Returns true if anything changed. */
export function ensureCodes(L) {
  let changed = false;
  for (const s of L.sections) if (!s.abbr) {
    const sibs = new Set(L.sections.filter((x) => (x.parent || null) === (s.parent || null) && x.abbr).map((x) => x.abbr));
    let a = suggestAbbr(s.title), base = a, i = 2;
    while (sibs.has(a)) a = base + i++;
    s.abbr = a; changed = true;
  }
  const order = new Map();
  const walk = (parent, acc) => L.sections.filter((x) => (x.parent || null) === parent).sort((a, b) => a.order - b.order)
    .forEach((x) => { order.set(x.id, acc.length); acc.push(x.id); walk(x.id, acc); });
  walk(null, []);
  const todo = L.phrases.filter((p) => !p.code).sort((a, b) => (order.get(a.section) ?? 1e9) - (order.get(b.section) ?? 1e9) || a.order - b.order);
  for (const p of todo) { p.code = nextCode(L, p.section); changed = true; }
  return changed;
}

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
    this.byCode = new Map(L.phrases.filter((p) => p.code).map((p) => [p.code, p]));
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
  /** "PFAS-01 \u00b7 Not formulated with PFAS" */
  name(pid) { const p = this.ph.get(pid); return p ? (p.code ? `${p.code} \u00b7 ${p.label}` : p.label) : ""; }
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
    id: newId("p"), code: nextCode(L, sectionId), section: sectionId, label, order: Math.max(0, ...same.map((p) => p.order)) + 10,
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
