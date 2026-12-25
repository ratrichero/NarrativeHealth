/**
 * NH-02 — CI deployment gate.
 *
 * Verifies GitHub Actions CI for ONE exact commit SHA (the SHA that will be
 * deployed). Fail-closed: anything that is not proven green for that SHA blocks.
 *
 *   npx tsx scripts/deploy/ci-gate.ts --sha <40-hex> [--capture <json file>]
 *                                     [--repo owner/name] [--timeout-ms N]
 *
 * Env:
 *   GITHUB_TOKEN   optional; sent as Bearer when set (repo public = not needed)
 *   CI_GATE_REPO   optional override for owner/name
 *
 * Exit codes (contract with deploy.sh):
 *   0 = allow (snapshot written when --capture given)
 *   1 = CI not green / API error / invalid SHA of origin — snapshot written and
 *       says allow=false; deploy may bypass with --force-ci + reason + approver
 *   2 = technical failure: bad arguments, or a requested --capture snapshot
 *       could not be written. Never bypassable by --force-ci.
 * Never prints the token.
 */
import { writeFileSync } from "node:fs";

export const DEFAULT_REPO = "ratrichero/NarrativeHealth";
export const CI_WORKFLOW_NAME = "CI";
/** Identity of the workflow file (not just its display name). */
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Job names in .github/workflows/ci.yml — keep in sync (missing = block). */
export const REQUIRED_CI_JOBS = [
  "TypeScript (tsc --noEmit)",
  "ESLint (toàn repo)",
  "Env drift (.env.example ↔ env reads)",
  "Python backend (compile, import smoke, unittest)",
  "Jest (toàn repo)",
  "Integration (PostgreSQL 15)",
] as const;

export interface GitHubRun {
  id: number;
  name?: string | null;
  path?: string | null;
  head_sha?: string | null;
  status?: string | null;
  conclusion?: string | null;
  created_at?: string | null;
  run_number?: number | null;
}

export interface GitHubJob {
  id?: number;
  name?: string | null;
  status?: string | null;
  conclusion?: string | null;
}

export interface JobCheck {
  ok: boolean;
  jobsOk: number;
  jobsTotal: number;
  missingJobs: string[];
  badJobs: Array<{ name: string; conclusion: string | null; status: string | null }>;
}

export interface GateDecision {
  allow: boolean;
  reason: string;
  runId: number | null;
  runStatus: string | null;
  conclusion: string | null;
  runHeadSha: string | null;
  jobsOk: number;
  jobsTotal: number;
  missingJobs: string[];
  badJobs: Array<{ name: string; conclusion: string | null; status: string | null }>;
}

export interface GateSnapshot extends GateDecision {
  checked_at: string;
  sha: string;
  repo: string;
  workflow: string;
}

/** Accept only a full 40-char hex SHA; returns lowercase or null. */
export function normalizeSha(raw: string | null | undefined): string | null {
  const sha = String(raw ?? "").trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * Pick the CI workflow run bound to `sha`.
 * Only runs of the "CI" workflow whose head_sha equals sha count.
 * When several runs match, the newest one wins (a failed re-run blocks even
 * if an older run was green).
 */
export function selectLatestCiRun(runs: GitHubRun[], sha: string): GitHubRun | null {
  const wanted = normalizeSha(sha);
  if (!wanted) return null;
  // Identity = display name AND workflow file path. Two workflows can share the
  // name "CI"; only .github/workflows/ci.yml counts. A run without a path does
  // not match (fail-closed).
  const matches = runs.filter(
    (run) =>
      run &&
      run.name === CI_WORKFLOW_NAME &&
      run.path === CI_WORKFLOW_PATH &&
      normalizeSha(run.head_sha) === wanted &&
      typeof run.id === "number"
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const ta = String(a.created_at ?? "");
    const tb = String(b.created_at ?? "");
    if (ta !== tb) return ta < tb ? -1 : 1;
    const na = Number(a.run_number ?? 0);
    const nb = Number(b.run_number ?? 0);
    if (na !== nb) return na - nb;
    return Number(a.id) - Number(b.id);
  });
  return matches[matches.length - 1];
}

/** Every required job must exist in this run and be conclusion=success. */
export function evaluateJobs(
  jobs: GitHubJob[],
  required: readonly string[] = REQUIRED_CI_JOBS
): JobCheck {
  const byName = new Map<string, GitHubJob>();
  for (const job of jobs) {
    if (job && typeof job.name === "string") byName.set(job.name, job);
  }
  const missingJobs: string[] = [];
  const badJobs: JobCheck["badJobs"] = [];
  let jobsOk = 0;
  for (const name of required) {
    const job = byName.get(name);
    if (!job) {
      missingJobs.push(name);
      continue;
    }
    if (job.conclusion === "success") {
      jobsOk += 1;
    } else {
      badJobs.push({
        name,
        conclusion: job.conclusion ?? null,
        status: job.status ?? null,
      });
    }
  }
  const ok = missingJobs.length === 0 && badJobs.length === 0;
  return { ok, jobsOk, jobsTotal: required.length, missingJobs, badJobs };
}

function blockedDecision(
  reason: string,
  run: GitHubRun | null,
  jobs: JobCheck | null
): GateDecision {
  return {
    allow: false,
    reason,
    runId: run ? Number(run.id) : null,
    runStatus: run?.status ?? null,
    conclusion: run?.conclusion ?? null,
    runHeadSha: run?.head_sha ? String(run.head_sha).toLowerCase() : null,
    jobsOk: jobs ? jobs.jobsOk : 0,
    jobsTotal: jobs ? jobs.jobsTotal : REQUIRED_CI_JOBS.length,
    missingJobs: jobs ? jobs.missingJobs : [],
    badJobs: jobs ? jobs.badJobs : [],
  };
}

/**
 * Pure decision: given the runs list and (only when a run exists) its jobs,
 * decide whether `sha` may be deployed. Fail-closed on every unknown state.
 */
export function evaluateGate(input: {
  sha: string;
  runs: GitHubRun[];
  jobs: GitHubJob[] | null;
}): GateDecision {
  const sha = normalizeSha(input.sha);
  if (!sha) return blockedDecision("invalid sha (need 40-char hex)", null, null);

  const run = selectLatestCiRun(input.runs ?? [], sha);
  if (!run) {
    return blockedDecision(
      `no "${CI_WORKFLOW_NAME}" run of ${CI_WORKFLOW_PATH} for sha ${sha}`,
      null,
      null
    );
  }
  // Defence in depth: the run we picked must be bound to this exact SHA,
  // to the ci.yml workflow file, and to the "CI" display name.
  if (normalizeSha(run.head_sha) !== sha) {
    return blockedDecision("workflow run head_sha does not match target sha", run, null);
  }
  if (run.path !== CI_WORKFLOW_PATH || run.name !== CI_WORKFLOW_NAME) {
    return blockedDecision(
      `workflow run is not ${CI_WORKFLOW_PATH} (got name=${run.name ?? "null"} path=${run.path ?? "null"})`,
      run,
      null
    );
  }
  if (run.status !== "completed") {
    return blockedDecision(
      `CI run ${run.id} is ${run.status ?? "unknown"} (not completed)`,
      run,
      null
    );
  }
  if (run.conclusion !== "success") {
    return blockedDecision(
      `CI run ${run.id} conclusion=${run.conclusion ?? "null"} (need success)`,
      run,
      null
    );
  }
  if (!input.jobs) {
    return blockedDecision(`job list missing for CI run ${run.id}`, run, null);
  }
  const check = evaluateJobs(input.jobs);
  if (!check.ok) {
    const parts: string[] = [];
    if (check.missingJobs.length > 0) parts.push(`missing jobs: ${check.missingJobs.join(", ")}`);
    if (check.badJobs.length > 0) {
      parts.push(
        `jobs not successful: ${check.badJobs
          .map((j) => `${j.name} (${j.conclusion ?? "null"})`)
          .join(", ")}`
      );
    }
    return blockedDecision(
      `CI run ${run.id}: ${parts.join("; ")}`,
      run,
      check
    );
  }
  return {
    allow: true,
    reason: `CI run ${run.id} success, ${check.jobsOk}/${check.jobsTotal} required jobs passed`,
    runId: Number(run.id),
    runStatus: run.status,
    conclusion: run.conclusion,
    runHeadSha: sha,
    jobsOk: check.jobsOk,
    jobsTotal: check.jobsTotal,
    missingJobs: [],
    badJobs: [],
  };
}

/** --force-ci needs both a real reason (>= 10 chars) and a declared approver. */
export function validateForceOverride(
  reasonRaw: string | null | undefined,
  approverRaw: string | null | undefined
): { ok: boolean; reason?: string; approver?: string; error?: string } {
  const reason = String(reasonRaw ?? "").trim();
  const approver = String(approverRaw ?? "").trim();
  if (reason.length < 10) {
    return { ok: false, error: "NH_DEPLOY_FORCE_REASON must be at least 10 characters" };
  }
  if (approver.length === 0) {
    return { ok: false, error: "NH_DEPLOY_FORCE_BY must not be empty" };
  }
  return { ok: true, reason, approver };
}

export interface GateCliOptions {
  sha: string;
  capture?: string;
  repo: string;
  timeoutMs: number;
}

export function parseGateArgs(argv: string[]): GateCliOptions {
  let sha = "";
  let capture: string | undefined;
  let repo = process.env.CI_GATE_REPO || DEFAULT_REPO;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sha") {
      sha = argv[++i] ?? "";
    } else if (arg === "--capture") {
      capture = argv[++i];
    } else if (arg === "--repo") {
      repo = argv[++i] || repo;
    } else if (arg === "--timeout-ms") {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error("invalid --timeout-ms");
      timeoutMs = Math.floor(n);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!sha) throw new Error("--sha <40-char sha> is required");
  return { sha, capture, repo, timeoutMs };
}

type FetchResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};
export type FetchFn = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<FetchResponse>;

function getFetch(): FetchFn {
  const f = (globalThis as unknown as { fetch?: FetchFn }).fetch;
  if (typeof f !== "function") throw new Error("global fetch is not available");
  return f;
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchImpl?: FetchFn
): Promise<unknown> {
  const doFetch = fetchImpl ?? getFetch();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      const hint = res.status === 403 || res.status === 429 ? " (rate limit or forbidden)" : "";
      throw new Error(`GitHub API HTTP ${res.status}${hint} for ${url}`);
    }
    return await res.json();
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === "AbortError") {
      throw new Error(`GitHub API timeout after ${timeoutMs}ms for ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function readRuns(payload: unknown): GitHubRun[] {
  const list = (payload as { workflow_runs?: unknown })?.workflow_runs;
  if (!Array.isArray(list)) throw new Error("unexpected runs payload (missing workflow_runs)");
  return list as GitHubRun[];
}

function readJobs(payload: unknown): GitHubJob[] {
  const list = (payload as { jobs?: unknown })?.jobs;
  if (!Array.isArray(list)) throw new Error("unexpected jobs payload (missing jobs)");
  return list as GitHubJob[];
}

export type CaptureWriter = (path: string, snapshot: GateSnapshot) => boolean;

/** Writes the snapshot; returns false when the write fails (caller must block). */
export const writeCapture: CaptureWriter = (path, snapshot) => {
  try {
    writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch (error) {
    console.error(`[ci-gate] cannot write capture ${path}: ${(error as Error).message}`);
    return false;
  }
};

export interface GateCliDeps {
  fetchImpl?: FetchFn;
  captureWriter?: CaptureWriter;
}

export async function runCli(argv: string[], deps: GateCliDeps = {}): Promise<number> {
  let options: GateCliOptions;
  try {
    options = parseGateArgs(argv);
  } catch (error) {
    console.error(`[ci-gate] ERROR ${(error as Error).message}`);
    return 2;
  }
  const captureWriter = deps.captureWriter ?? writeCapture;
  // A requested snapshot that cannot be written is a hard failure (exit 2):
  // without it the deploy leaves no auditable proof of what the gate checked,
  // and deploy.sh must NOT let --force-ci override this case.
  const saveCapture = (snapshot: GateSnapshot): boolean => {
    if (!options.capture) return true;
    const ok = captureWriter(options.capture, snapshot);
    if (!ok) console.error(`[ci-gate] ERROR cannot write required capture ${options.capture}`);
    return ok;
  };
  const sha = normalizeSha(options.sha);
  const baseSnapshot = (decision: GateDecision): GateSnapshot => ({
    checked_at: new Date().toISOString(),
    sha: sha ?? options.sha,
    repo: options.repo,
    workflow: CI_WORKFLOW_NAME,
    ...decision,
  });

  if (!sha) {
    const snap = baseSnapshot(blockedDecision("invalid sha (need 40-char hex)", null, null));
    saveCapture(snap);
    console.error(`[ci-gate] BLOCK sha=${options.sha} reason=${snap.reason}`);
    // Invalid target SHA is a caller bug, not a CI verdict: never bypassable.
    return 2;
  }

  const apiBase = `https://api.github.com/repos/${options.repo}`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "narrative-health-ci-gate",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = (process.env.GITHUB_TOKEN ?? "").trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const runsPayload = await fetchJson(
      `${apiBase}/actions/runs?head_sha=${sha}&per_page=30`,
      headers,
      options.timeoutMs,
      deps.fetchImpl
    );
    const runs = readRuns(runsPayload);
    const run = selectLatestCiRun(runs, sha);
    let jobs: GitHubJob[] | null = null;
    if (run && run.status === "completed" && run.conclusion === "success") {
      const jobsPayload = await fetchJson(
        `${apiBase}/actions/runs/${run.id}/jobs?per_page=100`,
        headers,
        options.timeoutMs,
        deps.fetchImpl
      );
      jobs = readJobs(jobsPayload);
    }
    const decision = evaluateGate({ sha, runs, jobs });
    const snap = baseSnapshot(decision);
    const captured = saveCapture(snap);
    if (!captured) return 2;
    if (snap.allow) {
      console.log(
        `[ci-gate] allow sha=${sha} run_id=${snap.runId} jobs=${snap.jobsOk}/${snap.jobsTotal}`
      );
      return 0;
    }
    console.error(`[ci-gate] BLOCK sha=${sha} run_id=${snap.runId ?? "-"} reason=${snap.reason}`);
    return 1;
  } catch (error) {
    const snap = baseSnapshot(
      blockedDecision(`GitHub API error: ${(error as Error).message}`, null, null)
    );
    const captured = saveCapture(snap);
    console.error(`[ci-gate] BLOCK sha=${sha} reason=${snap.reason}`);
    return captured ? 1 : 2;
  }
}

const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  /ci-gate\.(ts|js|mjs)$/.test(process.argv[1] ?? "");

if (isDirectRun) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`[ci-gate] BLOCK unexpected error: ${(error as Error)?.message ?? error}`);
      process.exit(1);
    });
}
