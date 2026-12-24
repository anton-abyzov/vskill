// 0784 hotfix — local install of arbitrary skills via the eval-server.
//
// Mirrors the install-engine-routes pattern (localhost-only, SSE progress
// stream, hard-coded command name, no shell) but accepts an arbitrary skill
// identifier validated by the same SAFE_NAME regex used in SkillDetailPanel.
//
// Security model:
//   1. Localhost-only — req.socket.remoteAddress must be 127.0.0.1 / ::1.
//   2. SAFE_NAME regex — skill identifier MUST match /^[a-zA-Z0-9._@/\-]+$/
//      (same as SkillDetailPanel sanitizer). The validated string is passed
//      as a single argv entry to spawn("vskill", [...]) — never a shell.
//   3. Scope allowlist — "project" | "user" | "global" only.
//   4. Hard-coded command name "vskill" — no path injection.
//
// 0845 T-017: extended to accept agentIds[] for in-process multi-install
// dispatch. Backward-compatible: legacy `agent: string` or no agent field
// still goes through the CLI-spawn single-agent path (AC-US2-09).
//
// 0845 closure fix: server-side fallback resolves `parsedSkill` from the
// local skill registry (project / personal / plugin cache) when callers
// omit it on the multi-agent path. Keeps the API surface minimal — the
// frontend just sends `{ skill, agentIds, scope }`.
//
// Endpoints:
//   POST /api/studio/install-skill        { skill, scope, agentIds?, parsedSkill? } → 202 + { jobId }
//   GET  /api/studio/install-skill/:id/stream             SSE progress | done

import * as http from "node:http";
import * as os from "node:os";
import { promises as fsPromises } from "node:fs";
import { basename, join as pathJoin } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import type { Router } from "./router.js";
import { sendJson, readBody } from "./router.js";
import {
  isLocalhost,
  mountSpawnStreamRoute,
  startSpawnJob,
  type SpawnJob,
  type JobEvent,
} from "./install-jobs.js";
import { initSSE, sendSSE, sendSSEDone } from "./sse-helpers.js";
import {
  installSkillToMultipleAgents,
  type AgentInstallResult,
  type MultiInstallResult,
} from "../installer/multi-install.js";
import { getAgent } from "../agents/agents-registry.js";
import type { ParsedSkill } from "../installer/transformers/index.js";
import { locateSkill } from "../clone/skill-locator.js";
import { extractDescription } from "../installer/frontmatter.js";
import {
  collectSkillBundle,
  sanitizeSkillBundleFiles,
} from "../installer/bundle-files.js";
import { ensureLockfile, writeLockfile } from "../lockfile/lockfile.js";
import { withAgents } from "../lockfile/entry-agents.js";
import { releaseOwners } from "../lockfile/folder-owners.js";
import { computeBundleSha } from "../lockfile/bundle-hash.js";
import { gateBundle, reportBundleGate } from "../commands/bundle-gate.js";
import { installRemoteSkill, isRemoteSkillIdentifier, studioFolderOwners } from "./studio-remote-install.js";
import { resolveLockVersion, withVersionDeclared } from "../utils/version.js";
import { NotTextError, strictText } from "../shared/strict-text.js";
import type { SkillLockEntry } from "../lockfile/types.js";

type InstallScope = "project" | "user" | "global";
type MultiInstallScope = "project" | "user";

const SAFE_NAME = /^[a-zA-Z0-9._@/\-]+$/;
// Agent IDs are slug-shaped: lowercase alphanumeric + hyphens. Stricter
// than SAFE_NAME to reject `.`, `/`, `@`, and uppercase at the boundary
// (FR-007 — every entry in agentIds[] must pass this regex).
const SAFE_AGENT_ID = /^[a-z0-9][a-z0-9-]*$/;
const VALID_SCOPES: ReadonlySet<string> = new Set(["project", "user", "global"]);
const INSTALL_TIMEOUT_MS = 180_000; // 3 min — installs can be slow on cold caches.

interface SkillJobMeta {
  skill: string;
  scope: InstallScope;
}

const JOBS = new Map<string, SpawnJob<SkillJobMeta>>();

// 0845 T-017 — in-process multi-agent job pool. Distinct from the spawn-job
// JOBS map because these jobs don't have a ChildProcess; their lifecycle is
// the awaited installSkillToMultipleAgents promise.
interface MultiInstallJob {
  id: string;
  done: boolean;
  subscribers: Set<(event: MultiInstallJobEvent, data: unknown) => void>;
  pastEvents: Array<{ event: MultiInstallJobEvent; data: unknown }>;
}

const MULTI_JOBS = new Map<string, MultiInstallJob>();
type MultiInstallJobEvent = JobEvent | "result";

function buildArgs(skill: string, scope: InstallScope): string[] {
  // No shell — every entry is a discrete argv element. Scope is from a
  // closed set; skill is regex-validated. Both flags map to vskill CLI.
  if (scope === "global" || scope === "user") return ["install", skill, "--global"];
  return ["install", skill, "--scope", scope];
}

function normalizeInstallScope(scope: InstallScope): MultiInstallScope {
  return scope === "project" ? "project" : "user";
}

function userLockDir(): string {
  return pathJoin(os.homedir(), ".agents");
}

function emitMultiJob(job: MultiInstallJob, event: MultiInstallJobEvent, data: unknown): void {
  job.pastEvents.push({ event, data });
  for (const sub of job.subscribers) {
    try { sub(event, data); } catch { /* subscriber dead — ignore */ }
  }
}

function isValidParsedSkill(s: unknown): s is ParsedSkill {
  if (!s || typeof s !== "object") return false;
  const v = s as Record<string, unknown>;
  const requiredFieldsOk =
    typeof v.name === "string" &&
    typeof v.description === "string" &&
    typeof v.body === "string";
  if (!requiredFieldsOk) return false;
  try {
    sanitizeSkillBundleFiles(v.files);
  } catch {
    return false;
  }
  return true;
}

const SERVER_FALLBACK_FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;
const SERVER_FALLBACK_VERSION_RE = /^version:\s*(.+?)\s*$/m;

interface ResolveSkillOptions {
  cwd?: string;
  home?: string;
}

function unquoteYaml(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseRawSkillMd(
  raw: string,
  fallbackName: string,
  fallbackDescription?: string,
): ParsedSkill {
  const normalized = raw.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const fmMatch = normalized.match(SERVER_FALLBACK_FRONTMATTER_RE);
  let originalFrontmatter = "";
  let body = normalized;
  let version: string | undefined;
  let descriptionFromFm: string | undefined;
  if (fmMatch) {
    originalFrontmatter = fmMatch[1];
    body = fmMatch[2];
    const versionMatch = originalFrontmatter.match(SERVER_FALLBACK_VERSION_RE);
    if (versionMatch) version = unquoteYaml(versionMatch[1]);
    const descMatch = originalFrontmatter.match(/^description:\s*(.+?)\s*$/m);
    if (descMatch) descriptionFromFm = unquoteYaml(descMatch[1]);
  }
  // 1996: the install name is the skill's folder (or registry slug). A
  // frontmatter `name:` that differs never picks another folder.
  const name = fallbackName;
  return {
    name,
    description: descriptionFromFm || fallbackDescription || extractDescription(body, name),
    body,
    originalFrontmatter,
    version,
  };
}

/**
 * Server-side fallback: when the frontend posts a multi-agent install of a
 * local skill without `parsedSkill`, locate the skill on disk (project / personal /
 * plugin cache via {@link locateSkill}), read its SKILL.md, and build a
 * minimal {@link ParsedSkill}. Keeps the POST payload trivial — the
 * frontend doesn't need to fetch, parse, and re-marshal SKILL.md itself.
 *
 * 1996: never for `owner/repo/skill`: that names a remote skill, which
 * studio-remote-install.ts reads, scans and installs like the CLI.
 *
 * Returns `null` when no on-disk skill matches the identifier (the route
 * surfaces this as a 404 so the caller can retry with an explicit
 * `parsedSkill`).
 */
export async function resolveParsedSkillFromIdentifier(
  identifier: string,
  opts?: ResolveSkillOptions,
): Promise<ParsedSkill | null> {
  const cwd = opts?.cwd ?? process.cwd();
  const home = opts?.home ?? os.homedir();
  const matches = await locateSkill(identifier, { cwd, home });
  if (matches.length > 0) {
    const source = matches[0];
    const skillMdPath = pathJoin(source.skillDir, "SKILL.md");
    try {
      const raw = strictText(await fsPromises.readFile(skillMdPath), "SKILL.md");
      const parsed = parseRawSkillMd(raw, basename(source.skillDir));
      // 0894: binaries as bytes and exec bits travel too (in-process only).
      const bundle = await collectSkillBundle(source.skillDir);
      const result: ParsedSkill = { ...parsed, files: bundle.files, executables: bundle.executables };
      if (Object.keys(bundle.binaryFiles).length > 0) result.binaryFiles = bundle.binaryFiles;
      return result;
    } catch (err) {
      if (err instanceof NotTextError) throw err;
      return null;
    }
  }
  return null;
}

function validateAgentIds(ids: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(ids)) return { ok: false, error: "agentIds must be an array" };
  if (ids.length === 0) return { ok: false, error: "agentIds[] cannot be empty" };
  const validated: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") return { ok: false, error: "agentIds[] entries must be strings" };
    const id = raw.trim();
    if (!SAFE_AGENT_ID.test(id)) return { ok: false, error: `invalid agentId: ${raw}` };
    if (!getAgent(id)) return { ok: false, error: `unknown agentId: ${id}` };
    validated.push(id);
  }
  return { ok: true, ids: validated };
}

function reconstructedSkillMd(skill: ParsedSkill): string {
  const frontmatter = skill.originalFrontmatter.trim()
    ? skill.originalFrontmatter.trim()
    : [
        `name: ${skill.name}`,
        `description: ${JSON.stringify(skill.description)}`,
        skill.version ? `version: ${skill.version}` : null,
      ].filter(Boolean).join("\n");
  return `---\n${frontmatter}\n---\n\n${skill.body.replace(/^\n+/, "")}`;
}

function computeSha(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** The texts of `skill`'s SKILL.md a lock may have hashed: rebuilt, or as it was read. */
function skillMdTexts(skill: ParsedSkill): string[] {
  return [reconstructedSkillMd(skill), `---\n${skill.originalFrontmatter}\n---\n${skill.body}`];
}

/**
 * The lock entry for a skill copied from this machine (or posted by the UI).
 * No platform verdict covers such a copy, so it is never recorded as
 * VERIFIED, and its source is `local:`, not a registry skill that happens to
 * have the same name. When the lock already holds this very SKILL.md, the
 * entry keeps its source and version, and its tier only when the whole
 * bundle is the recorded one.
 */
function localLockEntry(skill: ParsedSkill, scope: "project" | "user", previous: SkillLockEntry | undefined): SkillLockEntry {
  if (previous?.sha && skillMdTexts(skill).some((md) => computeSha(md) === previous.sha)) {
    const files = { ...skill.files, ...skill.binaryFiles };
    if (skillMdTexts(skill).some((md) => computeBundleSha({ "SKILL.md": md, ...files }) === previous.bundleSha)) return previous;
    const { bundleSha: _notThisBundle, ...rest } = previous;
    return { ...rest, tier: "UNSCANNED" };
  }
  const content = reconstructedSkillMd(skill);
  // 1792: mark a placeholder version, as the CLI install paths do.
  const { version, declared } = resolveLockVersion(content, skill.version);
  return withVersionDeclared<SkillLockEntry>(
    {
      version,
      sha: computeSha(content),
      tier: "UNSCANNED",
      installedAt: new Date().toISOString(),
      scope,
      files: ["SKILL.md", ...Object.keys(skill.files ?? {}), ...Object.keys(skill.binaryFiles ?? {})].sort(),
      source: `local:${skill.name}`,
    },
    declared,
  );
}

function writeMultiInstallLockfile(opts: {
  skill: ParsedSkill;
  scope: "project" | "user";
  projectRoot: string;
  results: AgentInstallResult[];
}): void {
  const installedAgentIds = opts.results
    .filter((result) => result.status === "installed")
    .map((result) => result.agentId);
  if (installedAgentIds.length === 0) return;

  const lockDir = opts.scope === "user" ? userLockDir() : opts.projectRoot;
  const lock = ensureLockfile(lockDir);
  const previous = lock.skills[opts.skill.name];
  // 1996: a plugin whose skill folder this copy replaced is not VERIFIED for it.
  releaseOwners(lock.skills, studioFolderOwners(lock.skills, { name: opts.skill.name }, { agentIds: installedAgentIds, scope: opts.scope, projectRoot: opts.projectRoot }));
  // 1792: record the agents written, merged with an earlier list.
  lock.skills[opts.skill.name] = withAgents(localLockEntry(opts.skill, opts.scope, previous), installedAgentIds, previous);
  lock.agents = [...new Set([...(lock.agents || []), ...installedAgentIds])];
  writeLockfile(lock, lockDir);
}

interface InstallJobRequest {
  identifier: string;
  agentIds: string[];
  scope: "project" | "user";
  projectRoot: string;
}

/** Install a skill of this machine, or one the UI posted, on every selected agent. */
async function runMultiInstallJob(opts: InstallJobRequest & { skill: ParsedSkill }): Promise<MultiInstallJob> {
  return startInstallJob(opts, async () => {
    // 1996: the CLI's scan gate; a hard-fail finding installs nothing.
    const refusal = reportBundleGate(
      gateBundle(
        { "SKILL.md": reconstructedSkillMd(opts.skill), ...opts.skill.files, ...opts.skill.binaryFiles },
        { executables: opts.skill.executables },
      ),
      opts.skill.name,
    );
    if (refusal) throw new Error(refusal);
    const result = await installSkillToMultipleAgents({
      skill: opts.skill,
      agentIds: opts.agentIds,
      scope: opts.scope,
      projectRoot: opts.projectRoot,
    });
    writeMultiInstallLockfile({ skill: opts.skill, scope: opts.scope, projectRoot: opts.projectRoot, results: result.agents });
    return result;
  });
}

/** Install `owner/repo/skill[@version]` from its repository, through the CLI's gate and writers. */
async function runRemoteInstallJob(opts: InstallJobRequest): Promise<MultiInstallJob> {
  return startInstallJob(opts, () => installRemoteSkill({ ...opts, lockDir: opts.scope === "user" ? userLockDir() : opts.projectRoot }));
}

async function startInstallJob(opts: InstallJobRequest, install: () => Promise<MultiInstallResult>): Promise<MultiInstallJob> {
  const job: MultiInstallJob = {
    id: randomUUID(),
    done: false,
    subscribers: new Set(),
    pastEvents: [],
  };
  MULTI_JOBS.set(job.id, job);

  // 0850 — terminal trace so users have visible evidence the install ran.
  console.log("[install] start", JSON.stringify({
    skill: opts.identifier,
    scope: opts.scope,
    agentIds: opts.agentIds,
    projectRoot: opts.projectRoot,
  }));

  // Run install async — caller returns the jobId synchronously, then
  // streams progress + final done event as agents complete.
  (async () => {
    try {
      const result = await install();
      // 0850 AC-US2-04: one log line per install attempt.
      console.log("[install]", {
        skill: opts.identifier,
        scope: opts.scope,
        agentIds: opts.agentIds,
        results: result.agents.map((r) => ({ agentId: r.agentId, status: r.status, path: r.detail })),
      });
      for (const agentResult of result.agents) {
        emitMultiJob(job, "result", agentResult);
      }
      emitMultiJob(job, "done", {
        success: result.errorCount === 0,
        results: result.agents,
        installedCount: result.installedCount,
        exportedCount: result.exportedCount,
        errorCount: result.errorCount,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitMultiJob(job, "done", { success: false, error: message });
    } finally {
      job.done = true;
    }
  })();

  return job;
}

export function registerInstallSkillRoutes(router: Router, rootArg: string | (() => string) = () => process.cwd()): void {
  const getRoot = typeof rootArg === "function" ? rootArg : () => rootArg;
  // POST /api/studio/install-skill
  // Body shape (legacy single-agent CLI spawn):    { skill: string, scope: "project"|"user"|"global" }
  // Body shape (new multi-agent in-process):       { skill: string, scope, agentIds: string[], parsedSkill: ParsedSkill, projectRoot?: string }
  router.post(
    "/api/studio/install-skill",
    async (req: http.IncomingMessage, res: http.ServerResponse) => {
      const root = getRoot();
      if (!isLocalhost(req)) {
        sendJson(res, { error: "localhost-only endpoint" }, 403, req);
        return;
      }
      const body = (await readBody(req)) as {
        skill?: string;
        scope?: string;
        agentIds?: unknown;
        parsedSkill?: unknown;
        projectRoot?: string;
      };
      const skill = typeof body?.skill === "string" ? body.skill.trim() : "";
      const scope = typeof body?.scope === "string" ? body.scope : "";
      if (!skill || !SAFE_NAME.test(skill)) {
        sendJson(res, { error: "invalid skill identifier" }, 400, req);
        return;
      }
      if (!VALID_SCOPES.has(scope)) {
        sendJson(res, { error: "invalid scope (must be project|user|global)" }, 400, req);
        return;
      }

      // 0845 T-017 (AC-US2-06): multi-agent in-process path.
      if (body.agentIds !== undefined) {
        const validation = validateAgentIds(body.agentIds);
        if (!validation.ok) {
          sendJson(res, { error: validation.error }, 400, req);
          return;
        }
        const normalizedScope = normalizeInstallScope(scope as InstallScope);
        const projectRoot = typeof body.projectRoot === "string" && body.projectRoot
          ? body.projectRoot
          : root;
        const accept = (job: MultiInstallJob): void => sendJson(
          res,
          {
            jobId: job.id,
            mode: "multi-agent",
            streamPath: `/api/studio/install-skill/multi/${encodeURIComponent(job.id)}/stream`,
          },
          202,
          req,
        );
        // 1996: `owner/repo/skill` is that repository's skill, never a local
        // folder of the same name or content the request carries.
        if (isRemoteSkillIdentifier(skill)) {
          if (body.parsedSkill !== undefined) {
            sendJson(res, { error: "parsedSkill is only for a local skill; owner/repo/skill is read from its repository" }, 400, req);
            return;
          }
          accept(await runRemoteInstallJob({ identifier: skill, agentIds: validation.ids, scope: normalizedScope, projectRoot }));
          return;
        }
        // 0845 closure fix: server-side fallback resolves parsedSkill from
        // the local skill registry when callers omit it. Keeps the frontend
        // payload minimal — the browser doesn't need to fetch + parse
        // SKILL.md itself. Explicit `parsedSkill` in the body still wins so
        // out-of-tree skills (e.g. authoring flows) keep working.
        let parsedSkill: ParsedSkill;
        if (isValidParsedSkill(body.parsedSkill)) {
          parsedSkill = {
            ...body.parsedSkill,
            files: sanitizeSkillBundleFiles(body.parsedSkill.files),
            // Server-side only: never taken from a request body.
            binaryFiles: undefined,
            executables: undefined,
          };
        } else if (body.parsedSkill !== undefined) {
          sendJson(
            res,
            {
              error:
                "parsedSkill, when provided, must have shape { name, description, body }",
            },
            400,
            req,
          );
          return;
        } else {
          const resolved = await resolveParsedSkillFromIdentifier(skill, { cwd: root });
          if (!resolved) {
            sendJson(
              res,
              {
                error:
                  `parsedSkill omitted and could not locate skill "${skill}" in project/personal/plugin-cache; ` +
                  "either install the skill locally first or include parsedSkill: { name, description, body } in the request body",
              },
              404,
              req,
            );
            return;
          }
          parsedSkill = resolved;
        }
        accept(await runMultiInstallJob({ identifier: skill, skill: parsedSkill, agentIds: validation.ids, scope: normalizedScope, projectRoot }));
        return;
      }

      // 0845 T-017 (AC-US2-09): legacy single-agent CLI spawn — backward compat.
      const job = startSpawnJob<SkillJobMeta>({
        command: "vskill",
        args: buildArgs(skill, scope as InstallScope),
        meta: { skill, scope: scope as InstallScope },
        timeoutMs: INSTALL_TIMEOUT_MS,
        jobs: JOBS,
      });
      sendJson(res, { jobId: job.id }, 202, req);
    },
  );

  // GET /api/studio/install-skill/:jobId/stream — legacy spawn-job stream.
  mountSpawnStreamRoute(router, "/api/studio/install-skill", JOBS);

  // 0845 T-017 — distinct stream for multi-install jobs (in-process).
  // Same SSE shape (event: progress | done) so the frontend can consume
  // both flavors with one EventSource subscription pattern.
  router.get(
    "/api/studio/install-skill/multi/:jobId/stream",
    async (
      req: http.IncomingMessage,
      res: http.ServerResponse,
      params: Record<string, string>,
    ) => {
      if (!isLocalhost(req)) {
        sendJson(res, { error: "localhost-only endpoint" }, 403, req);
        return;
      }
      const job = MULTI_JOBS.get(params.jobId);
      if (!job) {
        sendJson(res, { error: "unknown jobId" }, 404, req);
        return;
      }
      initSSE(res, req);
      for (const ev of job.pastEvents) {
        try {
          if (ev.event === "done") sendSSEDone(res, ev.data);
          else sendSSE(res, ev.event, ev.data);
        } catch { /* stream closed */ }
      }
      if (job.done) {
        try { res.end(); } catch { /* already closed */ }
        return;
      }
      const subscriber = (event: MultiInstallJobEvent, data: unknown) => {
        try {
          if (event === "done") sendSSEDone(res, data);
          else sendSSE(res, event, data);
        } catch {
          job.subscribers.delete(subscriber);
        }
      };
      job.subscribers.add(subscriber);
      const cleanup = () => { job.subscribers.delete(subscriber); };
      req.on("close", cleanup);
      req.on("aborted", cleanup);
    },
  );
}

export const __test__ = {
  JOBS,
  MULTI_JOBS,
  SAFE_NAME,
  SAFE_AGENT_ID,
  VALID_SCOPES,
  INSTALL_TIMEOUT_MS,
  buildArgs,
  normalizeInstallScope,
  validateAgentIds,
  isValidParsedSkill,
  resolveParsedSkillFromIdentifier,
  runMultiInstallJob,
  runRemoteInstallJob,
  writeMultiInstallLockfile,
};
