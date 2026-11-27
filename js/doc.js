// Assemble a product's document from the template + its phrase picks.
// Phrase markup: "- " bullet, **bold**, ^1^ superscript, "## " heading line, {placeholder}; each line = paragraph.

export const PH_RE = /\{([A-Za-z0-9_]+)\}/g;
export const BULLET_RE = /^\s*(?:[-*•])\s+/;

export function formatDate(d) {
  if (typeof d === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return d;
    d = new Date(+m[1], +m[2] - 1, +m[3]);
  }
  return `${d.toLocaleString("en-US", { month: "long" })} ${d.getDate()}, ${d.getFullYear()}`;
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function productFields(p) {
  return { product_name: p.name, family: p.family || "", company: p.company || "", ...(p.fields || {}) };
}

export function fill(text, fields, missing) {
  return text.replace(PH_RE, (m, k) => {
    const v = fields[k];
    if (v !== undefined && v !== null && String(v) !== "") return String(v);
    if (missing) missing.add(k);
    return m;
  });
}

export function toPlain(markup) {
  return (markup || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((s) => {
    if (BULLET_RE.test(s)) s = "• " + s.replace(BULLET_RE, "");
    if (s.startsWith("## ")) s = s.slice(3);
    return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\^(.+?)\^/g, "$1");
  }).join("\n");
}

export function blocks(text) {
  const out = [];
  for (const line of (text || "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    if (BULLET_RE.test(s)) {
      const item = s.replace(BULLET_RE, "");
      if (out.length && out[out.length - 1][0] === "ul") out[out.length - 1][1].push(item);
      else out.push(["ul", [item]]);
    } else if (s.startsWith("## ")) out.push(["h", s.slice(3)]);
    else out.push(["p", s]);
  }
  return out;
}

/**
 * Build the document tree for a product.
 * Sections with no picked phrase (and no non-empty subsections) are suppressed.
 */
export function build(lib, product, { includeDrafts = false } = {}) {
  const doc = { product, fields: productFields(product), missing: new Set(), warnings: [], blockers: [], snapshot: [], usedDrafts: false };
  const picks = product.picks || {};
  const node = (sec) => {
    const kids = lib.kids(sec.id).filter((c) => c.active).map(node).filter(Boolean);
    const ids = [...(picks[sec.id] || [])].filter((id) => lib.ph.has(id))
      .sort((a, b) => lib.ph.get(a).order - lib.ph.get(b).order);
    const items = [];
    for (const pid of ids) {
      const ph = lib.ph.get(pid);
      const ap = lib.approved(pid), dr = lib.draft(pid);
      let v = null;
      if (includeDrafts && dr) { v = dr; doc.usedDrafts = true; }
      else if (ap) v = ap;
      else if (dr) {
        v = dr; doc.usedDrafts = true;
        doc.blockers.push(`“${ph.label}” in ${lib.path(sec.id)} has no approved version yet`);
      }
      if (!v) continue;
      if (ph.retired) doc.warnings.push(`“${ph.label}” in ${lib.path(sec.id)} is retired`);
      items.push({ phrase: ph, version: v, text: fill(v.text, doc.fields, doc.missing) });
      doc.snapshot.push([sec.id, pid, v.n]);
    }
    if (!items.length && !kids.length) {
      if (sec.required) doc.blockers.push(`Required section “${lib.path(sec.id)}” is empty`);
      return null;
    }
    return { sec, items, children: kids };
  };
  doc.tree = lib.kids(null).filter((s) => s.active).map(node).filter(Boolean);
  for (const k of [...doc.missing].sort()) doc.blockers.push(`Placeholder {${k}} has no value for this product`);
  doc.settings = lib.settings;
  doc.text = docText(doc);
  return doc;
}

/** Plain text of the body (no revision/date): used for change detection and revision diffs. */
export function docText(doc) {
  const p = doc.product, s = doc.settings;
  const lines = [s.docTitle || "", s.docSubtitle || "", `Company: ${p.company}`, "Products covered:"];
  lines.push(...(p.covered || p.name).split(/\r?\n/).map((x) => x.trim()).filter(Boolean));
  if (p.footnote) lines.push(`Footnote: ${fill(p.footnote, doc.fields)}`);
  const walk = (n, depth) => {
    const sec = n.sec;
    if (sec.heading === "heading") { lines.push(""); lines.push("#".repeat(depth + 1) + " " + sec.title); }
    let prefix = sec.heading === "inline" ? sec.title + ": " : "";
    for (const it of n.items) {
      let t = toPlain(it.text);
      if (sec.multi && sec.bullets) t = "• " + t.replace(/\n/g, " ");
      lines.push(prefix + t);
      prefix = "";
    }
    n.children.forEach((k) => walk(k, depth + 1));
  };
  doc.tree.forEach((n) => walk(n, 0));
  return lines.join("\n").trim() + "\n";
}
