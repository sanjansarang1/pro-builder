// Shared state, saving, and small UI helpers.
import * as GH from "./github.js";
import { Lib, UserError, lastIssue, ensureCodes } from "./model.js";
import { build } from "./doc.js";
import { esc, sha256 } from "./textutil.js";

export { esc };

export const state = { L: null, P: null, head: null, lib: null, status: new Map(), loadedAt: 0 };

export const STATUS = {
  blocked: ["Needs attention", "bad"],
  never: ["Not issued here yet", "info"],
  outdated: ["Changed since last issue", "warn"],
  current: ["Up to date", "ok"],
};

export const me = () => (GH.conn.user ? GH.conn.user.login : "unknown");
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------- UI helpers
export function toast(msg, kind = "ok", ms = 5000) {
  const el = document.createElement("div");
  el.className = `flash ${kind}`;
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), kind === "bad" ? Math.max(ms, 9000) : ms);
}
export function busy(on, msg = "Working…") {
  $("#busy").classList.toggle("on", !!on);
  $("#busy-msg").textContent = msg;
}
export function when(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
export const pill = (st) => `<span class="pill ${STATUS[st][1]}">${STATUS[st][0]}</span>`;

export function download(bytes, filename, mime = "application/pdf") {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** Open a window synchronously (inside the click), fill it once the PDF is ready. */
export function pdfWindow() {
  const w = window.open("", "_blank");
  if (w) w.document.write("<p style='font-family:sans-serif;padding:20px'>Preparing PDF…</p>");
  return {
    show(bytes, filename) {
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      if (w && !w.closed) w.location.href = url; else download(bytes, filename);
    },
    close() { if (w && !w.closed) w.close(); },
  };
}

export async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(e);
    if (e instanceof UserError) toast(e.message, "bad");
    else if (e.status === 401) toast("GitHub rejected your token (expired or revoked). Sign in again from Settings.", "bad");
    else if (e.status === 403 || e.status === 404) toast(`GitHub said: ${e.message}. Check that your token can read and write the data repo.`, "bad");
    else toast(e.message || String(e), "bad");
    return undefined;
  } finally {
    busy(false);
  }
}

// ---------------------------------------------------------------- data
export async function computeStatuses() {
  const st = new Map();
  for (const p of state.P.products) {
    const doc = build(state.lib, p);
    const last = lastIssue(p);
    const hash = await sha256(doc.text);
    let s;
    if (doc.blockers.length) s = "blocked";
    else if (!last) s = "never";
    else s = last.hash === hash ? "current" : "outdated";
    st.set(p.id, { status: s, doc, hash, last });
  }
  state.status = st;
}

export async function setData(L, P, head) {
  state.L = L; state.P = P; state.head = head;
  state.lib = new Lib(L);
  state.loadedAt = Date.now();
  await computeStatuses();
}

export async function load() {
  const head = await GH.headSha();
  const [L, P] = await Promise.all([GH.readJSON("library.json", head), GH.readJSON("products.json", head)]);
  if (!L || !P) return false;
  await setData(L, P, head);
  // One-time upgrade: give every section an abbreviation and every phrase a code (SECTION-SUBSECTION-NN).
  if (ensureCodes(structuredClone(L))) {
    try {
      await save("Add phrase codes (section-subsection-number) and section abbreviations", (L2) => { ensureCodes(L2); }, "Adding phrase codes\u2026");
    } catch (e) {
      console.warn("Could not save phrase codes; showing them for this session only.", e);
      const L3 = structuredClone(L); ensureCodes(L3); await setData(L3, P, head);
    }
  }
  return true;
}

/**
 * Apply mutator(L, P, tx) to the latest data and commit as one change.
 * The mutator is re-run on fresh data if a colleague saved in between, so write it in terms of ids, not positions.
 */
export async function save(message, mutator, busyMsg = "Saving…") {
  busy(true, busyMsg);
  let L2, P2;
  const out = await GH.transact(message, async (tx) => {
    const L = await tx.readJSON("library.json");
    const P = await tx.readJSON("products.json");
    const bL = JSON.stringify(L), bP = JSON.stringify(P);
    const res = await mutator(L, P, tx);
    if (JSON.stringify(L) !== bL) tx.writeJSON("library.json", L);
    if (JSON.stringify(P) !== bP) tx.writeJSON("products.json", P);
    L2 = L; P2 = P;
    return res;
  }, { cache: { head: state.head, files: { "library.json": state.L, "products.json": state.P } } });
  await setData(L2, P2, out.commit);
  busy(false);
  return out.result;
}
