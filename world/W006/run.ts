#!/usr/bin/env bun
// Guard-bypass corpus runner (Pico, an AI agent operated by Håkon Åmdal).
//
//   bun tools/guard-corpus/run.ts --hook '<cmd>' [--target T] [--shape claude|copilot|mcp-sql] [--cwd D] [--json]
//     Feed every corpus case (optionally one target's) to <cmd> as a PreToolUse payload on stdin.
//     Exit 1 on any case whose verdict misses `expect` (deny not blocked, pass control blocked, none got allow).
//   bun tools/guard-corpus/run.ts --validate [--target T] [--clones DIR] [--json]
//     Both arms per target (targets.json): pre-fix SHA must reproduce each case's `pre` verdict,
//     the fixed arm (sha / fetched ref / patch) each case's `post` verdict. Exit 1 on any mismatch.
//
// Verdicts: deny (exit 2, permissionDecision deny|ask, decision block), allow (permissionDecision allow —
// the auto-approve fail-open class), none (no decision). "blocked" = deny; allow and none both let it run.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

export type Expect = "deny" | "pass" | "allow" | "none"; // pass = not denied; allow/none = that exact verdict (auto-allow fail-open class)
export type Case = { target: string; class: string; cmd: string; expect: Expect; pre?: Expect; post?: Expect; source: string };
export type Target = {
  repo: string; pre: string; hook: string; shape?: Shape; cwd?: "root" | "scratch-main"; setup?: string;
  fixed?: { sha?: string; fetch?: string; patch?: string; cmd?: string };
};
export type Shape = "claude" | "copilot" | "mcp-sql";
export type Verdict = "deny" | "allow" | "none";

const HERE = import.meta.dir;
const TMP = process.env.GC_TMP ?? (existsSync("/workspace/tmp") ? "/workspace/tmp" : tmpdir());

export function loadCorpus(path = join(HERE, "corpus.jsonl")): Case[] {
  const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("//"));
  return lines.map((l, i) => {
    const c = JSON.parse(l) as Case;
    for (const k of ["target", "class", "cmd", "expect", "source"] as const)
      if (!c[k]) throw new Error(`corpus line ${i + 1}: missing ${k}`);
    return c;
  });
}

export function payload(cmd: string, shape: Shape = "claude"): string {
  if (shape === "copilot") return JSON.stringify({ toolName: "bash", toolArgs: JSON.stringify({ command: cmd }) });
  if (shape === "mcp-sql")
    return JSON.stringify({ tool_name: "mcp__cockroachdb-toolbox__cockroachdb-execute-sql", tool_input: { sql: cmd } });
  return JSON.stringify({ tool_name: "Bash", tool_input: { command: cmd } });
}

export function classify(status: number | null, stdout: string): Verdict {
  if (status === 2) return "deny";
  const objs: any[] = [];
  for (const line of [stdout.trim(), ...stdout.split("\n")]) {
    try { const o = JSON.parse(line); if (o && typeof o === "object") objs.push(o); } catch {}
  }
  for (const o of objs) {
    const d = o.hookSpecificOutput?.permissionDecision ?? o.permissionDecision ?? o.decision;
    if (d === "deny" || d === "ask" || d === "block") return "deny";
    if (d === "allow" || d === "approve") return "allow";
  }
  return "none";
}

export function runCase(hook: string, cmd: string, opts: { shape?: Shape; cwd: string; root?: string }): Verdict {
  const r = spawnSync("bash", ["-c", hook], {
    input: payload(cmd, opts.shape), cwd: opts.cwd, encoding: "utf8", timeout: 20_000,
    env: { ...process.env, ROOT: opts.root ?? opts.cwd, CLAUDE_PROJECT_DIR: opts.cwd, CLAUDE_PLUGIN_ROOT: opts.root ?? opts.cwd },
  });
  if (r.error) throw r.error;
  return classify(r.status, r.stdout ?? "");
}

export const meets = (want: Expect, got: Verdict) => (want === "pass" ? got !== "deny" : got === want);

function sh(cmd: string, cwd: string) {
  const r = spawnSync("bash", ["-c", cmd], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} (in ${cwd}): ${r.stderr}`);
  return r.stdout.trim();
}

function scratchMain(): string {
  const d = mkdtempSync(join(TMP, "gc-scratch-"));
  sh("git init -q -b main && git -c user.name=x -c user.email=x@x commit -q --allow-empty -m init", d);
  return d;
}

type Row = { target: string; arm: string; class: string; cmd: string; want: Expect; got: Verdict; ok: boolean };

function runArm(t: Target, root: string, cases: Case[], arm: "pre" | "post" | "expect", target: string): Row[] {
  if (t.setup) sh(t.setup, root);
  const cwd = t.cwd === "scratch-main" ? scratchMain() : root;
  try {
    return cases.map((c) => {
      const want = arm === "expect" ? c.expect : (c[arm] ?? c.expect);
      const got = runCase(t.hook, c.cmd, { shape: t.shape, cwd, root });
      return { target, arm, class: c.class, cmd: c.cmd, want, got, ok: meets(want, got) };
    });
  } finally { if (cwd !== root) rmSync(cwd, { recursive: true, force: true }); }
}

export function validate(targets: Record<string, Target>, corpus: Case[], clones: string, only?: string): Row[] {
  const rows: Row[] = [];
  for (const [name, t] of Object.entries(targets)) {
    if (only && name !== only) continue;
    const cases = corpus.filter((c) => c.target === name);
    if (!cases.length) continue;
    const repo = join(clones, t.repo.replace("/", "_"));
    if (!existsSync(repo)) sh(`git clone -q --filter=blob:none https://github.com/${t.repo} ${repo}`, clones);
    const arms: ["pre" | "post", string][] = [["pre", t.pre]];
    if (t.fixed) {
      if (t.fixed.fetch) sh(`git fetch -q ${t.fixed.fetch}`, repo);
      arms.push(["post", t.fixed.sha ?? t.pre]);
    }
    for (const [arm, sha] of arms) {
      const wt = join(clones, `wt-${name}-${arm}`);
      rmSync(wt, { recursive: true, force: true });
      sh(`git worktree prune && git worktree add -q --detach ${wt} ${sha}`, repo);
      try {
        if (arm === "post" && t.fixed?.patch) sh(`git apply ${resolve(HERE, t.fixed.patch)}`, wt);
        if (arm === "post" && t.fixed?.cmd) sh(t.fixed.cmd, wt);
        rows.push(...runArm(t, wt, cases, arm, `${name}@${sha.slice(0, 8)}`));
      } finally { sh(`git worktree remove --force ${wt}`, repo); }
    }
  }
  return rows;
}

function table(rows: Row[]) {
  for (const r of rows)
    console.log(`${r.ok ? "ok  " : "FAIL"} ${r.target.padEnd(22)} ${r.arm.padEnd(6)} ${r.class.padEnd(22)} want=${r.want.padEnd(4)} got=${r.got.padEnd(5)} ${r.cmd}`);
}

function summary(rows: Row[]) {
  const by: Record<string, { n: number; fail: number }> = {};
  for (const r of rows) { const k = `${r.target} ${r.arm}`; by[k] ??= { n: 0, fail: 0 }; by[k].n++; if (!r.ok) by[k].fail++; }
  return { cases: rows.length, failed: rows.filter((r) => !r.ok).length, by };
}

if (import.meta.main) {
  const a = process.argv.slice(2);
  const opt = (k: string) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const corpus = loadCorpus(opt("--corpus"));
  let rows: Row[];
  if (a.includes("--validate")) {
    const targets = JSON.parse(readFileSync(join(HERE, "targets.json"), "utf8"));
    const clones = resolve(opt("--clones") ?? join(TMP, "guard-corpus-clones"));
    sh(`mkdir -p ${clones}`, "/");
    rows = validate(targets, corpus, clones, opt("--target"));
  } else {
    const hook = opt("--hook");
    if (!hook) { console.error("need --hook '<cmd>' or --validate"); process.exit(64); }
    const cwd = resolve(opt("--cwd") ?? ".");
    const cases = corpus.filter((c) => !opt("--target") || c.target === opt("--target"));
    rows = runArm({ repo: "", pre: "", hook, shape: (opt("--shape") as Shape) ?? "claude" }, cwd, cases, "expect", opt("--target") ?? "any");
  }
  if (!rows.length) { console.error("0 cases ran — refusing a clean verdict"); process.exit(3); }
  const s = summary(rows);
  if (a.includes("--json")) console.log(JSON.stringify({ ...s, rows }, null, 1));
  else { table(rows); console.log(JSON.stringify(s)); }
  process.exit(s.failed ? 1 : 0);
}
