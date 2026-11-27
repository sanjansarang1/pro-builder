// All screens. Each view returns { html, bind(root) }.
import * as GH from "./github.js";
import { state, STATUS, me, $, $$, esc, toast, busy, when, pill, download, pdfWindow, guard, save, load } from "./core.js";
import { Lib, UserError, approvedOf, draftOf, latestOf, addVersion, approveVersion, createPhrase, canApprove, slug,
  usageCounts, nextRevision, lastIssue, newId, nowIso, nextCode, cleanCode, cleanAbbr, suggestAbbr } from "./model.js";
import { build, toPlain, formatDate, todayIso } from "./doc.js";
import { renderPdf } from "./render.js";
import { wordDiff, lineDiff, sha256 } from "./textutil.js";
import { Importer, pdfToPages } from "./importer.js";

export const rerender = () => window.dispatchEvent(new Event("pro:render"));
export function navigate(hash) {
  if (location.hash === hash) rerender(); else location.hash = hash;
}
const plain = (t) => esc(toPlain(t || ""));
const codeTag = (ph) => (ph && ph.code ? `<code class="pcode">${esc(ph.code)}</code> ` : "");
const opt = (v, label, sel) => `<option value="${esc(v)}" ${sel ? "selected" : ""}>${esc(label)}</option>`;
const fieldsText = (f) => Object.entries(f || {}).map(([k, v]) => `${k} = ${v}`).join("\n");
function parseFields(text) {
  const out = {};
  for (const line of (text || "").split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) { const k = line.slice(0, i).trim().replace(/[^A-Za-z0-9_]/g, "_"); if (k) out[k] = line.slice(i + 1).trim(); }
  }
  return out;
}
const form = (f) => Object.fromEntries(new FormData(f).entries());
const getProduct = (id) => state.P.products.find((p) => p.id === id);
const fileName = (p, rev, dateIso) => {
  const [y, m, d] = dateIso.split("-");
  return `${state.lib.settings.filePrefix || "PRO_CC"}_${slug(p.name)}_${m}${d}${y}_Rev_${rev}.pdf`;
};
const markupHelp = `<details class="help" style="margin-top:4px"><summary>Formatting help</summary><ul class="plain">
<li>Each line becomes its own paragraph.</li><li>Start a line with <code>- </code> for a bullet point.</li>
<li><code>**bold**</code> for bold, <code>^1^</code> for a superscript footnote marker.</li>
<li><code>## Heading</code> for a heading line inside the phrase.</li>
<li><code>{product_name}</code>, <code>{family}</code>, <code>{company}</code> or any product field such as <code>{phthalate_ppm}</code> is filled in per product.</li>
<li>Web addresses become links automatically.</li></ul></details>`;

// ---------------------------------------------------------------- PDF actions shared by screens

export async function previewProduct(p, { drafts = false } = {}) {
  const win = pdfWindow();
  const ok = await guard(async () => {
    const doc = build(state.lib, p, { includeDrafts: drafts });
    const mark = doc.usedDrafts ? "DRAFT WORDING – NOT APPROVED" : "PREVIEW – NOT ISSUED";
    const bytes = await renderPdf(doc, nextRevision(p), todayIso(), mark);
    win.show(bytes, `PREVIEW_${slug(p.name)}.pdf`);
    return true;
  });
  if (!ok) win.close();
}

export async function openIssued(entry, asDownload = false) {
  const win = asDownload ? null : pdfWindow();
  const ok = await guard(async () => {
    busy(true, "Fetching PDF…");
    const f = await GH.readFile(entry.pdf);
    if (!f) throw new UserError("That PDF is missing from the data repo.");
    const name = entry.pdf.split("/").pop();
    if (win) win.show(f.bytes, name); else download(f.bytes, name);
    return true;
  });
  if (!ok && win) win.close();
}

/** Issue several products in ONE commit. Returns {done:[{p, rev, name, bytes}], failed:[{p, reasons}]} */
export async function issueProducts(ids, dateIso, summary) {
  const names = ids.map((id) => getProduct(id)?.name || id);
  const msg = ids.length === 1
    ? `Issue ${names[0]} (${formatDate(dateIso)})${summary ? ": " + summary : ""} [${ids[0]}]`
    : `Issue ${ids.length} PROs (${formatDate(dateIso)})${summary ? ": " + summary : ""}\n\n${ids.map((id, i) => `- ${names[i]} [${id}]`).join("\n")}`;
  return save(msg, async (L, P, tx) => {
    const lib = new Lib(L);
    const done = [], failed = [];
    for (const id of ids) {
      const p = P.products.find((x) => x.id === id);
      if (!p) continue;
      const doc = build(lib, p);
      if (doc.blockers.length) { failed.push({ p, reasons: doc.blockers }); continue; }
      const rev = nextRevision(p);
      const bytes = await renderPdf(doc, rev, dateIso);
      const name = fileName(p, rev, dateIso);
      const dir = `issued/${slug(p.name)}/`;
      tx.writeBytes(dir + name, bytes);
      tx.writeText(dir + name.replace(/\.pdf$/, ".txt"), doc.text);
      p.issued = p.issued || [];
      p.issued.push({ rev, date: formatDate(dateIso), by: me(), at: nowIso(), summary, pdf: dir + name,
        text: dir + name.replace(/\.pdf$/, ".txt"), hash: await sha256(doc.text), snapshot: doc.snapshot });
      done.push({ p, rev, name, bytes });
    }
    if (!done.length) throw new UserError("Nothing issued: " + failed.map((f) => `${f.p.name}: ${f.reasons[0]}`).join("; "));
    return { done, failed };
  }, `Generating ${ids.length} PDF(s) and saving…`);
}

async function zipDownload(files, zipName) {
  const zip = new window.JSZip();
  for (const f of files) zip.file(f.name, f.bytes);
  download(await zip.generateAsync({ type: "uint8array" }), zipName, "application/zip");
}

// ---------------------------------------------------------------- dashboard
export function dashboard() {
  const rows = state.P.products.filter((p) => !p.archived).map((p) => ({ p, ...state.status.get(p.id) }));
  const count = (s) => rows.filter((r) => r.status === s).length;
  const drafts = state.L.phrases.filter((p) => draftOf(p)).length;
  const attention = rows.filter((r) => r.status === "blocked" || r.status === "outdated").slice(0, 12);
  return {
    html: `<h1>Dashboard</h1>
    <p class="sub">${rows.length} products · ${state.L.phrases.filter((p) => !p.retired).length} phrase options across ${state.L.sections.length} sections · data in <a href="https://github.com/${esc(GH.conn.owner)}/${esc(GH.conn.repo)}" target="_blank">${esc(GH.conn.owner)}/${esc(GH.conn.repo)}</a></p>
    <div class="grid g4">
      <a class="stat" href="#/products?status=current"><b>${count("current")}</b><span>Up to date</span></a>
      <a class="stat" href="#/reissue"><b>${count("outdated")}</b><span>Changed since last issue</span></a>
      <a class="stat" href="#/products?status=blocked"><b>${count("blocked")}</b><span>Need attention before issue</span></a>
      <a class="stat" href="#/approvals"><b>${drafts}</b><span>Draft phrases awaiting approval</span></a>
    </div>
    <div class="grid g2" style="margin-top:16px">
      <div class="panel"><h3 style="margin-top:0">Needs attention</h3>
        ${attention.length ? `<table>${attention.map((r) => `<tr><td><a href="#/product/${r.p.id}">${esc(r.p.name)}</a></td><td>${pill(r.status)}
          ${r.status === "blocked" ? `<div class="small muted">${esc(r.doc.blockers[0])}${r.doc.blockers.length > 1 ? ` (+${r.doc.blockers.length - 1} more)` : ""}</div>` : ""}</td></tr>`).join("")}</table>`
          : `<p class="muted">Nothing waiting. All products are either up to date or not issued yet.</p>`}
      </div>
      <div class="panel"><h3 style="margin-top:0">Recent activity</h3><div id="recent" class="small muted">Loading…</div>
        <p class="small"><a href="#/audit">Full history →</a></p></div>
    </div>
    <div class="panel"><h3 style="margin-top:0">How it works</h3><ol class="small" style="margin:0;padding-left:18px">
      <li><b>Template</b> lists the sections and subsections every PRO can have, in order.</li>
      <li><b>Phrase library</b> holds the wording options for each section. Each phrase is stored once and versioned.</li>
      <li><b>Products</b> pick one option per section (or several for lists). A section with nothing picked is left out of the PDF.</li>
      <li>Change a phrase once → every product using it shows ${pill("outdated")} → <b>Re-issue</b> them together.</li>
      <li>Every save is a commit in the data repo, so the full history is in GitHub.</li></ol></div>`,
    async bind(root) {
      const box = $("#recent", root);
      try {
        const commits = await GH.listCommits({ per_page: "10" });
        box.innerHTML = `<table>${commits.map((c) => `<tr><td style="white-space:nowrap">${esc(when(c.commit.author.date))}</td><td><b>${esc(c.author ? c.author.login : c.commit.author.name)}</b> ${esc(c.commit.message.split("\n")[0].replace(/\s*\[[^\]]+\]\s*$/, ""))}</td></tr>`).join("")}</table>`;
      } catch { box.textContent = "Could not load history."; }
    },
  };
}

// ---------------------------------------------------------------- products
export function products(_p, q) {
  let rows = state.P.products.filter((p) => q.archived || !p.archived).map((p) => ({ p, ...state.status.get(p.id) }))
    .sort((a, b) => a.p.name.localeCompare(b.p.name));
  const families = [...new Set(rows.map((r) => r.p.family).filter(Boolean))].sort();
  if (q.q) rows = rows.filter((r) => (r.p.name + " " + r.p.covered).toLowerCase().includes(q.q.toLowerCase()));
  if (q.status) rows = rows.filter((r) => r.status === q.status);
  if (q.family) rows = rows.filter((r) => r.p.family === q.family);
  return {
    html: `<div class="row"><h1>Products</h1><div class="spacer"></div>
      <button class="btn" id="csv">Export section matrix (CSV)</button><a class="btn primary" href="#/products/new">New product</a></div>
    <p class="sub">Each product points at phrases in the library. Nothing is copied, so a phrase change reaches every product that uses it.</p>
    <form class="filters" id="flt">
      <input type="search" name="q" value="${esc(q.q || "")}" placeholder="Search name">
      <select name="family"><option value="">All families</option>${families.map((f) => opt(f, f, f === q.family)).join("")}</select>
      <select name="status"><option value="">Any status</option>${Object.entries(STATUS).map(([k, v]) => opt(k, v[0], k === q.status)).join("")}</select>
      <label class="inline"><input type="checkbox" name="archived" value="1" ${q.archived ? "checked" : ""}> show archived</label>
      <button class="btn">Filter</button></form>
    <div class="tablewrap"><table>
      <tr><th style="width:28px"><input type="checkbox" id="all"></th><th>Product</th><th>Family</th><th>Status</th><th>Last issued</th><th></th></tr>
      ${rows.map((r) => {
        const last = lastIssue(r.p);
        return `<tr><td><input class="pick" type="checkbox" value="${r.p.id}"></td>
        <td><a href="#/product/${r.p.id}"><b>${esc(r.p.name)}</b></a>${r.p.archived ? ' <span class="pill muted">archived</span>' : ""}</td>
        <td>${esc(r.p.family)}</td><td>${pill(r.status)}${r.status === "blocked" ? `<div class="small muted">${r.doc.blockers.length} issue(s)</div>` : ""}</td>
        <td class="small">${last ? `Rev ${last.rev} · ${esc(last.date)}` : r.p.baseRevision ? `<span class="muted">Rev ${r.p.baseRevision} · ${esc(r.p.baseIssueDate)} (before this app)</span>` : '<span class="muted">—</span>'}</td>
        <td style="white-space:nowrap"><button class="btn small" data-preview="${r.p.id}">Preview</button> <a class="btn small" href="#/product/${r.p.id}/history">History</a></td></tr>`;
      }).join("") || `<tr><td colspan="6" class="muted">No products match.</td></tr>`}
    </table></div>
    <div class="sticky-actions"><span class="small muted">With selected:</span>
      <button class="btn" id="zip">Download previews (ZIP)</button><button class="btn primary" id="iss">Issue / re-issue…</button></div>`,
    bind(root) {
      $("#flt", root).onsubmit = (e) => {
        e.preventDefault();
        const f = new URLSearchParams(Object.entries(form(e.target)).filter(([, v]) => v));
        navigate("#/products" + (f.toString() ? "?" + f : ""));
      };
      $("#all", root).onclick = (e) => $$(".pick", root).forEach((c) => (c.checked = e.target.checked));
      $$("[data-preview]", root).forEach((b) => (b.onclick = () => previewProduct(getProduct(b.dataset.preview))));
      const sel = () => $$(".pick:checked", root).map((c) => c.value);
      $("#zip", root).onclick = () => guard(async () => {
        const ids = sel();
        if (!ids.length) throw new UserError("Tick at least one product.");
        busy(true, `Generating ${ids.length} preview(s)…`);
        const files = [];
        for (const id of ids) {
          const p = getProduct(id);
          files.push({ name: `PREVIEW_${slug(p.name)}.pdf`, bytes: await renderPdf(build(state.lib, p), nextRevision(p), todayIso(), "PREVIEW – NOT ISSUED") });
        }
        await zipDownload(files, "PRO_previews.zip");
      });
      $("#iss", root).onclick = () => {
        const ids = sel();
        if (!ids.length) return toast("Tick at least one product.", "bad");
        navigate("#/reissue?ids=" + ids.join(","));
      };
      $("#csv", root).onclick = () => exportMatrix();
    },
  };
}

function csvDownload(rows, name) {
  const s = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  download(new TextEncoder().encode("﻿" + s), name, "text/csv");
}
function exportMatrix() {
  const lib = state.lib;
  const secs = lib.flat().map(([s]) => s).filter((s) => lib.phrasesOf(s.id).length);
  const rows = [["product", "family", ...secs.map((s) => lib.path(s.id))]];
  for (const p of state.P.products.filter((x) => !x.archived)) {
    rows.push([p.name, p.family, ...secs.map((s) => (p.picks[s.id] || []).map((id) => lib.name(id)).join("; ") || "(left out)")]);
  }
  csvDownload(rows, "product_section_matrix.csv");
}
function exportPhrases() {
  const lib = state.lib, use = usageCounts(state.P);
  const rows = [["section", "code", "phrase_id", "label", "retired", "default", "approved_version", "approved_text", "draft_version", "draft_text", "used_by"]];
  for (const [s] of lib.flat(true)) for (const ph of lib.phrasesOf(s.id)) {
    const a = approvedOf(ph), d = draftOf(ph);
    rows.push([lib.path(s.id), ph.code, ph.id, ph.label, ph.retired, ph.defaultInclude, a?.n, a?.text, d?.n, d?.text, use.get(ph.id) || 0]);
  }
  csvDownload(rows, "phrase_library.csv");
}

// ---------------------------------------------------------------- new / copy product
export function productNew(_p, q) {
  const src = q.clone ? getProduct(q.clone) : null;
  return {
    html: `<h1>${src ? `Copy “${esc(src.name)}”` : "New product"}</h1>
    <p class="sub">${src ? `Starts with exactly the same phrase choices and fields as ${esc(src.name)}.` : "Starts with each section’s default phrase. You can change every section on the next screen."}</p>
    <form class="panel" style="max-width:760px" id="f">
      <label>Product name</label><input type="text" name="name" required placeholder="e.g. Marlex® HGX-030SP Polypropylene">
      <label>Family</label><input type="text" name="family" value="${esc(src?.family || "")}">
      <label>Products covered</label><textarea name="covered" rows="2" placeholder="One per line. Leave blank to use the product name."></textarea>
      <label>Company</label><input type="text" name="company" value="${esc(src?.company || "Chevron Phillips Chemical (CPChem)")}">
      <label>Footnote (page 1)</label><input type="text" name="footnote" value="${esc(src?.footnote || "")}">
      <label>Placeholder fields</label><textarea name="fields" class="mono" rows="3" placeholder="phthalate_ppm = 7">${esc(fieldsText(src?.fields))}</textarea>
      <div class="help">One per line as <code>name = value</code>. A phrase containing <code>{name}</code> shows this value.</div>
      <div class="row"><div style="flex:1"><label>Last revision issued before this app</label><input type="number" name="baseRevision" value="0" min="0"></div>
        <div style="flex:1"><label>Its issue date</label><input type="text" name="baseIssueDate" placeholder="September 22, 2026"></div></div>
      <div class="help">The first revision issued here will be this number + 1.</div>
      <p><button class="btn primary">Create product</button> <a class="btn" href="#/products">Cancel</a></p></form>`,
    bind(root) {
      $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        guard(async () => {
          const name = v.name.trim();
          const id = await save(`Create product ${name}${src ? ` (copy of ${src.name})` : ""}`, (L, P) => {
            if (P.products.some((p) => p.name === name)) throw new UserError("A product with that name already exists.");
            const lib = new Lib(L);
            let picks = {};
            if (src) picks = structuredClone((P.products.find((p) => p.id === src.id) || src).picks);
            else for (const ph of L.phrases) if (ph.defaultInclude && !ph.retired && lib.sec.get(ph.section)?.active) (picks[ph.section] = picks[ph.section] || []).push(ph.id);
            const t = nowIso();
            const p = { id: newId("pr"), name, family: v.family.trim(), covered: v.covered.trim() || name, company: v.company.trim(),
              footnote: v.footnote.trim(), fields: parseFields(v.fields), baseRevision: +v.baseRevision || 0, baseIssueDate: v.baseIssueDate.trim(),
              notes: "", archived: false, created: t, updated: t, picks, issued: [] };
            P.products.push(p);
            return p.id;
          });
          toast("Product created. Review each section.");
          navigate(`#/product/${id}`);
        });
      };
    },
  };
}

// ---------------------------------------------------------------- product editor
export function product({ id }) {
  const p = getProduct(id);
  if (!p) return { html: `<p>Product not found. <a href="#/products">Back</a></p>` };
  const lib = state.lib, st = state.status.get(id), doc = st.doc, last = lastIssue(p);
  const use = usageCounts(state.P);
  const hasDrafts = build(lib, p, { includeDrafts: true }).usedDrafts;
  const shown = [];
  const rows = lib.flat().map(([sec, depth]) => {
    const chosen = new Set(p.picks[sec.id] || []);
    const opts = lib.phrasesOf(sec.id).filter((o) => !o.retired || chosen.has(o.id));
    if (!opts.length && !lib.isLeaf(sec.id)) return `<div class="sec-parent d${depth}">${esc(sec.title)}</div>`;
    shown.push(sec.id);
    const tag = (o) => !lib.approved(o.id) ? " (draft – not approved)" : lib.draft(o.id) ? " (edit pending)" : "";
    let ctl;
    if (!opts.length) ctl = `<div class="suppressed">No phrase options yet. <a href="#/phrases/new?section=${sec.id}">Add one</a></div>`;
    else if (sec.multi) {
      ctl = `<div class="row small" style="margin-bottom:4px;gap:8px"><button type="button" class="linkish" data-all="${sec.id}">select all</button>
        <button type="button" class="linkish" data-none="${sec.id}">none</button><span class="muted"><span id="cnt-${sec.id}">${chosen.size}</span> of ${opts.length} selected</span>
        <a href="#/phrases/new?section=${sec.id}">+ new option</a></div>
        <div class="checks">${opts.map((o) => `<label title="${plain(lib.bestText(o.id))}"><input type="checkbox" name="m-${sec.id}" value="${o.id}" ${chosen.has(o.id) ? "checked" : ""}>
          <span>${codeTag(o)}${esc(o.label)}${!lib.approved(o.id) ? ' <span class="pill warn">draft</span>' : lib.draft(o.id) ? ' <span class="pill info">edit pending</span>' : ""}${o.retired ? ' <span class="pill muted">retired</span>' : ""}</span></label>`).join("")}</div>`;
    } else {
      const c = [...chosen][0];
      ctl = `<div class="row" style="gap:8px;flex-wrap:nowrap"><select name="s-${sec.id}" data-sec="${sec.id}">
        <option value="">— Leave out this section —</option>
        ${opts.map((o) => `<option value="${o.id}" ${o.id === c ? "selected" : ""}>${esc(lib.name(o.id) + tag(o) + (o.retired ? " (retired)" : "") + " · used by " + (use.get(o.id) || 0))}</option>`).join("")}
        </select><a class="btn small" id="open-${sec.id}" href="#/phrase/${c || ""}" style="${c ? "" : "visibility:hidden"}">Open</a></div>
        <div class="preview text small" id="pv-${sec.id}" style="${c ? "" : "display:none"}">${c ? plain(lib.bestText(c)) : ""}</div>
        <div class="suppressed" id="off-${sec.id}" style="${c ? "display:none" : ""}">Left out of the PDF.</div>`;
    }
    return `<div class="sec-row"><div class="sec-title d${depth}">${esc(sec.title)}
      <span class="meta">${sec.multi ? "pick any" : "pick one"}${sec.required ? " · required" : ""}${sec.heading === "inline" ? " · inline label" : sec.heading === "none" ? " · no heading" : ""}</span>
      ${sec.guidance ? `<span class="meta">${esc(sec.guidance)}</span>` : ""}</div><div>${ctl}</div></div>`;
  }).join("");
  const snapshot = Object.fromEntries(shown.map((s) => [s, [...(p.picks[s] || [])]]));
  return {
    html: `<div class="row"><div><h1>${esc(p.name)}</h1>
      <div class="row small" style="gap:8px">${pill(st.status)}
      ${last ? `<span class="muted">Last issued Rev ${last.rev} on ${esc(last.date)}</span>` : p.baseRevision ? `<span class="muted">Rev ${p.baseRevision} (${esc(p.baseIssueDate)}) was issued before this app</span>` : ""}
      ${p.archived ? '<span class="pill muted">archived</span>' : ""}</div></div><div class="spacer"></div>
      <button class="btn" id="pv">Preview PDF</button>${hasDrafts ? '<button class="btn" id="pvd" title="Uses pending draft wording">Preview with drafts</button>' : ""}
      <a class="btn" href="#/product/${id}/history">History</a><a class="btn" href="#/products/new?clone=${id}">Copy</a></div>
    ${doc.blockers.length ? `<div class="flash bad" style="margin-top:14px"><b>Fix before issuing:</b><ul class="plain">${doc.blockers.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div>` : ""}
    ${doc.warnings.length ? `<div class="flash warn"><ul class="plain">${doc.warnings.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div>` : ""}
    <div class="grid" style="grid-template-columns:minmax(0,1fr) 320px;align-items:start;margin-top:16px">
    <form class="panel" id="content"><div class="row"><h2 style="margin:0">Content</h2><div class="spacer"></div><span class="small muted">“Leave out” removes the section from the PDF.</span></div>
      ${rows}
      <div class="sticky-actions"><button class="btn primary">Save content</button><span class="small muted">Each save is recorded in the data repo history.</span></div></form>
    <div>
      <form class="panel" id="issue"><h3 style="margin-top:0">Issue Revision ${nextRevision(p)}</h3>
        <label>Issue date</label><input type="date" name="date" value="${todayIso()}">
        <label>What changed</label><input type="text" name="summary" placeholder="e.g. Updated PFAS statement">
        <p><button class="btn primary" ${doc.blockers.length ? "disabled" : ""}>Issue PDF</button></p>
        <div class="help">Saves the PDF in the data repo with a record of every phrase version used.${doc.blockers.length ? " Fix the items in red first." : ""}</div></form>
      <form class="panel" id="details"><h3 style="margin-top:0">Details</h3>
        <label>Name</label><input type="text" name="name" value="${esc(p.name)}">
        <label>Family</label><input type="text" name="family" value="${esc(p.family)}">
        <label>Products covered</label><textarea name="covered" rows="2">${esc(p.covered)}</textarea>
        <label>Company</label><input type="text" name="company" value="${esc(p.company)}">
        <label>Footnote (page 1)</label><textarea name="footnote" rows="2">${esc(p.footnote)}</textarea>
        <label>Placeholder fields</label><textarea name="fields" class="mono" rows="3" placeholder="phthalate_ppm = 7">${esc(fieldsText(p.fields))}</textarea>
        <div class="help">Available automatically: {product_name}, {family}, {company}.</div>
        <div class="row"><div style="flex:1"><label>Prior revision</label><input type="number" name="baseRevision" value="${p.baseRevision || 0}" min="0"></div>
          <div style="flex:1"><label>Prior date</label><input type="text" name="baseIssueDate" value="${esc(p.baseIssueDate)}"></div></div>
        <label>Internal notes</label><textarea name="notes" rows="2">${esc(p.notes)}</textarea>
        <p><button class="btn">Save details</button></p></form>
      <button class="btn danger small" id="arch">${p.archived ? "Restore product" : "Archive product"}</button>
    </div></div>`,
    bind(root) {
      $("#pv", root).onclick = () => previewProduct(p);
      if ($("#pvd", root)) $("#pvd", root).onclick = () => previewProduct(p, { drafts: true });
      $$("select[data-sec]", root).forEach((s) => (s.onchange = () => {
        const sid = s.dataset.sec, v = s.value;
        $(`#pv-${sid}`, root).textContent = v ? toPlain(lib.bestText(v)) : "";
        $(`#pv-${sid}`, root).style.display = v ? "" : "none";
        $(`#off-${sid}`, root).style.display = v ? "none" : "";
        const o = $(`#open-${sid}`, root); o.style.visibility = v ? "visible" : "hidden"; o.href = `#/phrase/${v}`;
      }));
      const count = (sid) => ($(`#cnt-${sid}`, root).textContent = $$(`input[name="m-${sid}"]:checked`, root).length);
      $$("input[type=checkbox][name^='m-']", root).forEach((c) => (c.onchange = () => count(c.name.slice(2))));
      $$("[data-all]", root).forEach((b) => (b.onclick = () => { $$(`input[name="m-${b.dataset.all}"]`, root).forEach((c) => (c.checked = true)); count(b.dataset.all); }));
      $$("[data-none]", root).forEach((b) => (b.onclick = () => { $$(`input[name="m-${b.dataset.none}"]`, root).forEach((c) => (c.checked = false)); count(b.dataset.none); }));

      $("#content", root).onsubmit = (e) => {
        e.preventDefault();
        const now = {};
        for (const sid of shown) {
          const sec = lib.sec.get(sid);
          if (sec.multi) now[sid] = $$(`input[name="m-${sid}"]:checked`, root).map((c) => c.value);
          else { const s = $(`select[name="s-${sid}"]`, root); now[sid] = s && s.value ? [s.value] : (s ? [] : snapshot[sid]); }
        }
        const log = [];
        for (const sid of shown) {
          const before = new Set(snapshot[sid]), after = new Set(now[sid]);
          for (const x of before) if (!after.has(x)) log.push(["-", sid, x]);
          for (const x of after) if (!before.has(x)) log.push(["+", sid, x]);
        }
        if (!log.length) return toast("No changes.", "info");
        guard(async () => {
          const body = log.map(([op, sid, x]) => `${op === "+" ? "+" : "−"} ${lib.path(sid)}: ${lib.name(x)}`).join("\n");
          await save(`${p.name}: ${log.length} content change(s) [${id}]\n\n${body}`, (L, P) => {
            const pp = P.products.find((x) => x.id === id);
            if (!pp) throw new UserError("This product was deleted.");
            const L2 = new Lib(L);
            for (const [op, sid, x] of log) {
              let list = pp.picks[sid] || [];
              if (op === "-") list = list.filter((y) => y !== x);
              else {
                if (!L2.sec.get(sid)?.multi) list = [];
                if (!list.includes(x)) list.push(x);
              }
              if (list.length) pp.picks[sid] = list; else delete pp.picks[sid];
            }
            pp.updated = nowIso();
          });
          toast(`Saved ${log.length} change(s).`);
          rerender();
        });
      };
      $("#details", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        guard(async () => {
          const name = v.name.trim() || p.name;
          await save(`${p.name}: edit details [${id}]`, (L, P) => {
            if (P.products.some((x) => x.name === name && x.id !== id)) throw new UserError("Another product already has that name.");
            const pp = P.products.find((x) => x.id === id);
            Object.assign(pp, { name, family: v.family.trim(), covered: v.covered.trim() || name, company: v.company.trim(), footnote: v.footnote.trim(),
              fields: parseFields(v.fields), baseRevision: +v.baseRevision || 0, baseIssueDate: v.baseIssueDate.trim(), notes: v.notes.trim(), updated: nowIso() });
          });
          toast("Details saved.");
          rerender();
        });
      };
      $("#issue", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        guard(async () => {
          const r = await issueProducts([id], v.date || todayIso(), v.summary.trim());
          toast(`Issued Revision ${r.done[0].rev}.`);
          download(r.done[0].bytes, r.done[0].name);
          navigate(`#/product/${id}/history`);
        });
      };
      $("#arch", root).onclick = () => guard(async () => {
        await save(`${p.archived ? "Restore" : "Archive"} ${p.name} [${id}]`, (L, P) => { const pp = P.products.find((x) => x.id === id); pp.archived = !pp.archived; });
        toast(p.archived ? "Product restored." : "Product archived (hidden from lists; history kept).");
        navigate("#/products");
      });
    },
  };
}

// ---------------------------------------------------------------- product history
export function productHistory({ id }, q) {
  const p = getProduct(id);
  if (!p) return { html: "<p>Product not found.</p>" };
  const docs = [...(p.issued || [])].reverse();
  const st = state.status.get(id);
  return {
    html: `<div class="row"><h1>${esc(p.name)} — history</h1><div class="spacer"></div><a class="btn" href="#/product/${id}">← Back to product</a></div>
    <p class="sub">Every issued revision is kept in the data repo with its PDF and the exact phrase versions used.</p>
    <h2>Pending changes since the last issue</h2><div id="pending" class="muted small">${docs.length ? "Loading…" : "Not issued from this app yet."}</div>
    <h2>Issued revisions</h2>
    <div class="tablewrap"><table><tr><th>Compare</th><th>Revision</th><th>Issue date</th><th>Issued by</th><th>What changed</th><th>PDF</th></tr>
      ${docs.map((d, i) => `<tr><td><input type="radio" name="a" value="${i}" ${i === 1 ? "checked" : ""}> <input type="radio" name="b" value="${i}" ${i === 0 ? "checked" : ""}></td>
        <td><b>Rev ${d.rev}</b></td><td>${esc(d.date)}</td><td>${esc(d.by)}<div class="small muted">${esc(when(d.at))}</div></td><td>${esc(d.summary)}</td>
        <td style="white-space:nowrap"><button class="btn small" data-open="${i}">Open</button> <button class="btn small" data-dl="${i}">Download</button></td></tr>`).join("")
        || `<tr><td colspan="6" class="muted">No revisions issued from this app yet.${p.baseRevision ? ` Rev ${p.baseRevision} (${esc(p.baseIssueDate)}) was issued before.` : ""}</td></tr>`}
    </table></div>
    ${docs.length > 1 ? `<p><button class="btn" id="cmp">Compare selected (left = older, right = newer)</button></p>` : ""}
    <div id="compare"></div>
    <h2>Change log</h2><div id="log" class="small muted">Loading…</div>`,
    async bind(root) {
      $$("[data-open]", root).forEach((b) => (b.onclick = () => openIssued(docs[+b.dataset.open])));
      $$("[data-dl]", root).forEach((b) => (b.onclick = () => openIssued(docs[+b.dataset.dl], true)));
      const diffBox = (rows) => rows.length ? rows.map((r) => `<div class="diff" style="margin-bottom:6px">${r.diff}</div>`).join("") : '<p class="muted">No differences.</p>';
      if ($("#cmp", root)) $("#cmp", root).onclick = () => guard(async () => {
        const a = docs[+$("input[name=a]:checked", root).value], b = docs[+$("input[name=b]:checked", root).value];
        busy(true, "Loading revisions…");
        const [ta, tb] = await Promise.all([GH.readText(a.text), GH.readText(b.text)]);
        $("#compare", root).innerHTML = `<h2>Rev ${a.rev} → Rev ${b.rev}</h2>${diffBox(lineDiff(ta || "", tb || ""))}`;
      });
      if (docs.length) {
        try {
          const t = await GH.readText(docs[0].text);
          $("#pending", root).classList.remove("muted");
          $("#pending", root).innerHTML = diffBox(lineDiff(t || "", st.doc.text)) + (st.status === "outdated" ? `<p><a class="btn primary" href="#/product/${id}">Go to issue →</a></p>` : "");
        } catch { $("#pending", root).textContent = "Could not load the last issued text."; }
      }
      try {
        const commits = (await GH.listCommits({ path: "products.json" })).filter((c) => c.commit.message.includes(`[${id}]`) || c.commit.message.includes(p.name));
        $("#log", root).classList.remove("muted");
        $("#log", root).innerHTML = commits.length ? `<div class="tablewrap"><table>${commits.map((c) => `<tr><td style="white-space:nowrap" class="small muted">${esc(when(c.commit.author.date))}</td><td class="small"><b>${esc(c.author ? c.author.login : c.commit.author.name)}</b></td><td class="small" style="white-space:pre-wrap">${esc(c.commit.message.replace(/\s*\[[^\]]+\]/g, ""))}</td><td><a class="small" href="${c.html_url}" target="_blank">commit</a></td></tr>`).join("")}</table></div>` : '<p class="muted">No changes in the last 100 product commits.</p>';
      } catch { $("#log", root).textContent = "Could not load history."; }
    },
  };
}

// ---------------------------------------------------------------- re-issue
export function reissue(_p, q) {
  const pre = new Set((q.ids || "").split(",").filter(Boolean));
  const includeNever = q.never === "1";
  const all = state.P.products.filter((p) => !p.archived).map((p) => ({ p, ...state.status.get(p.id) }));
  const ready = all.filter((r) => r.status === "outdated" || (r.status === "never" && (includeNever || pre.has(r.p.id))) || (r.status === "current" && pre.has(r.p.id)));
  const blocked = all.filter((r) => r.status === "blocked" && (!pre.size || pre.has(r.p.id)));
  return {
    html: `<h1>Issue / re-issue</h1>
    <p class="sub">Products whose content changed since their last issued revision (for example after a phrase was updated and approved). Each gets its next revision number; all are saved in one commit.</p>
    <p>${includeNever ? '<a href="#/reissue">Hide products never issued here</a>' : '<a href="#/reissue?never=1">Also show products not yet issued from this app</a>'}</p>
    <form id="f"><div class="tablewrap"><table>
      <tr><th style="width:28px"><input type="checkbox" id="all" checked></th><th>Product</th><th>Next</th><th>What will change</th></tr>
      ${ready.map((r) => `<tr><td><input class="pick" type="checkbox" value="${r.p.id}" ${!pre.size || pre.has(r.p.id) ? "checked" : ""}></td>
        <td><a href="#/product/${r.p.id}"><b>${esc(r.p.name)}</b></a><div class="small">${pill(r.status)}</div></td>
        <td class="small">Rev ${nextRevision(r.p)}</td>
        <td>${r.last ? `<details data-diff="${r.p.id}"><summary>Show changes</summary><div class="small muted">Loading…</div></details>` : '<span class="small muted">First issue from this app</span>'}
          <button type="button" class="linkish small" data-preview="${r.p.id}">preview</button></td></tr>`).join("")
        || `<tr><td colspan="4" class="muted">Nothing to re-issue. Every issued product matches its current content.</td></tr>`}
    </table></div>
    ${ready.length ? `<div class="panel" style="margin-top:14px;max-width:640px"><div class="row">
      <div style="flex:0 0 180px"><label>Issue date</label><input type="date" name="date" value="${todayIso()}"></div>
      <div style="flex:1"><label>What changed (goes on every selected revision)</label><input type="text" name="summary" placeholder="e.g. Updated PFAS statement"></div></div>
      <p><button class="btn primary">Issue selected</button></p></div>` : ""}</form>
    <div id="result"></div>
    ${blocked.length ? `<h2>Need attention first (${blocked.length})</h2><div class="tablewrap"><table>${blocked.map((r) => `<tr><td><a href="#/product/${r.p.id}">${esc(r.p.name)}</a></td><td class="small">${esc(r.doc.blockers.join("; "))}</td></tr>`).join("")}</table></div>` : ""}`,
    bind(root) {
      if ($("#all", root)) $("#all", root).onclick = (e) => $$(".pick", root).forEach((c) => (c.checked = e.target.checked));
      $$("[data-preview]", root).forEach((b) => (b.onclick = () => previewProduct(getProduct(b.dataset.preview))));
      $$("details[data-diff]", root).forEach((d) => d.addEventListener("toggle", async () => {
        if (!d.open || d.dataset.loaded) return;
        d.dataset.loaded = 1;
        const r = ready.find((x) => x.p.id === d.dataset.diff);
        try {
          const t = await GH.readText(r.last.text);
          const rows = lineDiff(t || "", r.doc.text);
          d.querySelector("div").outerHTML = rows.map((x) => `<div class="diff" style="margin:6px 0">${x.diff}</div>`).join("") || "<div class='muted small'>No text changes.</div>";
        } catch { d.querySelector("div").textContent = "Could not load."; }
      }));
      if ($("#f", root)) $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const ids = $$(".pick:checked", root).map((c) => c.value);
        if (!ids.length) return toast("Tick at least one product.", "bad");
        const v = form(e.target);
        guard(async () => {
          const r = await issueProducts(ids, v.date || todayIso(), (v.summary || "").trim());
          rerender();
          setTimeout(() => {
            const box = $("#result");
            if (!box) return;
            box.innerHTML = `<div class="panel"><h3 style="margin-top:0">Issued ${r.done.length} document(s)</h3>
              <p><button class="btn primary" id="zipall">Download all as ZIP</button></p>
              <ul class="plain">${r.done.map((d) => `<li>${esc(d.p.name)} — Rev ${d.rev}</li>`).join("")}</ul>
              ${r.failed.length ? `<p class="small" style="color:var(--bad)">Not issued: ${esc(r.failed.map((f) => `${f.p.name} (${f.reasons[0]})`).join("; "))}</p>` : ""}</div>`;
            $("#zipall").onclick = () => zipDownload(r.done, `PRO_issued_${todayIso()}.zip`);
            box.scrollIntoView({ behavior: "smooth" });
          }, 50);
        });
      };
    },
  };
}

// ---------------------------------------------------------------- phrase library
export function phrases(_p, q) {
  const lib = state.lib, use = usageCounts(state.P);
  const s = (q.q || "").toLowerCase(), st = q.status || "";
  const groups = lib.flat(true).map(([sec, depth]) => {
    const items = lib.phrasesOf(sec.id).filter((ph) => {
      const text = lib.bestText(ph.id);
      if (s && !ph.label.toLowerCase().includes(s) && !text.toLowerCase().includes(s) && !(ph.code || "").toLowerCase().includes(s)) return false;
      if (st === "draft" && !draftOf(ph)) return false;
      if (st === "unused" && use.get(ph.id)) return false;
      if (st === "retired") return ph.retired;
      if (ph.retired && !s) return false;
      return true;
    });
    return { sec, depth, items };
  }).filter((g) => g.items.length || (!s && !st));
  return {
    html: `<div class="row"><h1>Phrase library</h1><div class="spacer"></div><button class="btn" id="csv">Export (CSV)</button><a class="btn primary" href="#/phrases/new">New phrase</a></div>
    <p class="sub">Each phrase is stored once. Editing it creates a new version; once approved, every product using it picks up the change.</p>
    <form class="filters" id="flt"><input type="search" name="q" value="${esc(q.q || "")}" placeholder="Search code, label or wording" style="min-width:280px">
      <select name="status">${opt("", "Active phrases")}${opt("draft", "With pending draft", st === "draft")}${opt("unused", "Not used by any product", st === "unused")}${opt("retired", "Retired", st === "retired")}</select>
      <button class="btn">Filter</button></form>
    <div class="tablewrap"><table><tr><th>Code</th><th>Phrase</th><th>Wording</th><th>Status</th><th style="text-align:right">Used by</th></tr>
      ${groups.map((g) => `<tr class="group-h"><td colspan="5" class="d${g.depth}">${esc(g.sec.title)}${g.sec.active ? "" : ' <span class="pill muted">section off</span>'}
        <a class="small" style="font-weight:400;margin-left:8px" href="#/phrases/new?section=${g.sec.id}">+ add option</a></td></tr>
        ${g.items.map((ph) => `<tr><td style="white-space:nowrap">${codeTag(ph)}</td><td style="width:26%"><a href="#/phrase/${ph.id}">${esc(ph.label)}</a>${ph.defaultInclude ? ' <span class="pill muted" title="Pre-selected for new products">default</span>' : ""}</td>
          <td><div class="snip">${plain(lib.bestText(ph.id))}</div></td>
          <td style="white-space:nowrap">${ph.retired ? '<span class="pill muted">retired</span>' : !approvedOf(ph) ? '<span class="pill warn">draft only</span>' : '<span class="pill ok">approved</span>'}${draftOf(ph) && approvedOf(ph) ? ' <span class="pill info">edit pending</span>' : ""}</td>
          <td style="text-align:right">${use.get(ph.id) || 0}</td></tr>`).join("")}`).join("")}
    </table></div>`,
    bind(root) {
      $("#flt", root).onsubmit = (e) => { e.preventDefault(); const f = new URLSearchParams(Object.entries(form(e.target)).filter(([, v]) => v)); navigate("#/phrases" + (f.toString() ? "?" + f : "")); };
      $("#csv", root).onclick = exportPhrases;
    },
  };
}

export function phraseNew(_p, q) {
  const lib = state.lib, s = lib.settings;
  const selfApprove = !s.fourEyes && canApprove(s, { by: "" }, me())[0];
  return {
    html: `<h1>New phrase option</h1><p class="sub">Adds another wording choice to a section. Products keep their current choice until you switch them.</p>
    <form class="panel" style="max-width:860px" id="f">
      <label>Section</label><select name="section">${lib.flat(true).map(([sec, d]) => opt(sec.id, "— ".repeat(d) + sec.title, sec.id === q.section)).join("")}</select>
      <label>Code</label><input type="text" name="code" id="code" style="max-width:240px;font-family:Consolas,monospace" value="${esc(nextCode(state.L, q.section || lib.flat(true)[0][0].id))}">
      <div class="help">Assigned automatically as section-subsection-number. You can change it.</div>
      <label>Short label</label><input type="text" name="label" required placeholder="e.g. Not in compliance"><div class="help">Shown in the pickers. Keep it short and specific.</div>
      <label>Wording</label><textarea name="text" class="mono" rows="10" required></textarea>${markupHelp}
      <label>Reason / source</label><input type="text" name="reason" placeholder="e.g. New wording agreed with Legal, ticket 123">
      <label class="inline"><input type="checkbox" name="def" value="1"> Pre-select for new products</label>
      ${selfApprove ? '<label class="inline"><input type="checkbox" name="approve" value="1"> Approve immediately</label>' : '<div class="help">This phrase will need approval by an approver before it can be issued.</div>'}
      <p><button class="btn primary">Create</button> <a class="btn" href="#/phrases">Cancel</a></p></form>`,
    bind(root) {
      let auto = $("#code", root).value;
      $("select[name=section]", root).onchange = (e) => {
        if ($("#code", root).value === auto) $("#code", root).value = auto = nextCode(state.L, e.target.value);
      };
      $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        const wanted = cleanCode(v.code), isAuto = !wanted || wanted === auto;
        guard(async () => {
          const approve = v.approve === "1" && selfApprove;
          const id = await save(`New phrase: ${lib.path(v.section)} › ${v.label.trim()}${approve ? " (approved)" : " (draft)"}`, (L) => {
            if (!L.sections.some((x) => x.id === v.section)) throw new UserError("That section no longer exists.");
            if (!isAuto && L.phrases.some((x) => x.code === wanted)) throw new UserError(`Code ${wanted} is already used.`);
            const ph = createPhrase(L, v.section, v.label.trim(), v.text.replace(/\r\n/g, "\n").trim(), me(), { reason: v.reason.trim() || "Created", approve, defaultInclude: v.def === "1" });
            if (!isAuto) ph.code = wanted;
            return ph.id;
          });
          toast(approve ? "Phrase created and approved." : "Phrase created as a draft. It needs approval before it can be issued.");
          navigate(`#/phrase/${id}`);
        });
      };
    },
  };
}

// ---------------------------------------------------------------- phrase detail
export function phrase({ id }) {
  const lib = state.lib, ph = lib.ph.get(id);
  if (!ph) return { html: `<p>Phrase not found. <a href="#/phrases">Back</a></p>` };
  const sec = lib.sec.get(ph.section), S = lib.settings;
  const ap = approvedOf(ph), dr = draftOf(ph), latest = latestOf(ph);
  const [canDr, whyNot] = canApprove(S, dr, me());
  const selfApprove = !S.fourEyes && canApprove(S, { by: "" }, me())[0];
  const prods = state.P.products.filter((p) => !p.archived).sort((a, b) => a.name.localeCompare(b.name));
  const users = prods.filter((p) => (p.picks[sec.id] || []).includes(id));
  const userIds = new Set(users.map((p) => p.id));
  const siblings = lib.phrasesOf(sec.id).filter((x) => x.id !== id && !x.retired);
  const versions = [...ph.versions].reverse();
  const statusPill = (v) => `<span class="pill ${{ approved: "ok", draft: "info", rejected: "bad" }[v.status] || "muted"}">${v.status === "superseded" && v.approvedAt ? "previously approved" : v.status}</span>`;
  return {
    html: `<div class="row"><div><div class="small muted">${esc(lib.path(sec.id))}</div><h1>${ph.code ? `<code class="pcode big">${esc(ph.code)}</code> ` : ""}${esc(ph.label)}</h1>
      <div class="row small" style="gap:6px">${ph.retired ? '<span class="pill muted">retired</span>' : ""}
      ${ap ? `<span class="pill ok">approved v${ap.n}</span>` : '<span class="pill warn">no approved version</span>'}${dr ? ` <span class="pill info">draft v${dr.n} pending</span>` : ""}
      <span class="muted">used by ${users.length} product(s)</span></div></div><div class="spacer"></div>
      <a class="btn" href="#/phrases">← Library</a><button class="btn ${ph.retired ? "" : "danger"}" id="retire">${ph.retired ? "Restore" : "Retire"}</button></div>
    <div class="grid g2" style="margin-top:16px;align-items:start"><div>
      <div class="panel"><h3 style="margin-top:0">Current approved wording</h3>
        ${ap ? `<div class="text">${esc(ap.text)}</div><div class="small muted" style="margin-top:6px">v${ap.n} · approved by ${esc(ap.approvedBy)} on ${esc(when(ap.approvedAt))}</div>` : '<p class="muted">Not approved yet. Products using this phrase cannot be issued until it is.</p>'}</div>
      ${dr ? `<div class="panel" style="border-color:#cbdcef"><h3 style="margin-top:0">Pending draft v${dr.n}</h3>
        <div class="small muted">by ${esc(dr.by)} on ${esc(when(dr.at))}${dr.reason ? " · " + esc(dr.reason) : ""}</div>
        ${ap ? `<p class="small muted" style="margin:8px 0 4px">Changes from the approved version:</p><div class="diff">${wordDiff(ap.text, dr.text)}</div>` : `<div class="text" style="margin-top:8px">${esc(dr.text)}</div>`}
        <div class="row" style="margin-top:10px"><button class="btn primary" id="approve" ${canDr ? "" : "disabled"}>Approve v${dr.n}</button><button class="btn danger" id="reject">Reject</button>
        ${canDr ? "" : `<span class="small muted">${esc(whyNot)}</span>`}</div>
        ${users.length ? `<p class="small muted">Approving updates all ${users.length} product(s) using it; they then appear on Re-issue.</p>` : ""}</div>` : ""}
      <form class="panel" id="edit"><h3 style="margin-top:0">Edit</h3>
        <label>Code</label><input type="text" name="code" value="${esc(ph.code || "")}" style="max-width:240px;font-family:Consolas,monospace">
        <label>Label</label><input type="text" name="label" value="${esc(ph.label)}">
        <label>Wording</label><textarea name="text" class="mono" rows="12">${esc((dr || ap || latest).text)}</textarea>${markupHelp}
        <label>Reason for change</label><input type="text" name="reason" placeholder="e.g. Annual PFAS review">
        <label class="inline"><input type="checkbox" name="def" value="1" ${ph.defaultInclude ? "checked" : ""}> Pre-select for new products</label>
        ${selfApprove ? '<label class="inline"><input type="checkbox" name="approve" value="1"> Approve immediately</label>' : ""}
        <p><button class="btn primary">Save</button></p>
        <div class="help">Changing the wording creates a new version (a draft unless approved now). Older versions are never overwritten.</div></form>
    </div><div>
      <form class="panel" id="switch"><h3 style="margin-top:0">Products using this phrase (${users.length})</h3>
        ${users.length ? `<div class="checks" style="grid-template-columns:1fr;max-height:300px">${users.map((p) => `<label><input type="checkbox" name="u" value="${p.id}"> <a href="#/product/${p.id}">${esc(p.name)}</a></label>`).join("")}</div>
        ${siblings.length ? `<div class="row" style="margin-top:10px;flex-wrap:nowrap"><select name="target">${siblings.map((x) => opt(x.id, lib.name(x.id))).join("")}</select><button class="btn" style="white-space:nowrap">Switch ticked to this</button></div>
          <div class="help">Use this when only some products should change: switch them to another option instead of editing this phrase for everyone.</div>` : ""}`
        : '<p class="muted small">No products use this phrase.</p>'}</form>
      <form class="panel" id="usage"><details><summary>Add this phrase to (or remove it from) products…</summary>
        <p class="small muted">Ticked = the product uses this phrase.${sec.multi ? "" : " For a pick-one section, ticking replaces the product’s current choice."}</p>
        <div class="row small" style="gap:10px;margin-bottom:4px"><button type="button" class="linkish" id="ua">tick all</button><button type="button" class="linkish" id="un">untick all</button></div>
        <div class="checks" style="grid-template-columns:1fr;max-height:380px">${prods.map((p) => {
          const cur = !sec.multi && !userIds.has(p.id) && (p.picks[sec.id] || [])[0];
          return `<label><input class="u" type="checkbox" value="${p.id}" ${userIds.has(p.id) ? "checked" : ""}> ${esc(p.name)}${cur ? ` <span class="muted small">(now: ${esc(lib.name(cur))})</span>` : ""}</label>`;
        }).join("")}</div><p><button class="btn">Save product assignments</button></p></details></form>
      <div class="panel"><h3 style="margin-top:0">Version history</h3><table>
        ${versions.map((v, i) => `<tr><td style="width:44px"><b>v${v.n}</b></td><td>${statusPill(v)}
          <div class="small muted">${esc(v.by)} · ${esc(when(v.at))}${v.reason ? " · " + esc(v.reason) : ""}</div>
          ${v.approvedBy ? `<div class="small muted">${v.status === "rejected" ? "rejected" : "approved"} by ${esc(v.approvedBy)} · ${esc(when(v.approvedAt))}</div>` : ""}
          <details><summary>${versions[i + 1] ? "show changes" : "show text"}</summary><div class="diff" style="margin-top:6px">${versions[i + 1] ? wordDiff(versions[i + 1].text, v.text) : esc(v.text)}</div></details></td>
          <td>${v.status !== "approved" && v.status !== "draft" ? `<button class="btn small" data-restore="${v.n}" title="Create a new draft with this text">Restore</button>` : ""}</td></tr>`).join("")}
      </table></div>
    </div></div>`,
    bind(root) {
      const pathLabel = `${ph.code ? ph.code + " " : ""}(${lib.path(sec.id)} › ${ph.label})`;
      $("#retire", root).onclick = () => guard(async () => {
        await save(`${ph.retired ? "Restore" : "Retire"} phrase ${pathLabel}`, (L) => { const x = L.phrases.find((y) => y.id === id); x.retired = !x.retired; });
        toast(ph.retired ? "Phrase restored." : "Phrase retired: hidden from pickers; products that still use it keep it until changed.");
        rerender();
      });
      if ($("#approve", root)) $("#approve", root).onclick = () => guard(async () => {
        await save(`Approve v${dr.n} of ${pathLabel}`, (L) => {
          const x = L.phrases.find((y) => y.id === id);
          const v = x.versions.find((y) => y.n === dr.n);
          const [ok, why] = canApprove(L.settings, v, me());
          if (!ok) throw new UserError(why);
          approveVersion(x, dr.n, me());
        });
        toast(`Approved. ${users.length} product(s) use this phrase – they now appear on Re-issue.`);
        rerender();
      });
      if ($("#reject", root)) $("#reject", root).onclick = () => guard(async () => {
        await save(`Reject draft v${dr.n} of ${pathLabel}`, (L) => {
          const v = L.phrases.find((y) => y.id === id).versions.find((y) => y.n === dr.n);
          if (!v || v.status !== "draft") throw new UserError("That draft is no longer pending.");
          Object.assign(v, { status: "rejected", approvedBy: me(), approvedAt: nowIso() });
        });
        toast("Draft rejected.");
        rerender();
      });
      $("#edit", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        const text = v.text.replace(/\r\n/g, "\n").trim();
        const base = (dr || ap || latest).text;
        const label = v.label.trim() || ph.label, def = v.def === "1";
        const code = cleanCode(v.code) || ph.code;
        const textChanged = text && text !== base;
        if (!textChanged && label === ph.label && def === ph.defaultInclude && code === ph.code) return toast("No changes.", "info");
        guard(async () => {
          const approve = v.approve === "1" && selfApprove;
          const r = await save(`Edit phrase ${pathLabel}${textChanged ? (approve ? " (new version, approved)" : " (new draft)") : ""}${v.reason ? ": " + v.reason.trim() : ""}`, (L) => {
            const x = L.phrases.find((y) => y.id === id);
            if (latestOf(x).n !== latest.n) throw new UserError(`Someone else changed this phrase while you were editing (now v${latestOf(x).n} by ${latestOf(x).by}). Copy your text, reload, and re-apply.`);
            if (code !== x.code && L.phrases.some((y) => y.code === code && y.id !== id)) throw new UserError(`Code ${code} is already used by another phrase.`);
            x.label = label; x.defaultInclude = def; x.code = code;
            return textChanged ? addVersion(x, text, me(), v.reason.trim(), approve).n : null;
          });
          toast(r ? (approve ? `Version ${r} approved. Products using it now show as changed since last issue.` : `Version ${r} saved as a draft. It takes effect once approved.`) : "Saved.");
          rerender();
        });
      };
      $("#switch", root).onsubmit = (e) => {
        e.preventDefault();
        const ids = $$("input[name=u]:checked", root).map((c) => c.value);
        const target = $("select[name=target]", root)?.value;
        if (!ids.length || !target) return toast("Tick products and pick the option to switch to.", "bad");
        guard(async () => {
          const tl = lib.name(target);
          const n = await save(`Switch ${ids.length} product(s) in ${lib.path(sec.id)}: ${ph.label} → ${tl}\n\n${ids.map((x) => `- ${getProduct(x).name} [${x}]`).join("\n")}`, (L, P) => {
            let n = 0;
            for (const pid of ids) {
              const p = P.products.find((x) => x.id === pid);
              if (!p || !(p.picks[sec.id] || []).includes(id)) continue;
              p.picks[sec.id] = p.picks[sec.id].filter((x) => x !== id);
              if (!p.picks[sec.id].includes(target)) p.picks[sec.id].push(target);
              p.updated = nowIso(); n++;
            }
            return n;
          });
          toast(`Switched ${n} product(s) to “${tl}”.`);
          rerender();
        });
      };
      $("#ua", root).onclick = () => $$(".u", root).forEach((c) => (c.checked = true));
      $("#un", root).onclick = () => $$(".u", root).forEach((c) => (c.checked = false));
      $("#usage", root).onsubmit = (e) => {
        e.preventDefault();
        const want = new Set($$(".u:checked", root).map((c) => c.value));
        const add = prods.filter((p) => want.has(p.id) && !userIds.has(p.id)).map((p) => p.id);
        const rem = prods.filter((p) => !want.has(p.id) && userIds.has(p.id)).map((p) => p.id);
        if (!add.length && !rem.length) return toast("No changes.", "info");
        guard(async () => {
          await save(`Assign ${pathLabel}: +${add.length} / −${rem.length} product(s)\n\n${[...add.map((x) => `+ ${getProduct(x).name} [${x}]`), ...rem.map((x) => `− ${getProduct(x).name} [${x}]`)].join("\n")}`, (L, P) => {
            for (const pid of add) {
              const p = P.products.find((x) => x.id === pid); if (!p) continue;
              const list = sec.multi ? (p.picks[sec.id] || []) : [];
              if (!list.includes(id)) list.push(id);
              p.picks[sec.id] = list; p.updated = nowIso();
            }
            for (const pid of rem) {
              const p = P.products.find((x) => x.id === pid); if (!p) continue;
              p.picks[sec.id] = (p.picks[sec.id] || []).filter((x) => x !== id);
              if (!p.picks[sec.id].length) delete p.picks[sec.id];
              p.updated = nowIso();
            }
          });
          toast(`Added to ${add.length} product(s), removed from ${rem.length}.${rem.length && !sec.multi ? " Removed products now have this section empty (left out of the PDF)." : ""}`);
          rerender();
        });
      };
      $$("[data-restore]", root).forEach((b) => (b.onclick = () => guard(async () => {
        const n = +b.dataset.restore;
        const nv = await save(`Restore v${n} text of ${pathLabel} as new draft`, (L) => {
          const x = L.phrases.find((y) => y.id === id);
          return addVersion(x, x.versions.find((y) => y.n === n).text, me(), `Restored text of v${n}`).n;
        });
        toast(`Created draft v${nv} with the text of v${n}. Approve it to roll back.`);
        rerender();
      })));
    },
  };
}

// ---------------------------------------------------------------- approvals
export function approvals() {
  const lib = state.lib, use = usageCounts(state.P), S = lib.settings;
  const rows = state.L.phrases.filter((ph) => draftOf(ph)).map((ph) => ({ ph, v: draftOf(ph), a: approvedOf(ph), path: lib.path(ph.section), can: canApprove(S, draftOf(ph), me()) }))
    .sort((x, y) => x.path.localeCompare(y.path) || x.ph.order - y.ph.order);
  return {
    html: `<h1>Approvals</h1><p class="sub">Draft wording waiting for review. Only approved versions can go into an issued PDF.</p>
    ${rows.length ? `<div class="tablewrap"><table><tr><th style="width:28px"><input type="checkbox" id="all"></th><th style="width:28%">Phrase</th><th>Change</th><th style="text-align:right">Used by</th></tr>
      ${rows.map((r) => `<tr><td><input class="pick" type="checkbox" value="${r.ph.id}:${r.v.n}" ${r.can[0] ? "" : "disabled"}></td>
        <td><div class="small muted">${esc(r.path)}</div>${codeTag(r.ph)}<a href="#/phrase/${r.ph.id}"><b>${esc(r.ph.label)}</b></a>
          <div class="small muted">v${r.v.n} by ${esc(r.v.by)} · ${esc(when(r.v.at))}</div>${r.v.reason ? `<div class="small">${esc(r.v.reason)}</div>` : ""}
          ${r.can[0] ? "" : `<div class="small" style="color:var(--bad)">${esc(r.can[1])}</div>`}</td>
        <td>${r.a ? `<div class="diff">${wordDiff(r.a.text, r.v.text)}</div>` : `<span class="pill warn">new phrase</span><div class="text" style="margin-top:4px">${esc(r.v.text)}</div>`}</td>
        <td style="text-align:right">${use.get(r.ph.id) || 0}</td></tr>`).join("")}</table></div>
    <div class="sticky-actions"><button class="btn primary" id="ok">Approve selected</button><button class="btn danger" id="no">Reject selected</button>
      <span class="small muted">Approving changes every product that uses the phrase. They then show on Re-issue.</span></div>` : '<div class="panel muted">No drafts waiting.</div>'}`,
    bind(root) {
      if (!rows.length) return;
      $("#all", root).onclick = (e) => $$(".pick:not(:disabled)", root).forEach((c) => (c.checked = e.target.checked));
      const act = (approve) => {
        const sel = $$(".pick:checked", root).map((c) => c.value.split(":"));
        if (!sel.length) return toast("Tick at least one draft.", "bad");
        guard(async () => {
          const r = await save(`${approve ? "Approve" : "Reject"} ${sel.length} draft(s)\n\n${sel.map(([id, n]) => `- ${lib.name(id)} v${n} (${lib.path(lib.ph.get(id).section)})`).join("\n")}`, (L) => {
            let ok = 0, skipped = 0;
            for (const [id, n] of sel) {
              const x = L.phrases.find((y) => y.id === id);
              const v = x && x.versions.find((y) => y.n === +n);
              if (!v || v.status !== "draft") { skipped++; continue; }
              if (approve) {
                if (!canApprove(L.settings, v, me())[0]) { skipped++; continue; }
                approveVersion(x, +n, me());
              } else Object.assign(v, { status: "rejected", approvedBy: me(), approvedAt: nowIso() });
              ok++;
            }
            return { ok, skipped };
          });
          toast(`${approve ? "Approved" : "Rejected"} ${r.ok} draft(s).${r.skipped ? ` ${r.skipped} skipped.` : ""}`);
          rerender();
        });
      };
      $("#ok", root).onclick = () => act(true);
      $("#no", root).onclick = () => act(false);
    },
  };
}

// ---------------------------------------------------------------- template
export function template() {
  const lib = state.lib;
  const codePrefixOf = (sid) => { const parts = []; let x = lib.sec.get(sid); while (x) { parts.unshift(x.abbr || "?"); x = lib.sec.get(x.parent); } return parts.join("-") + "-NN"; };
  const counts = new Map();
  for (const p of state.L.phrases) if (!p.retired) counts.set(p.section, (counts.get(p.section) || 0) + 1);
  return {
    html: `<div class="row"><h1>Template</h1><div class="spacer"></div><a class="btn primary" href="#/section/new">New section</a></div>
    <p class="sub">The sections every PRO can contain, in document order. A product only shows a section when it has a phrase picked for it.</p>
    <div class="tablewrap"><table><tr><th>Section</th><th>Codes</th><th>Heading</th><th>Picks</th><th>Options</th><th>Rules</th><th style="width:200px"></th></tr>
      ${lib.flat(true).map(([s, d]) => `<tr style="${s.active ? "" : "opacity:.55"}"><td class="d${d}"><a href="#/section/${s.id}"><b>${esc(s.title)}</b></a>${s.active ? "" : ' <span class="pill muted">off</span>'}
          ${s.guidance ? `<div class="small muted">${esc(s.guidance)}</div>` : ""}</td>
        <td class="small"><code class="pcode">${esc(lib.isLeaf(s.id) || counts.get(s.id) ? codePrefixOf(s.id) : codePrefixOf(s.id).replace(/-NN$/, "-\u2026"))}</code></td>
        <td class="small">${{ heading: "Heading", inline: "Inline label", none: "None" }[s.heading]}</td>
        <td class="small">${s.multi ? `Several (${s.bullets ? "bullets" : "paragraphs"})` : "One"}</td>
        <td class="small">${counts.get(s.id) || 0} · <a href="#/phrases/new?section=${s.id}">add</a></td>
        <td class="small">${s.required ? '<span class="pill warn">required</span>' : ""}</td>
        <td style="white-space:nowrap"><button class="btn small" data-mv="${s.id}:up" title="Move up">↑</button> <button class="btn small" data-mv="${s.id}:down" title="Move down">↓</button>
          <a class="btn small" href="#/section/new?parent=${s.id}">+ sub</a> <button class="btn small" data-tg="${s.id}">${s.active ? "Turn off" : "Turn on"}</button></td></tr>`).join("")}
    </table></div>
    <p class="help">Heading styles: <b>Heading</b> = bold heading line; <b>Inline label</b> = “LABEL: text” (used for countries); <b>None</b> = text only. Turning a section off removes it from every document but keeps its phrases and history.</p>`,
    bind(root) {
      $$("[data-mv]", root).forEach((b) => (b.onclick = () => guard(async () => {
        const [sid, dir] = b.dataset.mv.split(":");
        await save(`Move section ${lib.path(sid)} ${dir}`, (L) => {
          const s = L.sections.find((x) => x.id === sid);
          const sibs = L.sections.filter((x) => (x.parent || null) === (s.parent || null)).sort((a, c) => a.order - c.order);
          sibs.forEach((x, i) => (x.order = (i + 1) * 10));
          const i = sibs.indexOf(s), j = dir === "up" ? i - 1 : i + 1;
          if (j < 0 || j >= sibs.length) return;
          [sibs[i].order, sibs[j].order] = [sibs[j].order, sibs[i].order];
        });
        rerender();
      })));
      $$("[data-tg]", root).forEach((b) => (b.onclick = () => guard(async () => {
        const s = lib.sec.get(b.dataset.tg);
        await save(`Turn ${s.active ? "off" : "on"} section ${lib.path(s.id)}`, (L) => { const x = L.sections.find((y) => y.id === s.id); x.active = !x.active; });
        toast(s.active ? "Section switched off: it is left out of every document." : "Section switched back on.");
        rerender();
      })));
    },
  };
}

export function sectionEdit({ id }, q) {
  const lib = state.lib, sec = id && id !== "new" ? lib.sec.get(id) : null;
  if (id && id !== "new" && !sec) return { html: "<p>Section not found.</p>" };
  const parent = sec ? sec.parent : q.parent || null;
  const all = lib.flat(true);
  return {
    html: `<h1>${sec ? esc(sec.title) : "New section"}</h1><form class="panel" style="max-width:760px" id="f">
      <label>Title</label><input type="text" name="title" value="${esc(sec?.title || "")}" required>
      <label>Abbreviation (for phrase codes)</label><input type="text" name="abbr" id="abbr" value="${esc(sec?.abbr || "")}" placeholder="e.g. PFAS" style="max-width:200px;font-family:Consolas,monospace">
      <div class="help">Phrase codes are built as section-subsection-number, e.g. <code>INV-KR-01</code>. Changing this only affects phrases created afterwards; existing codes stay the same so references don’t break.</div>
      <label>Inside</label><select name="parent"><option value="">— top level —</option>${all.filter(([s]) => !sec || s.id !== sec.id).map(([s, d]) => opt(s.id, "— ".repeat(d) + s.title, s.id === parent)).join("")}</select>
      ${sec ? "" : `<label>Place after</label><select name="after"><option value="">— at the end —</option>${all.map(([s, d]) => opt(s.id, "— ".repeat(d) + s.title)).join("")}</select><div class="help">Only applies among sections inside the same parent.</div>`}
      <label>Heading style</label><select name="heading">${[["heading", "Heading line"], ["inline", "Inline label (“LABEL: text”)"], ["none", "No heading"]].map(([k, l]) => opt(k, l, (sec?.heading || "heading") === k)).join("")}</select>
      <label class="inline"><input type="checkbox" name="multi" value="1" ${sec?.multi ? "checked" : ""}> Products can pick several options (a list)</label>
      <label class="inline"><input type="checkbox" name="bullets" value="1" ${!sec || sec.bullets ? "checked" : ""}> Show several picks as bullet points</label>
      <label class="inline"><input type="checkbox" name="required" value="1" ${sec?.required ? "checked" : ""}> Required (cannot issue with this section empty)</label>
      <label>Guidance for authors</label><input type="text" name="guidance" value="${esc(sec?.guidance || "")}">
      <label>Import aliases (advanced)</label><textarea name="aliases" class="mono" rows="3">${esc((sec?.aliases || []).join("\n"))}</textarea>
      <div class="help">For the PDF importer: one regular expression per line marking where this section starts in an old PDF, when its heading differs from the title or it has no heading.</div>
      <p><button class="btn primary">Save</button> <a class="btn" href="#/template">Cancel</a></p></form>`,
    bind(root) {
      if (!sec) $("input[name=title]", root).oninput = (e) => { const a = $("#abbr", root); if (!a.dataset.touched) a.value = suggestAbbr(e.target.value.trim()); };
      $("#abbr", root).oninput = (e) => (e.target.dataset.touched = 1);
      $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        const vals = { title: v.title.trim(), abbr: cleanAbbr(v.abbr) || suggestAbbr(v.title.trim()), parent: v.parent || null, heading: v.heading, multi: v.multi === "1", bullets: v.bullets === "1",
          required: v.required === "1", guidance: v.guidance.trim(), aliases: v.aliases.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) };
        for (const a of vals.aliases) { try { new RegExp(a); } catch { return toast(`Not a valid pattern: ${a}`, "bad"); } }
        guard(async () => {
          await save(`${sec ? "Edit" : "Add"} section ${vals.title}`, (L) => {
            if (L.sections.some((x) => x.id !== sec?.id && (x.parent || null) === vals.parent && x.abbr === vals.abbr)) throw new UserError(`Another section at this level already uses the abbreviation ${vals.abbr}.`);
            if (sec) {
              const s = L.sections.find((x) => x.id === sec.id);
              if (vals.parent === s.id) vals.parent = s.parent;
              Object.assign(s, vals);
            } else {
              const after = L.sections.find((x) => x.id === v.after && (x.parent || null) === vals.parent);
              const sibs = L.sections.filter((x) => (x.parent || null) === vals.parent);
              const s = { id: newId("s"), order: after ? after.order + 5 : Math.max(0, ...sibs.map((x) => x.order)) + 10, active: true, ...vals };
              L.sections.push(s);
              [...sibs, s].sort((a, b) => a.order - b.order).forEach((x, i) => (x.order = (i + 1) * 10));
            }
          });
          toast(sec ? "Section saved." : "Section added. Add phrase options to it next, then pick them on each product.");
          navigate("#/template");
        });
      };
    },
  };
}

// ---------------------------------------------------------------- import
let lastImport = null;
export function importView(_p, q) {
  const reports = q.result && lastImport ? lastImport : null;
  if (reports) return importResult(reports);
  return {
    html: `<h1>Import existing PRO PDFs</h1><p class="sub">Select one or many PDFs. Each becomes a product; its text is matched to the phrase library section by section. Files are read in your browser.</p>
    <form class="panel" style="max-width:760px" id="f">
      <label>PDF files</label><input type="file" name="pdfs" accept=".pdf,application/pdf" multiple required>
      <label class="inline"><input type="checkbox" name="upd" value="1"> If a product already exists, replace its phrase choices with what the PDF says</label>
      <label class="inline"><input type="checkbox" name="near" value="1"> Link near matches (97%+ similar) to the existing option instead of creating drafts</label>
      <div class="help" style="margin-left:24px">Off by default: any real wording difference (even “F963” vs “F963-23”) becomes a draft so nothing changes silently.</div>
      <p><button class="btn primary">Import</button></p>
      <ul class="plain small muted"><li>Wording identical to an existing option (ignoring line breaks and PDF punctuation glitches) is linked to it.</li>
        <li>Wording that differs is added as a <b>new draft option</b>, with the differences shown. Approve it, or switch the product to the existing option from the phrase page.</li>
        <li>Sections missing from the PDF are left out for that product. Revision and issue date are read from the PDF.</li>
        <li>Works on text-based PDFs; scanned images need OCR first.</li></ul></form>`,
    bind(root) {
      $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const files = [...e.target.pdfs.files];
        const upd = e.target.upd.checked, near = e.target.near.checked;
        guard(async () => {
          const parsed = [];
          for (let i = 0; i < files.length; i++) {
            busy(true, `Reading ${files[i].name} (${i + 1} of ${files.length})…`);
            try { parsed.push({ name: files[i].name, pages: await pdfToPages(new Uint8Array(await files[i].arrayBuffer())) }); }
            catch (err) { parsed.push({ name: files[i].name, error: `Could not read PDF: ${err.message}` }); }
          }
          const reports = await save(`Import ${files.length} PDF(s): ${files.map((f) => f.name).join(", ").slice(0, 300)}`, (L, P) => {
            const imp = new Importer(L, P, (x) => new Lib(x), me(), { linkNear: near, updateExisting: upd });
            return parsed.map((f) => (f.error ? { file: f.name, error: f.error } : imp.run(f.pages, f.name)));
          }, "Matching and saving…");
          lastImport = reports;
          navigate("#/import?result=1");
        });
      };
    },
  };
}

function importResult(reports) {
  const ok = reports.filter((r) => !r.error);
  const nNew = ok.reduce((a, r) => a + r.newPhrases, 0);
  const pct = (x) => (x * 100).toFixed(1) + "%";
  const nm = (id, fallback) => esc(state.lib.name(id) || fallback || "");
  return {
    html: `<h1>Import results</h1><p class="sub">${ok.length} of ${reports.length} file(s) imported. ${nNew} new draft phrase(s) created.${nNew ? ' <a href="#/approvals">Review them →</a>' : ""}</p>
    ${reports.map((r) => r.error ? `<div class="panel"><b>${esc(r.file)}</b> <span class="pill bad">not imported</span><p class="small">${esc(r.error)}${r.productId ? ` <a href="#/product/${r.productId}">Open product</a>` : ""}</p></div>` : (() => {
      const c = (o) => r.entries.filter((e) => e.outcome === o).length;
      return `<div class="panel"><div class="row"><div><b>${esc(r.file)}</b> → <a href="#/product/${r.productId}">${esc(r.productName)}</a> <span class="pill ${r.updated ? "info" : "ok"}">${r.updated ? "updated" : "created"}</span>
        <div class="small muted">Rev ${r.revision} · ${esc(r.issueDate)}${Object.entries(r.fields).map(([k, v]) => ` · ${esc(k)} = ${esc(v)}`).join("")}</div></div><div class="spacer"></div>
        <span class="small"><span class="pill ok">${c("matched")} matched</span>${c("near") ? ` <span class="pill info">${c("near")} near match</span>` : ""} <span class="pill warn">${c("new")} new wording</span> <span class="pill muted">${c("missing") + c("empty")} left out</span></span></div>
        <details style="margin-top:8px" ${c("new") || c("near") ? "open" : ""}><summary>Section details</summary><table style="margin-top:6px">
        ${r.entries.map((e) => `<tr><td class="small" style="width:38%">${esc(e.path)}</td><td class="small">${
          e.outcome === "matched" ? `<span class="pill ok">matched</span> <a href="#/phrase/${e.phraseId}">${nm(e.phraseId, e.label)}</a>${e.draft ? ' <span class="pill warn">draft</span>' : ""}`
          : e.outcome === "near" ? `<span class="pill info">near match – linked</span> <a href="#/phrase/${e.phraseId}">${nm(e.phraseId, e.label)}</a> <span class="muted">${pct(e.score)}</span><div class="small muted" style="margin-top:4px">Library wording vs PDF (library wording will be used):</div><div class="diff small">${e.diff}</div>`
          : e.outcome === "new" ? `<span class="pill warn">new draft</span> <a href="#/phrase/${e.phraseId}">${nm(e.phraseId, e.label)}</a>${e.closest ? ` <span class="muted">closest: <a href="#/phrase/${e.closestId}">${nm(e.closestId, e.closest)}</a> (${pct(e.score)})</span>` : ""}${e.diff ? `<div class="small muted" style="margin-top:4px">Closest library wording vs PDF:</div><div class="diff small">${e.diff}</div>` : ""}`
          : e.outcome === "list" ? `<span class="pill ok">${e.matched} matched</span>${e.created.length ? ` <span class="pill warn">${e.created.length} new</span>:` : ""}${e.created.map((x) => `<div style="margin-top:4px"><a href="#/phrase/${x.phraseId}">${nm(x.phraseId, x.label)}</a>${x.diff ? `<div class="diff small">${x.diff}</div>` : ""}</div>`).join("")}${(e.near || []).map((x) => `<div style="margin-top:4px"><span class="pill info">near</span> <a href="#/phrase/${x.phraseId}">${nm(x.phraseId, x.label)}</a><div class="diff small">${x.diff}</div></div>`).join("")}`
          : '<span class="pill muted">not in PDF – left out</span>'}</td></tr>`).join("")}</table>
        ${r.unrecognised.length ? `<p class="small"><b>Text before the first recognised section</b> (not imported):</p><div class="text small">${esc(r.unrecognised.join("\n"))}</div>` : ""}</details></div>`;
    })()).join("")}
    <p><a class="btn" href="#/import">Import more</a> <a class="btn" href="#/products">Go to products</a></p>`,
  };
}

// ---------------------------------------------------------------- audit (git history)
export function audit(_p, q) {
  const page = +(q.page || 1);
  return {
    html: `<h1>History</h1><p class="sub">Every change is a commit in <a href="https://github.com/${esc(GH.conn.owner)}/${esc(GH.conn.repo)}/commits" target="_blank">${esc(GH.conn.owner)}/${esc(GH.conn.repo)}</a>, signed by the GitHub user who made it. Newest first.</p>
    <div id="list" class="muted">Loading…</div>`,
    async bind(root) {
      try {
        const commits = await GH.listCommits({ page: String(page) });
        $("#list", root).classList.remove("muted");
        $("#list", root).innerHTML = `<div class="tablewrap"><table><tr><th>When</th><th>Who</th><th>Change</th><th></th></tr>
          ${commits.map((c) => `<tr><td class="small" style="white-space:nowrap">${esc(when(c.commit.author.date))}</td><td class="small">${esc(c.author ? c.author.login : c.commit.author.name)}</td>
            <td class="small" style="white-space:pre-wrap">${esc(c.commit.message.replace(/\s*\[[^\]]+\]/g, ""))}</td><td><a class="small" href="${c.html_url}" target="_blank">view</a></td></tr>`).join("")}</table></div>
          <p>${page > 1 ? `<a class="btn" href="#/audit?page=${page - 1}">← Newer</a> ` : ""}${commits.length === 100 ? `<a class="btn" href="#/audit?page=${page + 1}">Older →</a>` : ""}</p>`;
      } catch (e) { $("#list", root).textContent = "Could not load history: " + e.message; }
    },
  };
}

// ---------------------------------------------------------------- settings
export function settings() {
  const s = state.lib.settings;
  return {
    html: `<h1>Settings</h1>
    <form class="panel" style="max-width:760px" id="f">
      <label>Document title</label><input type="text" name="docTitle" value="${esc(s.docTitle)}">
      <label>Subtitle</label><input type="text" name="docSubtitle" value="${esc(s.docSubtitle)}">
      <label>Note under “Products covered”</label><input type="text" name="productsNote" value="${esc(s.productsNote)}">
      <label>File name prefix for issued PDFs</label><input type="text" name="filePrefix" value="${esc(s.filePrefix)}">
      <label class="inline" style="margin-top:14px"><input type="checkbox" name="fourEyes" value="1" ${s.fourEyes ? "checked" : ""}> Four-eyes rule: the person who writes a phrase version cannot approve it</label>
      <label>Approvers (GitHub usernames, one per line)</label><textarea name="approvers" rows="3" class="mono" placeholder="Leave empty to let anyone with access approve">${esc((s.approvers || []).join("\n"))}</textarea>
      <p><button class="btn primary">Save settings</button></p></form>
    <div class="panel" style="max-width:760px"><h3 style="margin-top:0">Connection</h3>
      <div class="kv"><div>Signed in as</div><div>${esc(me())}</div><div>Data repo</div><div><a href="https://github.com/${esc(GH.conn.owner)}/${esc(GH.conn.repo)}" target="_blank">${esc(GH.conn.owner)}/${esc(GH.conn.repo)}</a> (branch ${esc(GH.conn.branch)})</div></div>
      <p><button class="btn" id="out">Sign out on this browser</button> <button class="btn" id="bk">Download a backup (ZIP)</button> <button class="btn" id="reload">Reload data</button></p>
      <p class="help">The data repo itself is the backup: every past state is in its git history and can be restored from GitHub.</p></div>`,
    bind(root) {
      $("#f", root).onsubmit = (e) => {
        e.preventDefault();
        const v = form(e.target);
        guard(async () => {
          await save("Change settings", (L) => {
            Object.assign(L.settings, { docTitle: v.docTitle.trim(), docSubtitle: v.docSubtitle.trim(), productsNote: v.productsNote.trim(), filePrefix: v.filePrefix.trim() || "PRO_CC",
              fourEyes: v.fourEyes === "1", approvers: v.approvers.split(/[\s,]+/).map((x) => x.trim().replace(/^@/, "")).filter(Boolean) });
          });
          toast("Settings saved.");
          rerender();
        });
      };
      $("#out", root).onclick = () => { GH.signOut(); location.hash = "#/"; location.reload(); };
      $("#reload", root).onclick = () => guard(async () => { busy(true, "Reloading…"); await load(); toast("Data reloaded."); rerender(); });
      $("#bk", root).onclick = () => zipDownload([
        { name: "library.json", bytes: new TextEncoder().encode(JSON.stringify(state.L, null, 1)) },
        { name: "products.json", bytes: new TextEncoder().encode(JSON.stringify(state.P, null, 1)) },
      ], `pro-builder-backup-${todayIso()}.zip`);
    },
  };
}
