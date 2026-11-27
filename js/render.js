// Render a built document to PDF in the browser with pdfmake.
import { blocks, fill, formatDate } from "./doc.js";

const W = 612, LM = 65, RM = 65, CW = W - LM - RM;
const INK = "#1b2a3a", RULE = "#9aa4ae", LINK = "#1f4e8c";

function runs(s) {
  const out = [];
  const re = /\*\*(.+?)\*\*|\^(.+?)\^|(https?:\/\/[^\s]+)/g;
  let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ text: m[1], bold: true });
    else if (m[2] !== undefined) out.push({ text: m[2], sup: true });
    else {
      let url = m[3], trail = "";
      while (/[.,;)]$/.test(url)) { trail = url.slice(-1) + trail; url = url.slice(0, -1); }
      out.push({ text: url, link: url, color: LINK, decoration: "underline" });
      if (trail) out.push({ text: trail });
    }
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out.length ? out : [{ text: "" }];
}

// Bullets are drawn as a real "\u2022" character (not a vector dot) so the PDF text can be re-imported.
const bullet = (textRuns) => ({ columns: [{ width: 11, text: "\u2022" }, { width: "*", text: textRuns }], columnGap: 1, margin: [8, 0, 0, 2] });
const bulletList = (items) => ({ stack: items.map((t) => bullet(t)), style: "list" });

function contentFor(n, depth, content) {
  const sec = n.sec;
  let prefix = null;
  const hstyle = depth ? "h2" : "h1";
  if (sec.heading === "heading") content.push({ text: runs(sec.title), style: hstyle, headlineLevel: 1 });
  else if (sec.heading === "inline") prefix = sec.title;
  if (sec.multi && sec.bullets && n.items.length) {
    content.push(bulletList(n.items.map((it) => runs(it.text.split(/\r?\n/).map((l) => l.trim().replace(/^[-*\u2022]\s+/, "")).filter(Boolean).join(" ")))));
  } else {
    for (const it of n.items) {
      for (const [kind, val] of blocks(it.text)) {
        if (kind === "ul") {
          if (prefix) { content.push({ text: [{ text: prefix + ":", bold: true }], style: "body" }); prefix = null; }
          content.push(bulletList(val.map((v) => runs(v))));
        } else if (kind === "h") {
          content.push({ text: runs(val), style: hstyle, headlineLevel: 1 });
        } else {
          const r = runs(val);
          if (prefix) { r.unshift({ text: prefix + ": ", bold: true }); prefix = null; }
          content.push({ text: r, style: "body" });
        }
      }
    }
  }
  n.children.forEach((k) => contentFor(k, depth + 1, content));
}

export function docDefinition(doc, revision, issueDate, watermark) {
  const s = doc.settings, p = doc.product;
  const title = s.docTitle || "Product Regulatory Overview (PRO)";
  const dateTxt = formatDate(issueDate);
  const footnote = p.footnote ? fill(p.footnote, doc.fields).trim() : "";
  const covered = (p.covered || p.name).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const coveredCell = [];
  covered.forEach((c, i) => coveredCell.push({ text: runs(c) }, ...(i < covered.length - 1 ? [] : [])));
  if (s.productsNote) coveredCell.push({ text: "• " + s.productsNote, fontSize: 8.5, margin: [0, 2, 0, 0] });
  const content = [
    { text: title, fontSize: 15, bold: true, color: INK },
    { text: s.docSubtitle || "", fontSize: 10.5, color: "#4a5562", margin: [0, 1, 0, 10] },
    {
      table: {
        widths: [110, "*"],
        body: [
          [{ text: "Company", bold: true, fillColor: "#eef1f4" }, { text: [...runs(p.company || ""), ...(footnote ? [{ text: "1", sup: true }] : [])] }],
          [{ text: "Products covered", bold: true, fillColor: "#eef1f4" }, { stack: coveredCell }],
        ],
      },
      layout: { hLineWidth: () => 0.5, vLineWidth: () => 0.5, hLineColor: () => RULE, vLineColor: () => RULE,
        paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 5, paddingBottom: () => 5 },
      margin: [0, 0, 0, 6],
    },
  ];
  doc.tree.forEach((n) => contentFor(n, 0, content));
  const bottom = footnote ? 84 : 52;
  return {
    pageSize: "LETTER",
    pageMargins: [LM, 66, RM, bottom],
    info: { title: `${title} – ${p.name}`, author: p.company, subject: `Revision ${revision}, ${dateTxt}` },
    defaultStyle: { font: "Roboto", fontSize: 9.5, lineHeight: 1.22, color: "#111111" },
    styles: {
      body: { margin: [0, 0, 0, 4] },
      list: { margin: [0, 0, 0, 4] },
      h1: { fontSize: 10.5, bold: true, color: INK, margin: [0, 8, 0, 3] },
      h2: { fontSize: 9.8, bold: true, color: INK, margin: [0, 6, 0, 3] },
    },
    header: (page) => page > 1 ? {
      margin: [LM, 26, RM, 0],
      stack: [
        { text: title, bold: true, fontSize: 8.5 },
        { text: p.name, fontSize: 8.5 },
        { canvas: [{ type: "line", x1: 0, y1: 3, x2: CW, y2: 3, lineWidth: 0.5, lineColor: RULE }] },
      ],
    } : null,
    footer: (page) => {
      const parts = [];
      if (page === 1 && footnote) {
        parts.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: 115, y2: 0, lineWidth: 0.5, lineColor: RULE }] });
        parts.push({ text: [{ text: "1", sup: true }, { text: " " + footnote }], fontSize: 7.8, lineHeight: 1.15, margin: [0, 3, 0, 6] });
      }
      parts.push({ columns: [{ text: `Revision ${revision}` }, { text: String(page), alignment: "center" }, { text: `Date issued: ${dateTxt}`, alignment: "right" }], fontSize: 8, color: "#333333" });
      const top = page === 1 && footnote ? 6 : bottom - 30;
      return { margin: [LM, top, RM, 0], stack: parts };
    },
    pageBreakBefore: (node, following) => node.headlineLevel === 1 && following.length === 0,
    watermark: watermark ? { text: watermark, color: "#c0392b", opacity: 0.12, bold: true, fontSize: 44 } : undefined,
    content,
  };
}

export function renderPdf(doc, revision, issueDate, watermark) {
  const dd = docDefinition(doc, revision, issueDate, watermark);
  return new Promise((resolve, reject) => {
    try {
      window.pdfMake.createPdf(dd).getBuffer((buf) => resolve(new Uint8Array(buf)));
    } catch (e) { reject(e); }
  });
}
