// Text comparison helpers built on jsdiff (window.Diff).
const D = () => window.Diff;

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** HTML word diff: <del>old</del><ins>new</ins> */
export function wordDiff(a, b) {
  return D().diffWordsWithSpace(a || "", b || "")
    .map((p) => (p.added ? `<ins>${esc(p.value)}</ins>` : p.removed ? `<del>${esc(p.value)}</del>` : esc(p.value)))
    .join("");
}

/** Changed line blocks only, each with a word diff. */
export function lineDiff(a, b) {
  const parts = D().diffLines(a || "", b || "");
  const rows = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p.added && !p.removed) continue;
    if (p.removed && parts[i + 1] && parts[i + 1].added) {
      rows.push({ old: p.value, new: parts[i + 1].value, diff: wordDiff(p.value, parts[i + 1].value) });
      i++;
    } else if (p.removed) rows.push({ old: p.value, new: "", diff: `<del>${esc(p.value)}</del>` });
    else rows.push({ old: "", new: p.value, diff: `<ins>${esc(p.value)}</ins>` });
  }
  return rows;
}

function quickRatio(a, b) {
  const c = new Map();
  for (const ch of a) c.set(ch, (c.get(ch) || 0) + 1);
  let m = 0;
  for (const ch of b) { const n = c.get(ch); if (n) { m++; c.set(ch, n - 1); } }
  return (2 * m) / (a.length + b.length);
}

/** Similarity 0..1 like Python difflib ratio (2*matches / total length). */
export function ratio(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.6) return 0;
  if (quickRatio(a, b) < 0.6) return 0;
  let m = 0;
  for (const p of D().diffChars(a, b)) if (!p.added && !p.removed) m += p.value.length;
  return (2 * m) / (a.length + b.length);
}

/** True when two strings differ only in punctuation (typical PDF text-extraction noise). */
export function punctOnly(a, b) {
  for (const p of D().diffChars(a, b)) if ((p.added || p.removed) && /[A-Za-z0-9]/.test(p.value)) return false;
  return true;
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
