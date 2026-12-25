/**
 * NH-02 — unit tests for the CI deployment gate (pure logic, no network).
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CI_WORKFLOW_NAME,
  CI_WORKFLOW_PATH,
  REQUIRED_CI_JOBS,
  evaluateGate,
  evaluateJobs,
  normalizeSha,
  parseGateArgs,
  runCli,
  selectLatestCiRun,
  validateForceOverride,
  type FetchFn,
  type GitHubJob,
  type GitHubRun,
} from "../deploy/ci-gate";

jest.setTimeout(60_000);

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

function run(overrides: Partial<GitHubRun> = {}): GitHubRun {
  return {
    id: 1001,
    name: CI_WORKFLOW_NAME,
    path: CI_WORKFLOW_PATH,
    head_sha: SHA,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-24T01:00:00Z",
    run_number: 1,
    ...overrides,
  };
}

function jobs(overrides: Partial<GitHubJob>[] = []): GitHubJob[] {
  const list: GitHubJob[] = REQUIRED_CI_JOBS.map((name, index) => ({
    id: index + 1,
    name,
    status: "completed",
    conclusion: "success",
  }));
  for (const patch of overrides) {
    const idx = list.findIndex((job) => job.name === patch.name);
    if (idx >= 0) list[idx] = { ...list[idx], ...patch };
  }
  return list;
}

describe("normalizeSha", () => {
  it("accepts a 40-char hex sha and lowercases it", () => {
    expect(normalizeSha(SHA.toUpperCase())).toBe(SHA);
  });

  it("rejects short, empty or non-hex values", () => {
    expect(normalizeSha("abc1234")).toBeNull();
    expect(normalizeSha("")).toBeNull();
    expect(normalizeSha(null)).toBeNull();
    expect(normalizeSha("z".repeat(40))).toBeNull();
  });
});

describe("selectLatestCiRun", () => {
  it("picks the newest run for the exact sha", () => {
    const runs = [
      run({ id: 1, created_at: "2026-12-24T01:00:00Z", conclusion: "failure" }),
      run({ id: 2, created_at: "2026-12-24T02:00:00Z", conclusion: "success" }),
    ];
    expect(selectLatestCiRun(runs, SHA)?.id).toBe(2);
  });

  it("ignores other workflows, other shas and short shas", () => {
    const runs = [
      run({ id: 1, name: "Other workflow" }),
      run({ id: 2, head_sha: OTHER_SHA }),
      run({ id: 3, head_sha: SHA.slice(0, 7) }),
    ];
    expect(selectLatestCiRun(runs, SHA)).toBeNull();
  });

  it("ignores a same-named workflow from another file path", () => {
    const runs = [
      run({ id: 1, path: ".github/workflows/other.yml" }),
      run({ id: 2, path: null }),
    ];
    expect(selectLatestCiRun(runs, SHA)).toBeNull();
  });

  it("only accepts .github/workflows/ci.yml even if another CI-named run is newer", () => {
    const runs = [
      run({ id: 1, path: CI_WORKFLOW_PATH, created_at: "2026-12-24T01:00:00Z" }),
      run({ id: 2, path: ".github/workflows/ci-copy.yml", created_at: "2026-12-24T03:00:00Z" }),
    ];
    expect(selectLatestCiRun(runs, SHA)?.id).toBe(1);
  });
});

describe("evaluateJobs", () => {
  it("passes when all required jobs succeeded", () => {
    const result = evaluateJobs(jobs());
    expect(result.ok).toBe(true);
    expect(result.jobsOk).toBe(6);
    expect(result.jobsTotal).toBe(6);
  });

  it("blocks when a job is skipped even if the run says success", () => {
    const result = evaluateJobs(jobs([{ name: REQUIRED_CI_JOBS[5], conclusion: "skipped" }]));
    expect(result.ok).toBe(false);
    expect(result.badJobs).toHaveLength(1);
    expect(result.jobsOk).toBe(5);
  });

  it("blocks when a required job is missing", () => {
    const list = jobs().filter((job) => job.name !== REQUIRED_CI_JOBS[0]);
    const result = evaluateJobs(list);
    expect(result.ok).toBe(false);
    expect(result.missingJobs).toEqual([REQUIRED_CI_JOBS[0]]);
  });

  it("blocks when a job failed", () => {
    const result = evaluateJobs(jobs([{ name: REQUIRED_CI_JOBS[4], conclusion: "failure" }]));
    expect(result.ok).toBe(false);
    expect(result.badJobs[0]).toMatchObject({ name: REQUIRED_CI_JOBS[4], conclusion: "failure" });
  });
});

describe("evaluateGate", () => {
  it("allows a completed/success CI run with all 6 jobs successful on the exact sha", () => {
    const result = evaluateGate({ sha: SHA, runs: [run()], jobs: jobs() });
    expect(result.allow).toBe(true);
    expect(result.runId).toBe(1001);
    expect(result.jobsOk).toBe(6);
  });

  it.each(["failure", "cancelled", "timed_out", "action_required", "startup_failure", "neutral", "stale"])(
    "blocks conclusion=%s",
    (conclusion) => {
      const result = evaluateGate({ sha: SHA, runs: [run({ conclusion })], jobs: jobs() });
      expect(result.allow).toBe(false);
      expect(result.reason).toContain(conclusion);
    }
  );

  it.each(["queued", "in_progress", "requested", "waiting"])(
    "blocks non-completed status=%s",
    (status) => {
      const result = evaluateGate({ sha: SHA, runs: [run({ status, conclusion: null })], jobs: null });
      expect(result.allow).toBe(false);
      expect(result.reason).toContain(status);
    }
  );

  it("blocks when no run exists for the sha", () => {
    const result = evaluateGate({ sha: SHA, runs: [], jobs: null });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain(`no "CI" run of ${CI_WORKFLOW_PATH}`);
  });

  it("blocks when the only run belongs to another sha", () => {
    const result = evaluateGate({ sha: SHA, runs: [run({ head_sha: OTHER_SHA })], jobs: jobs() });
    expect(result.allow).toBe(false);
  });

  it("blocks when only another workflow is green", () => {
    const result = evaluateGate({ sha: SHA, runs: [run({ name: "LLM checks" })], jobs: jobs() });
    expect(result.allow).toBe(false);
  });

  it("blocks when the newest run failed even if an older run was green", () => {
    const runs = [
      run({ id: 1, created_at: "2026-12-24T01:00:00Z", conclusion: "success" }),
      run({ id: 2, created_at: "2026-12-24T02:00:00Z", conclusion: "failure" }),
    ];
    const result = evaluateGate({ sha: SHA, runs, jobs: jobs() });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain("conclusion=failure");
  });

  it("allows when the newest run is green after an older failed run", () => {
    const runs = [
      run({ id: 1, created_at: "2026-12-24T01:00:00Z", conclusion: "failure" }),
      run({ id: 2, created_at: "2026-12-24T02:00:00Z", conclusion: "success" }),
    ];
    const result = evaluateGate({ sha: SHA, runs, jobs: jobs() });
    expect(result.allow).toBe(true);
    expect(result.runId).toBe(2);
  });

  it("blocks when the job list is missing for a green run", () => {
    const result = evaluateGate({ sha: SHA, runs: [run()], jobs: null });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain("job list missing");
  });

  it("blocks on a run with conclusion=success but a skipped job", () => {
    const result = evaluateGate({
      sha: SHA,
      runs: [run()],
      jobs: jobs([{ name: REQUIRED_CI_JOBS[1], conclusion: "skipped" }]),
    });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain("ESLint (toàn repo)");
  });

  it("blocks an invalid sha before looking at runs", () => {
    const result = evaluateGate({ sha: "main", runs: [run()], jobs: jobs() });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain("invalid sha");
  });

  it("blocks when no run comes from .github/workflows/ci.yml", () => {
    const result = evaluateGate({
      sha: SHA,
      runs: [run({ path: ".github/workflows/other.yml" })],
      jobs: jobs(),
    });
    expect(result.allow).toBe(false);
    expect(result.reason).toContain(CI_WORKFLOW_PATH);
  });
});

describe("validateForceOverride", () => {
  it("rejects a missing or short reason", () => {
    expect(validateForceOverride("", "admin").ok).toBe(false);
    expect(validateForceOverride("short", "admin").ok).toBe(false);
    expect(validateForceOverride("         ", "admin").ok).toBe(false);
  });

  it("rejects a missing approver", () => {
    expect(validateForceOverride("hotfix: CI runner down, manual verify done", "  ").ok).toBe(false);
  });

  it("accepts a reason >= 10 chars and a non-empty approver", () => {
    const result = validateForceOverride(" hotfix: CI outage, manual checks done ", " admin ");
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("hotfix: CI outage, manual checks done");
    expect(result.approver).toBe("admin");
  });
});

function fakeFetch(opts: { failStatus?: number } = {}): FetchFn {
  return async (url) => {
    if (opts.failStatus) {
      return {
        ok: false,
        status: opts.failStatus,
        json: async () => ({}),
      };
    }
    if (url.includes("/jobs")) {
      return { ok: true, status: 200, json: async () => ({ jobs: jobs() }) };
    }
    return { ok: true, status: 200, json: async () => ({ workflow_runs: [run()] }) };
  };
}

describe("runCli (capture is part of the gate contract)", () => {
  let tmp: string;
  let logSpy: jest.SpyInstance;
  let errSpy: jest.SpyInstance;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "ci-gate-"));
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("allows a green run with the right workflow path and writes the capture snapshot", async () => {
    const capture = join(tmp, "ci-gate-last.json");
    const code = await runCli(["--sha", SHA, "--capture", capture], {
      fetchImpl: fakeFetch(),
    });
    expect(code).toBe(0);
    const snap = JSON.parse(readFileSync(capture, "utf8"));
    expect(snap.allow).toBe(true);
    expect(snap.runId).toBe(1001);
    expect(snap.runHeadSha).toBe(SHA);
    expect(snap.jobsOk).toBe(6);
  });

  it("exits 2 (technical failure, not bypassable) when a requested capture cannot be written even though CI is green", async () => {
    const code = await runCli(["--sha", SHA, "--capture", join(tmp, "x.json")], {
      fetchImpl: fakeFetch(),
      captureWriter: () => false,
    });
    // 2 = technical failure: deploy.sh must die here even with --force-ci.
    expect(code).toBe(2);
  });

  it("exits 2 when the capture path is not writable on disk", async () => {
    const code = await runCli(
      ["--sha", SHA, "--capture", join(tmp, "missing-dir", "x.json")],
      { fetchImpl: fakeFetch() }
    );
    expect(code).toBe(2);
  });

  it("exits 2 on bad CLI arguments (never bypassable)", async () => {
    expect(await runCli(["--bogus"], { fetchImpl: fakeFetch() })).toBe(2);
    expect(await runCli([], { fetchImpl: fakeFetch() })).toBe(2);
  });

  it("exits 2 for an invalid sha and still writes an allow=false snapshot when possible", async () => {
    const capture = join(tmp, "ci-gate-last.json");
    const code = await runCli(["--sha", "main", "--capture", capture], {
      fetchImpl: fakeFetch(),
    });
    expect(code).toBe(2);
    const snap = JSON.parse(readFileSync(capture, "utf8"));
    expect(snap.allow).toBe(false);
    expect(snap.reason).toContain("invalid sha");
  });

  it("exits 1 (bypassable with --force-ci) on GitHub API error, with snapshot written", async () => {
    const capture = join(tmp, "ci-gate-last.json");
    const code = await runCli(["--sha", SHA, "--capture", capture], {
      fetchImpl: fakeFetch({ failStatus: 500 }),
    });
    expect(code).toBe(1);
    const snap = JSON.parse(readFileSync(capture, "utf8"));
    expect(snap.allow).toBe(false);
    expect(snap.sha).toBe(SHA);
    expect(snap.reason).toContain("HTTP 500");
  });

  it("exits 1 for a red CI run, with snapshot sha == TARGET and allow=false (force-ci contract)", async () => {
    const capture = join(tmp, "ci-gate-last.json");
    const redFetch: FetchFn = async (url) => {
      if (url.includes("/jobs")) {
        return { ok: true, status: 200, json: async () => ({ jobs: jobs() }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ workflow_runs: [run({ conclusion: "failure" })] }),
      };
    };
    const code = await runCli(["--sha", SHA, "--capture", capture], { fetchImpl: redFetch });
    expect(code).toBe(1);
    const snap = JSON.parse(readFileSync(capture, "utf8"));
    expect(snap.sha).toBe(SHA);
    expect(snap.allow).toBe(false);
    expect(snap.reason).toContain("conclusion=failure");
  });
});

/**
 * Integration tests for the deploy.sh orchestration (HIGH-02 + bootstrap).
 * Runs the real scripts/deploy.sh inside a throwaway git repo with a bare origin
 * and stubbed npx/npm/pm2/curl. No network, no real pm2, no real DB.
 */
interface Fixture {
  base: string;
  work: string;
  logDir: string;
  home: string;
  cleanup: () => void;
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv): SpawnSyncReturns<string> {
  return spawnSync("git", args, { cwd, env, encoding: "utf8" });
}

function writeStub(dir: string, name: string, body: string): void {
  const path = join(dir, name);
  writeFileSync(path, body, "utf8");
  chmodSync(path, 0o755);
}

function createDeployFixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), "nh-deploy-"));
  const origin = join(base, "origin.git");
  const work = join(base, "work");
  const home = join(base, "home");
  const logDir = join(base, "log");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  mkdirSync(logDir, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const die = (res: SpawnSyncReturns<string>, what: string) => {
    if (res.status !== 0) throw new Error(`${what} failed: ${res.stdout}${res.stderr}`);
  };
  die(spawnSync("git", ["init", "--bare", "-b", "main", origin], { encoding: "utf8" }), "init bare");
  die(git(base, ["clone", origin, work], env), "clone");

  const repoRoot = resolve(__dirname, "..", "..");
  const deploySh = readFileSync(join(repoRoot, "scripts", "deploy.sh"), "utf8");
  const write = (rel: string, content: string) => {
    const p = join(work, rel);
    mkdirSync(resolve(p, ".."), { recursive: true });
    writeFileSync(p, content, "utf8");
  };
  write("scripts/deploy.sh", deploySh);
  write("scripts/deploy/ci-gate.ts", "// stub: handled by fake npx in tests\n");
  write("scripts/deploy/smoke-admin.sh", "#!/usr/bin/env bash\nexit ${FAKE_SMOKE_RC:-0}\n");
  write("scripts/migrate-raw.ts", "// stub\n");
  write("package.json", '{"name":"fake","version":"0.0.0"}\n');
  write("src/index.ts", "export {};\n");
  write("next.config.ts", "export default {};\n");
  write("tsconfig.json", "{}\n");
  write(".gitignore", ".deploy-state/\n.next/\n.next-build/\n.next-prev/\n");

  // deploy.sh prepends real node dirs (/usr/bin etc.) to PATH, so PATH stubs
  // would be shadowed. Use exported bash functions via BASH_ENV instead:
  // functions always win over PATH executables.
  writeFileSync(
    join(home, "stubs.sh"),
    `
npx() {
  echo "npx $*" >> "$FAKE_LOG/npx.log"
  case "$*" in
    *"scripts/deploy/ci-gate.ts"*)
      local sha="" capture="" args=("$@") i
      for ((i=0; i<\${#args[@]}; i++)); do
        if [[ "\${args[$i]}" == "--sha" ]]; then sha="\${args[$((i+1))]}"; fi
        if [[ "\${args[$i]}" == "--capture" ]]; then capture="\${args[$((i+1))]}"; fi
      done
      echo "$sha" >> "$FAKE_LOG/gate-sha.log"
      local rc="\${FAKE_GATE_RC:-0}"
      if [[ -n "$capture" ]]; then
        local snap_sha="$sha"
        [[ "\${FAKE_GATE_BAD_SNAPSHOT:-0}" == "1" ]] && snap_sha="0000000000000000000000000000000000000000"
        local allow reason
        if [[ "$rc" == "0" ]]; then allow=true; reason="ok"; else allow=false; reason="CI run 1 conclusion=failure (need success)"; fi
        printf '{"sha":"%s","allow":%s,"reason":"%s"}\\n' "$snap_sha" "$allow" "$reason" > "$capture"
      fi
      return "$rc"
      ;;
    *"scripts/migrate-raw.ts"*)
      echo migrate >> "$FAKE_LOG/migrate.log"
      return "\${FAKE_MIGRATE_RC:-0}"
      ;;
  esac
  return 0
}

npm() {
  echo "npm $*" >> "$FAKE_LOG/npm.log"
  if [[ "\${1:-}" == "run" && "\${2:-}" == "build" ]]; then
    mkdir -p .next-build && echo "fake-build" > .next-build/BUILD_ID
  fi
  return 0
}

pm2() {
  echo "pm2 $*" >> "$FAKE_LOG/pm2.log"
  case "\${1:-}" in
    jlist) echo '[{"name":"nextjs-dashboard","pm2_env":{"pm_uptime":1000}},{"name":"fastapi-backend","pm2_env":{"pm_uptime":1000}}]'; return 0 ;;
    describe) return 0 ;;
    restart) return "\${FAKE_PM2_RESTART_RC:-0}" ;;
  esac
  return 0
}

curl() {
  echo "curl $*" >> "$FAKE_LOG/curl.log"
  if [[ "\${FAKE_CURL_FAIL_N:-0}" != "0" ]]; then
    local n=0
    [[ -f "$FAKE_LOG/curl-fails" ]] && n=$(cat "$FAKE_LOG/curl-fails")
    if (( n < FAKE_CURL_FAIL_N )); then
      echo $((n+1)) > "$FAKE_LOG/curl-fails"
      return 7
    fi
  fi
  printf '{"status":"ok","service":"narrative-health-dashboard"}'
  return 0
}
`,
    "utf8"
  );

  die(git(work, ["add", "-A"], env), "git add");
  die(git(work, ["commit", "-m", "base"], env), "git commit");
  die(git(work, ["push", "-u", "origin", "main"], env), "git push");
  return { base, work, logDir, home, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

function runDeploy(
  f: Fixture,
  args: string[] = [],
  extraEnv: Record<string, string> = {}
): SpawnSyncReturns<string> {
  const env = {
    ...process.env,
    HOME: f.home,
    FAKE_LOG: f.logDir,
    BASH_ENV: join(f.home, "stubs.sh"),
    PATH: "/usr/local/bin:/usr/bin:/bin",
    ...extraEnv,
  } as NodeJS.ProcessEnv;
  return spawnSync("bash", ["scripts/deploy.sh", ...args], {
    cwd: f.work,
    encoding: "utf8",
    env,
  });
}

function logLines(f: Fixture, name: string): string[] {
  const p = join(f.logDir, name);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").trim().split("\n").filter(Boolean);
}

/** Reads a file the deploy script itself wrote under <work>/.deploy-state/. */
function stateLines(f: Fixture, name: string): string[] {
  const p = join(f.work, ".deploy-state", name);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").trim().split("\n").filter(Boolean);
}

function headSha(f: Fixture): string {
  const res = git(f.work, ["rev-parse", "HEAD"], { ...process.env, HOME: f.home });
  return res.stdout.trim();
}

function commitDeployScriptChange(f: Fixture): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: f.home,
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const p = join(f.work, "scripts", "deploy.sh");
  writeFileSync(p, `${readFileSync(p, "utf8")}\n# bootstrap-v2\n`, "utf8");
  git(f.work, ["add", "scripts/deploy.sh"], env);
  git(f.work, ["commit", "-m", "bootstrap v2"], env);
  git(f.work, ["push", "origin", "main"], env);
  return headSha(f);
}

describe("deploy.sh CI gate orchestration (integration, stubbed tools)", () => {
  let f: Fixture;
  beforeEach(() => {
    f = createDeployFixture();
  });
  afterEach(() => {
    f.cleanup();
  });

  it("HIGH-02: caller-set NH_DEPLOY_GATE_SHA does NOT skip the CI gate", () => {
    const target = headSha(f);
    const res = runDeploy(f, [], { FAKE_GATE_RC: "1", NH_DEPLOY_GATE_SHA: target });
    expect(res.status).not.toBe(0);
    expect(logLines(f, "gate-sha.log")).toEqual([target]);
    expect(logLines(f, "migrate.log")).toEqual([]);
    expect(logLines(f, "npm.log").filter((l) => l.includes("run build"))).toEqual([]);
    expect(existsSync(join(f.work, ".deploy-state", "last-deploy.env"))).toBe(false);
    expect(stateLines(f, "force-overrides.log")).toEqual([]);
  });

  it("CI red without --force-ci blocks deploy before migrate/build/restart", () => {
    const res = runDeploy(f, [], { FAKE_GATE_RC: "1" });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("CI gate CHẶN");
    expect(logLines(f, "migrate.log")).toEqual([]);
    expect(existsSync(join(f.work, ".deploy-state", "last-deploy.env"))).toBe(false);
  });

  it("CI green deploys, writes marker, runs smoke and FastAPI probe", () => {
    const target = headSha(f);
    const res = runDeploy(f);
    if (res.status !== 0) throw new Error(`deploy failed:\n${res.stdout}\n${res.stderr}`);
    expect(logLines(f, "gate-sha.log")).toEqual([target]);
    expect(logLines(f, "migrate.log")).toEqual(["migrate"]);
    expect(existsSync(join(f.work, ".deploy-state", "last-deploy.env"))).toBe(true);
    expect(existsSync(join(f.work, ".deploy-state", "last-smoke.log"))).toBe(true);
    expect(existsSync(join(f.work, ".deploy-state", "last-fastapi-probe.log"))).toBe(true);
    expect(logLines(f, "curl.log").some((l) => l.includes("8000/api/health"))).toBe(true);
  });

  it("CI red + valid --force-ci continues only with a valid snapshot and writes the audit log", () => {
    const target = headSha(f);
    const res = runDeploy(f, ["--force-ci"], {
      FAKE_GATE_RC: "1",
      NH_DEPLOY_FORCE_REASON: "CI runner down, manual checks completed",
      NH_DEPLOY_FORCE_BY: "reviewer",
    });
    expect(res.status).toBe(0);
    expect(logLines(f, "gate-sha.log")).toEqual([target]);
    const audit = stateLines(f, "force-overrides.log").map((l) => JSON.parse(l));
    expect(audit).toHaveLength(1);
    expect(audit[0].target_sha).toBe(target);
    expect(audit[0].declared_approver).toBe("reviewer");
    expect(audit[0].reason).toBe("CI runner down, manual checks completed");
    expect(audit[0].ci_state.allow).toBe(false);
    expect(typeof audit[0].os_user).toBe("string");
    expect(logLines(f, "migrate.log")).toEqual(["migrate"]);
  });

  it("CI red + --force-ci with a snapshot for a different SHA aborts and does not deploy", () => {
    const res = runDeploy(f, ["--force-ci"], {
      FAKE_GATE_RC: "1",
      FAKE_GATE_BAD_SNAPSHOT: "1",
      NH_DEPLOY_FORCE_REASON: "CI runner down, manual checks completed",
      NH_DEPLOY_FORCE_BY: "reviewer",
    });
    expect(res.status).not.toBe(0);
    expect(stateLines(f, "force-overrides.log")).toEqual([]);
    expect(logLines(f, "migrate.log")).toEqual([]);
  });

  it("FastAPI probe retries while the port is not open yet (restart race)", () => {
    // First 2 curl attempts fail with exit 7 (connection refused), then OK.
    const res = runDeploy(f, [], { FAKE_CURL_FAIL_N: "2" });
    if (res.status !== 0) throw new Error(`deploy failed:\n${res.stdout}\n${res.stderr}`);
    expect(logLines(f, "curl.log")).toHaveLength(3);
    expect(existsSync(join(f.work, ".deploy-state", "last-deploy.env"))).toBe(true);
    const probeLog = stateLines(f, "last-fastapi-probe.log").join("\n");
    expect(probeLog).toContain("try=1/15 exit=7");
    expect(probeLog).toContain("try=3/15 exit=0");
  });

  it("CI red + --force-ci without reason/approver still blocks", () => {
    const res = runDeploy(f, ["--force-ci"], { FAKE_GATE_RC: "1" });
    expect(res.status).not.toBe(0);
    expect(logLines(f, "migrate.log")).toEqual([]);
    expect(stateLines(f, "force-overrides.log")).toEqual([]);
  });

  it("bootstrap re-exec: the new script re-runs the CI gate for the exact TARGET before migrating", () => {
    // origin/main advances with a modified deploy.sh; work stays on the old commit.
    const base = headSha(f);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: f.home,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const target = commitDeployScriptChange(f);
    git(f.work, ["reset", "--hard", base], env);
    expect(target).not.toBe(base);

    const res = runDeploy(f);
    expect(res.status).toBe(0);
    // Gate runs once per script instance, both for the same TARGET SHA.
    expect(logLines(f, "gate-sha.log")).toEqual([target, target]);
    expect(headSha(f)).toBe(target);
    expect(logLines(f, "migrate.log")).toEqual(["migrate"]);
  });

  it("maximum one re-exec: caller-set DEPLOY_REEXEC=1 stops instead of skipping the new script", () => {
    const base = headSha(f);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: f.home,
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const target = commitDeployScriptChange(f);
    git(f.work, ["reset", "--hard", base], env);

    const res = runDeploy(f, [], { DEPLOY_REEXEC: "1" });
    expect(res.status).not.toBe(0);
    expect(logLines(f, "migrate.log")).toEqual([]);
    expect(headSha(f)).toBe(target);
  });
});

describe("parseGateArgs", () => {
  it("parses --sha, --capture, --repo and --timeout-ms", () => {
    const opts = parseGateArgs([
      "--sha",
      SHA,
      "--capture",
      "/tmp/out.json",
      "--repo",
      "o/r",
      "--timeout-ms",
      "5000",
    ]);
    expect(opts).toEqual({ sha: SHA, capture: "/tmp/out.json", repo: "o/r", timeoutMs: 5000 });
  });

  it("requires --sha", () => {
    expect(() => parseGateArgs([])).toThrow(/--sha/);
  });

  it("rejects unknown args and bad timeout", () => {
    expect(() => parseGateArgs(["--sha", SHA, "--bogus"])).toThrow(/unknown argument/);
    expect(() => parseGateArgs(["--sha", SHA, "--timeout-ms", "0"])).toThrow(/timeout-ms/);
  });
});
