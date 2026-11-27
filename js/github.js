// Minimal GitHub REST client. All data lives in a (private) repo; every save is one git commit.
import cfg from "./config.js";

const LS = "probuilder.";
const ls = {
  get: (k) => { try { return localStorage.getItem(LS + k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(LS + k) : localStorage.setItem(LS + k, v); } catch { /* ignore */ } },
};

export const conn = {
  token: ls.get("token") || "",
  owner: ls.get("owner") || cfg.owner,
  repo: ls.get("repo") || cfg.repo,
  branch: ls.get("branch") || cfg.branch,
  apiBase: ls.get("apiBase") || cfg.apiBase,
  user: null,
};

export function saveConn(values) {
  if ("token" in values) values.token = (values.token || "").replace(/[\s\u200b-\u200d\u2060\ufeff"'`\u201c\u201d\u2018\u2019]/g, "");
  Object.assign(conn, values);
  for (const k of ["token", "owner", "repo", "branch", "apiBase"]) if (k in values) ls.set(k, values[k]);
}

export function signOut() {
  ls.set("token", null);
  conn.token = "";
  conn.user = null;
}

export class GHError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(method, path, body, { accept } = {}) {
  let url = path.startsWith("http") ? path : conn.apiBase + path;
  // Unique query string instead of cache headers: keeps every request a "simple" CORS request apart from Authorization.
  if (method === "GET") url += (url.includes("?") ? "&" : "?") + "_=" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const headers = { Accept: accept || "application/vnd.github+json" };
  if (conn.token) headers.Authorization = `Bearer ${conn.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
    if (conn.token && !/^[\x21-\x7e]+$/.test(conn.token)) {
      throw new GHError(0, "The token contains characters a GitHub token can\u2019t have (spaces, quotes or hidden characters). Copy it again from GitHub and paste it.");
    }
    let host = "api.github.com";
    try { host = new URL(url).host; } catch { /* keep default */ }
    throw new GHError(0, `Could not reach GitHub (${host}) from this browser. Company networks and VPNs sometimes block it: open https://${host} in a new tab \u2013 if that page doesn\u2019t load either, try another network (e.g. a phone hotspot) or ask IT to allow ${host}.`);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new GHError(res.status, (data && data.message) || res.statusText, data);
  return data;
}

const R = () => `/repos/${conn.owner}/${conn.repo}`;
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

export const whoAmI = async () => (conn.user = await api("GET", "/user"));
export const repoInfo = () => api("GET", R());
export async function headSha() {
  const r = await api("GET", `${R()}/git/ref/heads/${encodeURIComponent(conn.branch)}`);
  return r.object.sha;
}

// ---------------------------------------------------------------- encoding helpers
const enc = new TextEncoder();
const dec = new TextDecoder();
export function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64ToBytes(b64) {
  const bin = atob((b64 || "").replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- reading
export async function readFile(path, ref) {
  let d;
  try {
    d = await api("GET", `${R()}/contents/${encPath(path)}?ref=${encodeURIComponent(ref || conn.branch)}`);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
  let b64 = d.content;
  if ((!b64 || d.encoding === "none") && d.sha) b64 = (await api("GET", `${R()}/git/blobs/${d.sha}`)).content;
  return { bytes: b64ToBytes(b64), sha: d.sha };
}
export async function readText(path, ref) {
  const f = await readFile(path, ref);
  return f ? dec.decode(f.bytes) : null;
}
export async function readJSON(path, ref) {
  const t = await readText(path, ref);
  return t == null ? null : JSON.parse(t);
}

export const listCommits = (params = {}) => {
  const q = new URLSearchParams({ per_page: "100", sha: conn.branch, ...params });
  return api("GET", `${R()}/commits?${q}`);
};

// ---------------------------------------------------------------- writing

/** Make sure the repo has at least one commit (the Git Data API cannot work on an empty repo). */
export async function ensureNotEmpty() {
  try {
    await headSha();
  } catch (e) {
    if (e.status === 404 || e.status === 409) {
      await api("PUT", `${R()}/contents/README.md`, {
        message: "Initialise PRO Builder data repo",
        content: bytesToB64(enc.encode("# PRO Builder data\n\nData for the PRO Builder app. Edit through the app.\n")),
        branch: conn.branch,
      });
    } else throw e;
  }
}

/**
 * Run fn(tx) against the current head, then commit everything it wrote as ONE commit.
 * If someone else committed in the meantime the ref update is rejected and fn is re-run on fresh data.
 * tx: { head, readJSON(path), readText(path), writeJSON(path, obj), writeText(path, s), writeBytes(path, u8) }
 */
export async function transact(message, fn, { retries = 4, cache } = {}) {
  for (let attempt = 0; ; attempt++) {
    const head = await headSha();
    const writes = new Map();
    const tx = {
      head,
      async readJSON(path) {
        if (writes.has(path)) return JSON.parse(writes.get(path).text);
        if (cache && cache.head === head && cache.files && path in cache.files) return structuredClone(cache.files[path]);
        return readJSON(path, head);
      },
      readText: (path) => readText(path, head),
      writeJSON: (path, obj) => writes.set(path, { text: JSON.stringify(obj, null, 1) + "\n" }),
      writeText: (path, s) => writes.set(path, { text: s }),
      writeBytes: (path, bytes) => writes.set(path, { bytes }),
    };
    const result = await fn(tx);
    if (!writes.size) return { result, commit: head, changed: false };
    const commit = await api("GET", `${R()}/git/commits/${head}`);
    const tree = [];
    for (const [path, w] of writes) {
      const blob = w.bytes
        ? await api("POST", `${R()}/git/blobs`, { content: bytesToB64(w.bytes), encoding: "base64" })
        : await api("POST", `${R()}/git/blobs`, { content: w.text, encoding: "utf-8" });
      tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
    }
    const newTree = await api("POST", `${R()}/git/trees`, { base_tree: commit.tree.sha, tree });
    const newCommit = await api("POST", `${R()}/git/commits`, { message, tree: newTree.sha, parents: [head] });
    try {
      await api("PATCH", `${R()}/git/refs/heads/${encodeURIComponent(conn.branch)}`, { sha: newCommit.sha, force: false });
    } catch (e) {
      if ((e.status === 422 || e.status === 409) && attempt < retries) {
        await sleep(250 * (attempt + 1) + Math.random() * 300);
        continue;
      }
      if (e.status === 422 || e.status === 409) throw new GHError(409, "Others are saving at the same moment. Please try again.");
      throw e;
    }
    return { result, commit: newCommit.sha, changed: true, writes };
  }
}
