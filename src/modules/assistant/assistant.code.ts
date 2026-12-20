/**
 * Read-only access to Dara's source code on GitHub, for the admin assistant.
 *
 * GETs only. `dara-api` is public and works without a token (60 calls/hour per server IP);
 * `dara-web` and `dara-mobile` are private and need ASSISTANT_GITHUB_TOKEN — a fine-grained
 * token with "Contents: read-only" on those repos and nothing else. Code search also needs it.
 */
export const CODE_OWNER = process.env.ASSISTANT_GITHUB_OWNER || "abdulsalamdaam";
export const CODE_REPOS = ["dara-api", "dara-web", "dara-mobile"] as const;
export type CodeRepo = typeof CODE_REPOS[number];
const REF = process.env.ASSISTANT_GITHUB_REF || "master";
const MAX_FILE_CHARS = 60_000;

/** Files that are never read, even if someone committed one. */
const SECRET_PATH = /(^|\/)(\.env[^/]*|.*\.(pem|key|p12|pfx|keystore|jks)|id_rsa[^/]*|secrets?[^/]*\.(json|ya?ml)|google-services\.json|GoogleService-Info\.plist)$/i;

export const githubConfigured = () => !!process.env.ASSISTANT_GITHUB_TOKEN;

function headers(accept = "application/vnd.github+json"): Record<string, string> {
  const h: Record<string, string> = { Accept: accept, "User-Agent": "dara-admin-assistant", "X-GitHub-Api-Version": "2022-11-28" };
  if (process.env.ASSISTANT_GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.ASSISTANT_GITHUB_TOKEN}`;
  return h;
}

function checkRepo(repo: string): CodeRepo {
  if (!(CODE_REPOS as readonly string[]).includes(repo)) throw new Error(`unknown repo — use one of ${CODE_REPOS.join(", ")}`);
  if (repo !== "dara-api" && !githubConfigured()) {
    throw new Error(`${repo} is private and no GitHub read token is set (ASSISTANT_GITHUB_TOKEN). Only dara-api can be read now.`);
  }
  return repo as CodeRepo;
}

const cleanPath = (p: string) => String(p ?? "").replace(/^\/+/, "").replace(/\.\.+/g, "").trim();

async function gh(url: string, accept?: string): Promise<Response> {
  const res = await fetch(url, { method: "GET", headers: headers(accept), signal: AbortSignal.timeout(15_000) });
  if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached — try again later (or set ASSISTANT_GITHUB_TOKEN)");
  if (res.status === 404) throw new Error("not found (check the repo and path)");
  if (!res.ok) throw new Error(`GitHub error ${res.status}`);
  return res;
}

export async function listCode(repo: string, path: string) {
  const r = checkRepo(repo);
  const p = cleanPath(path);
  const res = await gh(`https://api.github.com/repos/${CODE_OWNER}/${r}/contents/${encodeURI(p)}?ref=${REF}`);
  const body: any = await res.json();
  if (!Array.isArray(body)) return { path: p, note: "this is a file — use read_code_file" };
  return { repo: r, ref: REF, path: p || "/", entries: body.map((e: any) => ({ name: e.name, type: e.type, size: e.size })) };
}

export async function readCode(repo: string, path: string, startLine?: number | null, endLine?: number | null) {
  const r = checkRepo(repo);
  const p = cleanPath(path);
  if (SECRET_PATH.test(p)) throw new Error("this file may hold secrets and is never read");
  const res = await gh(`https://api.github.com/repos/${CODE_OWNER}/${r}/contents/${encodeURI(p)}?ref=${REF}`, "application/vnd.github.raw");
  const text = await res.text();
  const lines = text.split("\n");
  const from = Math.max(1, Number(startLine) || 1);
  const to = Math.min(lines.length, Number(endLine) || lines.length);
  let out = lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join("\n");
  const cut = out.length > MAX_FILE_CHARS;
  if (cut) out = out.slice(0, MAX_FILE_CHARS);
  return { repo: r, ref: REF, path: p, totalLines: lines.length, from, to, truncated: cut, content: out };
}

/** Filename search over the whole tree (works without a token on the public repo). */
export async function findFiles(repo: string, pattern: string) {
  const r = checkRepo(repo);
  const res = await gh(`https://api.github.com/repos/${CODE_OWNER}/${r}/git/trees/${REF}?recursive=1`);
  const body: any = await res.json();
  const needle = String(pattern ?? "").toLowerCase();
  const hits = (body.tree ?? [])
    .filter((e: any) => e.type === "blob" && String(e.path).toLowerCase().includes(needle) && !String(e.path).includes("node_modules/"))
    .slice(0, 100)
    .map((e: any) => e.path);
  return { repo: r, ref: REF, pattern, matches: hits };
}

/** Full-text code search (GitHub search indexes the default branch; needs the token). */
export async function searchCode(repo: string, query: string) {
  const r = checkRepo(repo);
  if (!githubConfigured()) throw new Error("code search needs ASSISTANT_GITHUB_TOKEN — use find_code_files and read_code_file instead");
  const q = encodeURIComponent(`${String(query ?? "").slice(0, 200)} repo:${CODE_OWNER}/${r}`);
  const res = await gh(`https://api.github.com/search/code?q=${q}&per_page=30`, "application/vnd.github.text-match+json");
  const body: any = await res.json();
  return {
    repo: r, query, total: body.total_count,
    note: "GitHub search only indexes the production branch (main). Features still on staging (master) — e.g. new modules — will not show here; confirm with find_code_files, which reads master. Zero results is not proof a feature doesn't exist.",
    results: (body.items ?? []).map((i: any) => ({
      path: i.path,
      snippets: (i.text_matches ?? []).map((m: any) => String(m.fragment).slice(0, 400)),
    })),
  };
}
