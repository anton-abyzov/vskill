// 0932: an in-memory GitHub + verified-skill.com for install tests. Routes a
// global fetch stub and records every request so tests can count GitHub REST
// calls and assert which commit each file was read from.
import { createHash } from "node:crypto";
import { computeGitTreeSha, gitBlobSha, GIT_TREE_PREFIX } from "../../../lib/git-object-hash.js";

export interface FakeRepo {
  owner: string;
  repo: string;
  defaultBranch: string;
  headSha: string;
  /** commit sha -> { repo-relative path -> content } (bytes for binary files) */
  commits: Record<string, Record<string, string | Uint8Array>>;
  /** Repo-relative paths listed with mode 100755. */
  executables?: string[];
  private?: boolean;
  marketplace?: string;
}

export interface FakeRegistryVersion {
  version: string;
  gitSha?: string;
  contentHash?: string;
  /** `git-tree:<sha>` of the skill folder at gitSha (see folderTreeHash), or null. */
  bundleHash?: string | null;
  certTier?: string;
}

export interface FakeNetworkOptions {
  repos: FakeRepo[];
  /** "owner/repo/skill" -> published versions, newest first */
  registry?: Record<string, FakeRegistryVersion[]>;
  /** "owner/repo/skill" -> skill record (`/api/v1/skills/owner/repo/skill`); 404 for one that is not listed once this is set. */
  skills?: Record<string, { repoUrl: string; skillPath: string }>;
  /** "owner/repo/skill" -> security report body */
  security?: Record<string, unknown>;
  /**
   * Answer for a skill not in `security`: a clean PASS report (default), or
   * 404 like a skill the platform does not know.
   */
  securityDefault?: "pass" | "unknown";
  /** Rate-limit every api.github.com request. */
  rateLimited?: boolean;
  /**
   * Rate-limit only the repository and commit lookups, so visibility and the
   * HEAD commit stay unconfirmed while folder listings still answer.
   */
  metadataRateLimited?: boolean;
  /**
   * "owner/repo/skill" -> blocklist entry, served by the check
   * (`/api/v1/blocklist/check`) and in the whole list (`/api/v1/blocklist`).
   * "owner/repo/*" blocks the repository.
   */
  blocked?: Record<string, { reason: string; threatType?: string; severity?: string }>;
  /** Both blocklist routes fail with a network error; the rest of the registry answers. */
  blocklistDown?: boolean;
  /** Registry unreachable (network error for verified-skill.com). */
  registryDown?: boolean;
  /** query -> search results (`/api/v1/skills/search?q=`) */
  search?: Record<string, Array<Record<string, unknown>>>;
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The registry's bundle hash of `dir` in a fake commit: `git-tree:<tree sha>`. */
export function folderTreeHash(files: Record<string, string | Uint8Array>, dir: string, executables: string[] = []): string {
  return GIT_TREE_PREFIX + folderTreeSha(files, dir, executables);
}

function folderTreeSha(files: Record<string, string | Uint8Array>, dir: string, executables: string[] = []): string {
  const prefix = dir ? `${dir}/` : "";
  const sub: Record<string, string | Uint8Array> = {};
  for (const [p, c] of Object.entries(files)) if (p.startsWith(prefix)) sub[p.slice(prefix.length)] = c;
  const exec = executables.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  return computeGitTreeSha(sub, exec);
}

const rateLimit = () =>
  new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
    status: 403,
    headers: { "content-type": "application/json", "x-ratelimit-remaining": "0" },
  });

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** The blocklist entry of one `blocked` key. */
function blocklistEntry(key: string, hit: { reason: string; threatType?: string; severity?: string }) {
  const [owner, repo, skill] = key.split("/");
  return {
    skillName: skill === "*" ? `repo:${owner}/${repo}` : skill,
    sourceUrl: `https://github.com/${owner}/${repo}`,
    ...(skill === "*" ? { sourceRegistry: "repo-block" } : {}),
    threatType: hit.threatType ?? "malware",
    severity: hit.severity ?? "critical",
    reason: hit.reason,
    evidenceUrls: [],
    discoveredAt: "2026-12-21T00:00:00Z",
  };
}

export function createFakeNetwork(opts: FakeNetworkOptions) {
  const calls: string[] = [];
  const find = (owner: string, repo: string) =>
    opts.repos.find((r) => r.owner.toLowerCase() === owner.toLowerCase() && r.repo.toLowerCase() === repo.toLowerCase());
  const resolveRef = (r: FakeRepo, ref: string): string | null => {
    if (ref === "HEAD" || ref === r.defaultBranch) return r.headSha;
    if (r.commits[ref]) return ref;
    return null;
  };

  const fetchImpl = async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    const u = new URL(url);

    if (u.hostname === "api.github.com") {
      if (opts.rateLimited) return rateLimit();
      const m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
      if (!m) return json({ message: "Not Found" }, 404);
      const rest = m[3] ?? "";
      if (opts.metadataRateLimited && (rest === "" || rest.startsWith("/commits/"))) return rateLimit();
      const r = find(m[1], m[2]);
      if (!r) return json({ message: "Not Found" }, 404);
      if (rest === "") {
        return json({ default_branch: r.defaultBranch, private: !!r.private, visibility: r.private ? "private" : "public" });
      }
      const commit = rest.match(/^\/commits\/(.+)$/);
      if (commit) {
        const sha = resolveRef(r, decodeURIComponent(commit[1]));
        return sha ? json({ sha }) : json({ message: "No commit found" }, 422);
      }
      const tree = rest.match(/^\/git\/trees\/(.+)$/);
      if (tree) {
        const treeish = decodeURIComponent(tree[1]);
        const [ref, dir = ""] = treeish.split(":");
        const sha = resolveRef(r, ref);
        if (!sha) return json({ message: "Not Found" }, 404);
        const files = r.commits[sha];
        const prefix = dir ? `${dir}/` : "";
        const exec = new Set(r.executables ?? []);
        const entries = Object.entries(files)
          .filter(([p]) => p.startsWith(prefix))
          .map(([p, c]) => ({
            path: p.slice(prefix.length),
            mode: exec.has(p) ? "100755" : "100644",
            type: "blob",
            size: Buffer.byteLength(c),
            sha: gitBlobSha(c),
          }));
        if (dir && entries.length === 0) return json({ message: "Not Found" }, 404);
        return json({ sha: folderTreeSha(files, dir, r.executables), tree: entries, truncated: false });
      }
      const contents = rest.match(/^\/contents\/(.+)$/);
      if (contents) {
        const path = decodeURIComponent(contents[1]);
        if (path === ".claude-plugin/marketplace.json" && r.marketplace) {
          return json({ content: Buffer.from(r.marketplace).toString("base64"), encoding: "base64" });
        }
        const sha = resolveRef(r, u.searchParams.get("ref") ?? "HEAD");
        const body = sha ? r.commits[sha][path] : undefined;
        if (body === undefined && sha) {
          // A folder: list its direct children, as the contents API does.
          const children = new Map<string, "dir" | "file">();
          for (const p of Object.keys(r.commits[sha])) {
            if (!p.startsWith(`${path}/`)) continue;
            const [head, ...more] = p.slice(path.length + 1).split("/");
            children.set(head, more.length > 0 ? "dir" : "file");
          }
          if (children.size > 0) {
            return json([...children].map(([name, type]) => ({
              name, type, path: `${path}/${name}`,
              ...(type === "file" ? { sha: gitBlobSha(r.commits[sha][`${path}/${name}`]) } : {}),
            })));
          }
        }
        if (body === undefined) return json({ message: "Not Found" }, 404);
        return new Response(body as BodyInit, { status: 200 });
      }
      return json({ message: "Not Found" }, 404);
    }

    if (u.hostname === "raw.githubusercontent.com") {
      const [, owner, repo, ref, ...pathParts] = u.pathname.split("/");
      const r = find(owner, repo);
      if (!r || r.private) return new Response("404: Not Found", { status: 404 });
      const sha = resolveRef(r, decodeURIComponent(ref));
      const path = pathParts.map(decodeURIComponent).join("/");
      if (path === ".claude-plugin/marketplace.json" && r.marketplace) return new Response(r.marketplace);
      const body = sha ? r.commits[sha][path] : undefined;
      return body === undefined ? new Response("404: Not Found", { status: 404 }) : new Response(body as BodyInit);
    }

    if (u.hostname === "verified-skill.com" || u.hostname === "localhost") {
      if (opts.registryDown) throw new TypeError("fetch failed");
      const versions = u.pathname.match(/^\/api\/v1\/skills\/([^/]+)\/([^/]+)\/([^/]+)\/versions$/);
      if (versions) {
        const key = [versions[1], versions[2], versions[3]].map(decodeURIComponent).join("/");
        const list = opts.registry?.[key];
        if (!list) return json({ error: "Skill not found" }, 404);
        return json({
          versions: list.map((v, i) => ({ certTier: "VERIFIED", createdAt: `2026-10-${10 + i}T00:00:00Z`, ...v })),
          count: list.length,
        });
      }
      if (opts.blocklistDown && u.pathname.startsWith("/api/v1/blocklist")) throw new TypeError("fetch failed");
      if (u.pathname === "/api/v1/blocklist") {
        const entries = Object.entries(opts.blocked ?? {}).map(([key, hit]) => blocklistEntry(key, hit));
        return json({ entries, count: entries.length, lastUpdated: "2026-12-21T00:00:00Z" });
      }
      if (u.pathname === "/api/v1/blocklist/check") {
        const name = u.searchParams.get("name") ?? "";
        const repoUrl = u.searchParams.get("repoUrl") ?? "";
        const repoKey = repoUrl.replace(/^https:\/\/github\.com\//, "");
        const key = [`${repoKey}/${name}`, `${repoKey}/*`].find((k) => opts.blocked?.[k]);
        if (!key) return json({ blocked: false, rejected: false });
        return json({ blocked: true, rejected: false, entry: blocklistEntry(key, opts.blocked![key]) });
      }
      if (u.pathname === "/api/v1/skills/search") {
        const results = opts.search?.[u.searchParams.get("q") ?? ""] ?? [];
        return json({ results, pagination: { hasMore: false } });
      }
      const security = u.pathname.match(/^\/api\/v1\/skills\/([^/]+)\/([^/]+)\/([^/]+)\/security$/);
      if (security) {
        const key = [security[1], security[2], security[3]].map(decodeURIComponent).join("/");
        const body = opts.security?.[key];
        if (body) return json(body);
        if (opts.securityDefault === "unknown") return json({ error: "Skill not found" }, 404);
        return json({
          overallVerdict: "PASS",
          reportUrl: `/skills/${key}/security`,
          providers: [{ provider: "semgrep", status: "PASS", verdict: "PASS", criticalCount: 0 }],
        });
      }
      const record = u.pathname.match(/^\/api\/v1\/skills\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (record && opts.skills) {
        const key = [record[1], record[2], record[3]].map(decodeURIComponent).join("/");
        return opts.skills[key] ? json({ skill: { name: key, ...opts.skills[key] } }) : json({ error: "Skill not found" }, 404);
      }
      return json({ ok: true });
    }

    throw new Error(`fake-network: unexpected request ${url}`);
  };

  return {
    fetch: fetchImpl,
    calls,
    githubRestCalls: () => calls.filter((c) => c.startsWith("https://api.github.com/")),
    rawCalls: () => calls.filter((c) => c.startsWith("https://raw.githubusercontent.com/")),
  };
}
