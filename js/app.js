// Bootstrap: sign-in, first-time setup, routing.
import * as GH from "./github.js";
import { state, $, esc, toast, busy, guard, load, setData } from "./core.js";
import * as V from "./views.js";

const routes = [
  [/^\/?$/, V.dashboard],
  [/^\/products$/, V.products],
  [/^\/products\/new$/, V.productNew],
  [/^\/product\/([^/]+)$/, V.product, ["id"]],
  [/^\/product\/([^/]+)\/history$/, V.productHistory, ["id"]],
  [/^\/reissue$/, V.reissue],
  [/^\/phrases$/, V.phrases],
  [/^\/phrases\/new$/, V.phraseNew],
  [/^\/phrase\/([^/]+)$/, V.phrase, ["id"]],
  [/^\/approvals$/, V.approvals],
  [/^\/template$/, V.template],
  [/^\/section\/([^/]+)$/, V.sectionEdit, ["id"]],
  [/^\/import$/, V.importView],
  [/^\/audit$/, V.audit],
  [/^\/settings$/, V.settings],
];
const NAV = [["#/", "Dashboard", /^\/?$/], ["#/products", "Products", /^\/products?/], ["#/phrases", "Phrase library", /^\/phrases?/],
  ["#/approvals", "Approvals", /^\/approvals/], ["#/reissue", "Re-issue", /^\/reissue/], ["#/template", "Template", /^\/(template|section)/],
  ["#/import", "Import PDFs", /^\/import/], ["#/audit", "History", /^\/audit/], ["#/settings", "Settings", /^\/settings/]];

let ready = false;

function parseHash() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = h.split("?");
  return { path, query: Object.fromEntries(new URLSearchParams(qs || "")) };
}

function renderNav(path) {
  const drafts = state.L ? state.L.phrases.filter((p) => p.versions.some((v) => v.status === "draft")).length : 0;
  $("#nav").innerHTML = ready ? NAV.map(([href, label, re]) => `<a href="${href}" class="${re.test(path) ? "on" : ""}">${label}${label === "Approvals" && drafts ? `<span class="badge">${drafts}</span>` : ""}</a>`).join("") : "";
  const u = GH.conn.user;
  $("#who").innerHTML = u ? `${u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="">` : ""}<span>${esc(u.login)}</span>` : "";
}

async function render() {
  const { path, query } = parseHash();
  renderNav(path);
  if (!ready) return;
  const root = $("#app");
  for (const [re, view, names] of routes) {
    const m = re.exec(path);
    if (!m) continue;
    const params = {};
    (names || []).forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
    try {
      const v = view(params, query);
      root.innerHTML = v.html;
      window.scrollTo(0, 0);
      if (v.bind) await v.bind(root);
    } catch (e) {
      console.error(e);
      root.innerHTML = `<div class="flash bad">Something went wrong showing this page: ${esc(e.message)}</div>`;
    }
    return;
  }
  root.innerHTML = `<p>Page not found. <a href="#/">Go to dashboard</a></p>`;
}

// ---------------------------------------------------------------- sign-in & setup
function signInView(error = "") {
  ready = false;
  renderNav("");
  const c = GH.conn;
  $("#app").innerHTML = `<div class="center-card"><div class="panel">
    <h1>Sign in to PRO Builder</h1>
    <p class="sub">PRO Builder keeps its phrase library, products and issued PDFs in a private GitHub repo. You sign in with a GitHub access token that can read and write that repo.</p>
    ${error ? `<div class="flash bad">${esc(error)}</div>` : ""}
    <ol class="steps small">
      <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → new fine-grained token</a>.</li>
      <li>Name it “PRO Builder” and pick an expiration.</li>
      <li><b>Resource owner:</b> <code>${esc(c.owner)}</code>. <b>Repository access:</b> Only select repositories → <code>${esc(c.repo)}</code>.</li>
      <li><b>Permissions → Repository → Contents:</b> Read and write.</li>
      <li>Click <b>Generate token</b>, copy it, and paste it below.</li>
    </ol>
    <form id="f">
      <label>GitHub token</label><input type="password" name="token" value="${esc(c.token)}" required autocomplete="off" placeholder="github_pat_…">
      <details style="margin-top:10px"><summary>Data repo (advanced)</summary>
        <div class="row"><div style="flex:1"><label>Owner</label><input type="text" name="owner" value="${esc(c.owner)}"></div>
          <div style="flex:1"><label>Repo</label><input type="text" name="repo" value="${esc(c.repo)}"></div>
          <div style="flex:0 0 110px"><label>Branch</label><input type="text" name="branch" value="${esc(c.branch)}"></div></div></details>
      <p><button class="btn primary">Sign in</button></p>
      <p class="help">The token is stored only in this browser. Use Settings → Sign out on shared computers.</p>
    </form></div></div>`;
  $("#f").onsubmit = (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    GH.saveConn({ token: v.token.trim(), owner: (v.owner || c.owner).trim(), repo: (v.repo || c.repo).trim(), branch: (v.branch || c.branch).trim() || "main" });
    start();
  };
}

function setupView() {
  ready = false;
  renderNav("");
  $("#app").innerHTML = `<div class="center-card"><div class="panel">
    <h1>Set up the data repo</h1>
    <p class="sub"><b>${esc(GH.conn.owner)}/${esc(GH.conn.repo)}</b> has no PRO Builder data yet.</p>
    <p>This loads the starter template and phrase library (from the public Marlex® HGX-030SP PRO, Rev 2) and that product into the repo as the first commit.</p>
    <p><button class="btn primary" id="go">Load starter library</button></p></div></div>`;
  $("#go").onclick = () => guard(async () => {
    busy(true, "Setting up…");
    const [L, P] = await Promise.all([fetch("seed/library.json").then((r) => r.json()), fetch("seed/products.json").then((r) => r.json())]);
    await GH.ensureNotEmpty();
    const out = await GH.transact("Set up PRO Builder with starter library (HGX-030SP Rev 2)", async (tx) => {
      const existing = await tx.readJSON("library.json");
      if (existing) return "exists";
      tx.writeJSON("library.json", L);
      tx.writeJSON("products.json", P);
      tx.writeText("README.md", `# PRO Builder data\n\nThis private repo holds the data for the PRO Builder app: \`library.json\` (template, phrase library, settings), \`products.json\` (products and their phrase choices) and \`issued/\` (every issued PDF with its text).\n\nEdit through the app. Every save is a commit here, so the history of this repo is the audit trail.\n`);
      return "created";
    });
    toast(out.result === "exists" ? "Data already existed; loaded it." : "Starter library loaded.");
    await start();
  });
}

async function start() {
  if (!GH.conn.token) return signInView();
  busy(true, "Connecting to GitHub…");
  try {
    await GH.whoAmI();
    let repo;
    try { repo = await GH.repoInfo(); } catch (e) {
      if (e.status === 404) return signInView(`Can’t see ${GH.conn.owner}/${GH.conn.repo}. Check the repo name and that your token was given access to it.`);
      throw e;
    }
    if (repo.permissions && !repo.permissions.push) toast("Your token can read but not write this repo. You can browse, but saving will fail.", "warn", 9000);
    $("#banner").innerHTML = repo.private ? "" : `<div class="banner"><b>Warning:</b> the data repo ${esc(repo.full_name)} is <b>public</b>. Anyone can read your phrase library and drafts. Make it private in GitHub → Settings.</div>`;
    let ok = false;
    try { ok = await load(); } catch (e) { if (e.status !== 404 && e.status !== 409) throw e; }
    if (!ok) return setupView();
    ready = true;
    await render();
  } catch (e) {
    if (e.status === 401) return signInView("GitHub rejected that token. It may be mistyped, expired or revoked.");
    signInView(e.message || String(e));
  } finally {
    busy(false);
  }
}

// ---------------------------------------------------------------- live updates from colleagues
let checking = false;
async function checkRemote() {
  if (!ready || checking || document.hidden) return;
  checking = true;
  try {
    const head = await GH.headSha();
    if (head !== state.head) {
      $("#banner").innerHTML = `<div class="banner">A colleague saved changes. <button class="btn small" id="rl">Load latest</button><span class="small">Saving still works: your change is applied on top of theirs.</span></div>`;
      $("#rl").onclick = () => guard(async () => { busy(true, "Loading…"); await load(); $("#banner").innerHTML = ""; await render(); });
    }
  } catch { /* offline: ignore */ } finally { checking = false; }
}

window.addEventListener("hashchange", render);
window.addEventListener("pro:render", () => { $("#banner").innerHTML = $("#banner").innerHTML.includes("colleague") ? "" : $("#banner").innerHTML; render(); });
window.addEventListener("focus", checkRemote);
setInterval(checkRemote, 60000);
start();
