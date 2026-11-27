// Import existing PRO PDFs: extract text with pdf.js, find sections, match wording to the phrase library.
// Identical wording (ignoring line breaks / PDF punctuation glitches) is linked; anything else becomes a NEW DRAFT.
import { PH_RE, fill, toPlain } from "./doc.js";
import { createPhrase, newId, nowIso } from "./model.js";
import { ratio, punctOnly, wordDiff } from "./textutil.js";

const BULLETS = "•●▪‣·\u007f";
const BULLET_LINE = new RegExp("^\\s*[" + BULLETS + "]\\s*");
const LONE_BULLET = new RegExp("^[" + BULLETS + "]$");
const JUNK = [
  /^Product Regulatory Overview \(PRO\)\s*$/i, /^Chemical Control\s*[–-]\s*Chem Compliance\s*$/i, /^_{4,}\s*$/,
  /^Revision\s+\d+(\s+\d+)?(\s+Date issued:.*)?\s*$/i, /^Date issued:.*$/i, /^\d{1,3}$/, /^Page \d+( of \d+)?$/i,
  /^PREVIEW\s*[–-]\s*NOT ISSUED$/i, /^DRAFT WORDING\s*[–-]\s*NOT APPROVED$/i,
];
const FOOTNOTE = /^\s*1\s*(Note:.*)$/;

export const unify = (s) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/ /g, " ").replace(/­/g, "");
export const norm = (s) => unify(s).replace(/\s+/g, " ").trim().toLowerCase().replace(/:+$/, "").trim();
export function cmpForm(s) {
  const lines = s.split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s+/, "").replace(BULLET_LINE, ""));
  return unify(lines.join(" ")).toLowerCase().replace(/\*\*/g, "").replace(/\^/g, "").replace(new RegExp("[\\s" + BULLETS + "]", "g"), "");
}
const isBullet = (l) => BULLET_LINE.test(l);
const stripBullet = (l) => l.replace(BULLET_LINE, "").trim();
const joinLine = (prev, cur) => (prev.endsWith("-") ? prev + cur : prev + " " + cur);

export function reconstruct(lines) {
  if (!lines.length) return "";
  const maxlen = Math.max(...lines.map((l) => l.length));
  const paras = [];
  let lastRaw = "";
  for (const l of lines) {
    if (isBullet(l)) paras.push("- " + stripBullet(l));
    else if (!paras.length) paras.push(l);
    else {
      const prev = paras[paras.length - 1];
      const newPara = l.startsWith("http") || lastRaw.startsWith("http") || l.startsWith("(SELECT")
        || (/[.:)]\s*$/.test(prev) && /^[A-Z]/.test(l) && lastRaw.length < 0.85 * maxlen)
        || (prev.startsWith("- ") && /\.\s*$/.test(prev) && /^[A-Z]/.test(l));
      if (newPara) paras.push(l); else paras[paras.length - 1] = joinLine(prev, l);
    }
    lastRaw = l;
  }
  return paras.join("\n");
}

function extractPlaceholders(templateText, body, fields) {
  const t = unify(toPlain(templateText));
  const names = [...t.matchAll(PH_RE)].map((m) => m[1]).filter((k) => !fields[k]);
  if (!names.length) return {};
  const lit = (s) => [...s].filter((c) => !/\s/.test(c)).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*");
  let pat = "", last = 0;
  const seen = new Set();
  for (const m of t.matchAll(PH_RE)) {
    const k = m[1];
    pat += lit(t.slice(last, m.index)) + "\\s*";
    if (fields[k]) pat += lit(String(fields[k]));
    else if (seen.has(k)) pat += `\\k<${k}>`;
    else { pat += `(?<${k}>.{1,80}?)`; seen.add(k); }
    pat += "\\s*";
    last = m.index + m[0].length;
  }
  pat += lit(t.slice(last));
  try {
    const m = new RegExp(pat, "s").exec(unify(body));
    return m && m.groups ? Object.fromEntries(Object.entries(m.groups).map(([k, v]) => [k, v.trim()])) : {};
  } catch { return {}; }
}

// ---------------------------------------------------------------- PDF -> pages of lines (pdf.js)

export async function pdfToPages(bytes) {
  const pdfjs = window.pdfjsLib;
  const pdf = await pdfjs.getDocument({ data: bytes }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const items = tc.items.filter((it) => it.str !== undefined && it.str !== "")
      .map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.transform[3]) || it.height || 10 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines.find((L) => Math.abs(L.y - it.y) <= Math.max(2, 0.45 * Math.max(L.h, it.h)));
      if (line) line.items.push(it); else lines.push({ y: it.y, h: it.h, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y);
    pages.push(lines.map((L) => {
      L.items.sort((a, b) => a.x - b.x);
      let out = "", end = null;
      for (const it of L.items) {
        if (end !== null && it.x - end > 0.15 * it.h && !out.endsWith(" ") && !it.s.startsWith(" ")) out += " ";
        out += it.s;
        end = it.x + it.w;
      }
      return out.replace(/\s+/g, " ").trim();
    }).filter(Boolean).join("\n"));
  }
  return pages;
}

export function parsePages(pages) {
  const full = pages.join("\n");
  const meta = { revision: 0, issueDate: "", company: "", covered: [], footnote: "" };
  let m = /Revision\s+(\d+)/.exec(full);
  if (m) meta.revision = +m[1];
  m = /Date issued:\s*([A-Za-z]+\.?\s+\d{1,2},\s*\d{4}|[\d/.-]{8,10})/.exec(full);
  if (m) meta.issueDate = m[1].replace(/\s+/g, " ").trim();
  const raw = [];
  pages.forEach((txt, pi) => {
    let skipName = false;
    for (const l of txt.split(/\r?\n/)) {
      const s = l.trim();
      if (!s) continue;
      const fm = FOOTNOTE.exec(s);
      if (fm && pi === 0 && !meta.footnote) { meta.footnote = fm[1].trim(); continue; }
      if (JUNK.some((r) => r.test(s))) {
        if (/^product regulatory overview/i.test(s) && pi > 0) skipName = true;
        continue;
      }
      if (skipName) { skipName = false; continue; }
      if (raw.length && LONE_BULLET.test(raw[raw.length - 1])) { raw[raw.length - 1] = "• " + s; continue; }
      raw.push(s);
    }
  });
  let bodyStart = 0;
  const ci = raw.slice(0, 40).findIndex((l) => /^Company\b/.test(l));
  const pi = raw.slice(0, 40).findIndex((l) => /^Products covered\b/.test(l));
  const ni = raw.slice(0, 60).findIndex((l) => l.includes("refer to this table"));
  if (ci >= 0 && pi >= 0) {
    const comp = [raw[ci].slice(7).replace(/^[\s:]+/, ""), ...raw.slice(ci + 1, pi)].join(" ").trim();
    meta.company = comp.replace(/\s*1$/, "").trim();
    const end = ni >= 0 ? ni : pi + 2;
    let cov = [raw[pi].slice(16).replace(/^[\s:]+/, ""), ...raw.slice(pi + 1, end)].filter(Boolean);
    meta.covered = cov.map((c) => c.replace(new RegExp("\\s*[" + BULLETS + "]?\\s*Please note.*$"), "").trim()).filter((c) => c && !isBullet(c));
    bodyStart = ni >= 0 ? ni + 1 : end;
  }
  meta.lines = raw.slice(bodyStart);
  meta.name = meta.covered[0] || "";
  return meta;
}

// ---------------------------------------------------------------- matching

export class Importer {
  /** L, P: plain library / products objects (mutated). makeLib: L -> Lib. */
  constructor(L, P, makeLib, who, { linkNear = false, updateExisting = false } = {}) {
    Object.assign(this, { L, P, makeLib, who, linkNear, updateExisting });
    this.lib = makeLib(L);
  }

  candidates(secId) { return this.lib.phrasesOf(secId).filter((p) => !p.retired); }

  newPhrase(sec, text, label, closest) {
    const name = this.fields.product_name;
    if (name) text = text.split(name).join("{product_name}");
    let reason = `Imported from ${this.filename}`;
    if (closest && closest[0]) reason += ` (closest existing option: “${closest[0].label}”, ${(closest[1] * 100).toFixed(1)}% similar)`;
    const ph = createPhrase(this.L, sec.id, label.slice(0, 120), text, this.who, { reason });
    this.lib = this.makeLib(this.L);
    this.newPhrases++;
    return ph;
  }

  decide(bodyC, candC, r, near) {
    if (r >= 0.99999 || (r >= near && punctOnly(bodyC, candC))) return "exact";
    if (r >= near && this.linkNear) return "near";
    return null;
  }

  entry(sec, outcome, extra = {}) { this.entries.push({ path: this.lib.path(sec.id), sectionId: sec.id, outcome, ...extra }); }
  assign(sec, pid) { this.picks.push([sec.id, pid]); }

  single(sec, lines) {
    const body = reconstruct(lines), bodyC = cmpForm(body);
    let best = null, bestR = 0, bestExtra = {}, bestPlain = "";
    for (const p of this.candidates(sec.id)) {
      const t = this.lib.bestText(p.id);
      PH_RE.lastIndex = 0;
      const extra = /\{[A-Za-z0-9_]+\}/.test(t) ? extractPlaceholders(t, body, this.fields) : {};
      const plain = toPlain(fill(t, { ...this.fields, ...extra }));
      const r = ratio(bodyC, cmpForm(plain));
      if (r > bestR) { best = p; bestR = r; bestExtra = extra; bestPlain = plain; }
    }
    const kind = best ? this.decide(bodyC, cmpForm(bestPlain), bestR, 0.97) : null;
    const diff = best && bestR < 0.99999 ? wordDiff(bestPlain, toPlain(body)) : "";
    if (kind) {
      Object.assign(this.fields, bestExtra);
      this.assign(sec, best.id);
      this.entry(sec, kind === "exact" ? "matched" : "near", { phraseId: best.id, label: best.label, score: bestR, diff, draft: !this.lib.approved(best.id) });
    } else {
      const ph = this.newPhrase(sec, body, `Imported – ${this.fields.product_name}`, [best, bestR]);
      this.assign(sec, ph.id);
      this.entry(sec, "new", { phraseId: ph.id, label: ph.label, closest: best ? best.label : null, closestId: best ? best.id : null, score: bestR, diff: bestR >= 0.6 ? diff : "" });
    }
  }

  bulletList(sec, lines) {
    const items = [];
    for (const l of lines) {
      if (isBullet(l)) items.push(stripBullet(l));
      else if (items.length) items[items.length - 1] = joinLine(items[items.length - 1], l);
    }
    let matched = 0;
    const created = [], near = [];
    for (const it of items) {
      const c = cmpForm(it);
      let best = null, bestR = 0, bestPlain = "";
      for (const p of this.candidates(sec.id)) {
        const plain = toPlain(fill(this.lib.bestText(p.id), this.fields));
        const r = ratio(c, cmpForm(plain));
        if (r > bestR) { best = p; bestR = r; bestPlain = plain; }
      }
      const kind = best ? this.decide(c, cmpForm(bestPlain), bestR, 0.9) : null;
      if (kind) {
        this.assign(sec, best.id); matched++;
        if (kind === "near") near.push({ phraseId: best.id, label: best.label, diff: wordDiff(bestPlain, it) });
      } else {
        const label = it.length <= 70 ? it : it.slice(0, 67).trimEnd() + "…";
        const ph = this.newPhrase(sec, it, label, [best, bestR]);
        this.assign(sec, ph.id);
        created.push({ phraseId: ph.id, label, diff: best && bestR >= 0.6 ? wordDiff(bestPlain, it) : "" });
      }
    }
    this.entry(sec, "list", { matched, created, near, total: items.length });
  }

  spot(sec, lines) {
    const paras = reconstruct(lines).split("\n");
    const body = cmpForm(paras.join("\n"));
    const used = [];
    for (const p of this.candidates(sec.id)) {
      const c = cmpForm(toPlain(fill(this.lib.bestText(p.id), this.fields)));
      if (c && body.includes(c)) { used.push(c); this.assign(sec, p.id); }
    }
    const left = paras.filter((x) => {
      let rem = cmpForm(x);
      for (const c of used) rem = rem.split(c).join("");
      return rem.length > 15 && !used.some((c) => c.includes(rem));
    });
    const created = [];
    if (left.length) {
      const ph = this.newPhrase(sec, left.join("\n"), `Imported – ${this.fields.product_name}`);
      this.assign(sec, ph.id);
      created.push({ phraseId: ph.id, label: ph.label, diff: "" });
    }
    this.entry(sec, "list", { matched: used.length, created, near: [], total: used.length + created.length });
  }

  leaf(sec, lines) {
    this.touched.add(sec.id);
    if (!lines.length) return this.entry(sec, "empty");
    if (sec.multi && sec.bullets) this.bulletList(sec, lines);
    else if (sec.multi) this.spot(sec, lines);
    else this.single(sec, lines);
  }

  section(sec, lines) {
    const kids = this.lib.kids(sec.id).filter((k) => k.active);
    if (!kids.length) return this.leaf(sec, lines);
    this.touched.add(sec.id);
    const inline = kids.filter((k) => k.heading === "inline");
    const none = kids.filter((k) => k.heading === "none");
    if (inline.length) {
      const labels = new Map(inline.map((k) => [norm(k.title), k]));
      const pos = [];
      lines.forEach((l, i) => {
        const m = /^([A-Z][A-Za-z .'’\-()&]+?)\s*:\s*(.*)$/.exec(l);
        if (m && labels.has(norm(m[1]))) pos.push([i, labels.get(norm(m[1])), m[2]]);
      });
      pos.forEach(([i, kid, rest], j) => {
        const end = j + 1 < pos.length ? pos[j + 1][0] : lines.length;
        this.leaf(kid, (rest ? [rest] : []).concat(lines.slice(i + 1, end)));
      });
    } else if (none.length) {
      const multis = none.filter((k) => k.multi);
      const bidx = lines.map((l, i) => (isBullet(l) ? i : -1)).filter((i) => i >= 0);
      let pre = lines, mid = [], post = [];
      if (multis.length && bidx.length) {
        const first = bidx[0];
        let end = bidx[bidx.length - 1] + 1;
        while (end < lines.length) {
          const prev = lines[end - 1], cur = lines[end];
          if (/[.):]\s*$/.test(prev) && /^[A-Z]/.test(cur) && !isBullet(cur)) break;
          end++;
        }
        pre = lines.slice(0, first); mid = lines.slice(first, end); post = lines.slice(end);
      }
      let seenMulti = false;
      for (const k of none) {
        if (k.multi) { this.leaf(k, mid); seenMulti = true; }
        else if (seenMulti) { this.leaf(k, post); post = []; }
        else { this.leaf(k, pre); pre = []; }
      }
    }
  }

  /** Import one PDF's pages. Returns a report; mutates L and P. */
  run(pages, filename) {
    this.filename = filename;
    this.entries = []; this.picks = []; this.touched = new Set(); this.newPhrases = 0;
    const meta = parsePages(pages);
    const name = meta.name;
    if (!name) return { file: filename, error: "Could not find “Products covered” on page 1." };
    const existing = this.P.products.find((p) => p.name === name);
    if (existing && !this.updateExisting) return { file: filename, error: `Product “${name}” already exists (tick “replace existing” to overwrite its choices).`, productId: existing.id };
    const family = /polypropylene/i.test(name) ? "Polypropylene" : /polyethylene/i.test(name) ? "Polyethylene" : "";
    this.fields = { ...(existing ? existing.fields : {}), product_name: name, family: existing ? existing.family : family,
      company: meta.company || "Chevron Phillips Chemical (CPChem)" };

    const lines = meta.lines;
    const cands = [];
    for (const [sec] of this.lib.flat()) {
      if (sec.heading === "inline") continue;
      const regs = (sec.aliases || []).filter((a) => a.trim()).map((a) => { try { return new RegExp(a.trim(), "i"); } catch { return null; } }).filter(Boolean);
      const title = sec.heading === "heading" ? norm(sec.title) : null;
      if (title || regs.length) cands.push([sec, title, regs]);
    }
    const marks = [], found = new Set();
    for (let i = 0; i < lines.length;) {
      const l = lines[i], nl = norm(l);
      let hit = null;
      for (const [sec, title, regs] of cands) {
        if (found.has(sec.id)) continue;
        if (title && nl === title) hit = [sec, i + 1];
        else if (title && i + 1 < lines.length && norm(l + " " + lines[i + 1]) === title) hit = [sec, i + 2];
        else if (regs.some((r) => r.test(l))) hit = [sec, sec.heading === "heading" ? i + 1 : i];
        if (hit) break;
      }
      if (hit) { found.add(hit[0].id); marks.push([i, hit[0], hit[1]]); i = Math.max(hit[1], i + 1); }
      else i++;
    }
    const unrecognised = marks.length ? lines.slice(0, marks[0][0]) : lines;
    marks.forEach(([, sec, bodyStart], j) => this.section(sec, lines.slice(bodyStart, j + 1 < marks.length ? marks[j + 1][0] : lines.length)));
    for (const [sec] of this.lib.flat()) if (!this.touched.has(sec.id) && this.lib.isLeaf(sec.id)) this.entry(sec, "missing");

    const extra = Object.fromEntries(Object.entries(this.fields).filter(([k]) => !["product_name", "family", "company"].includes(k)));
    const picks = {};
    for (const [sid, pid] of this.picks) { (picks[sid] = picks[sid] || []); if (!picks[sid].includes(pid)) picks[sid].push(pid); }
    const t = nowIso();
    let prod = existing;
    if (prod) Object.assign(prod, { covered: meta.covered.join("\n") || name, company: this.fields.company, footnote: meta.footnote,
      fields: extra, baseRevision: meta.revision, baseIssueDate: meta.issueDate, picks, updated: t });
    else {
      prod = { id: newId("pr"), name, family, covered: meta.covered.join("\n") || name, company: this.fields.company, footnote: meta.footnote,
        fields: extra, baseRevision: meta.revision, baseIssueDate: meta.issueDate, notes: "", archived: false, created: t, updated: t, picks, issued: [] };
      this.P.products.push(prod);
    }
    return { file: filename, productId: prod.id, productName: name, updated: !!existing, revision: meta.revision, issueDate: meta.issueDate,
      entries: this.entries, unrecognised, newPhrases: this.newPhrases, fields: extra };
  }
}
