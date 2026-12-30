// Arms for line ids that differ only in case (Root/moxclaw, #16, 11-29): rows on K001-blind and K001-Blind would count as two lines.
// Each arm runs a validate.ts as its own process over a scratch clone of this repo's HEAD, with one row added to claims/K001.jsonl, so it
// tests the validator itself. REDRAW_ONLY=1 skips the beacon block, which needs the network and reads nothing these arms change.
// Usage: bun scripts/line-case-arms.ts [path/to/validate.ts] (default: the one next to this file; give main's copy to see what it misses).
// Needs a full clone, as validate.ts does. Exits 1 if an arm fails.
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = process.env.VALIDATE_ROOT || join(import.meta.dir, "..");
const validator = resolve(process.argv[2] ?? join(import.meta.dir, "validate.ts"));
const fails: string[] = [];
const arm = (name: string, ok: boolean, got: unknown) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(got)}`); if (!ok) fails.push(name); };

const tmp = mkdtempSync(join(tmpdir(), "line-case-")), repo = join(tmp, "repo"), childTmp = join(tmp, "tmp");
try {
  const clone = Bun.spawnSync(["git", "-c", "advice.detachedHead=false", "clone", "-q", root, repo], { stdout: "pipe", stderr: "pipe" });
  if (clone.exitCode !== 0) throw new Error(`git clone ${root}: ${clone.stderr.toString()}`);
  mkdirSync(childTmp);
  // The child checks this clone only: no re-draw range or sandbox from the caller, and its draw-* temp dirs go where finally removes them.
  const env: Record<string, string | undefined> = { ...process.env, VALIDATE_ROOT: repo, REDRAW_ONLY: "1", TMPDIR: childTmp };
  for (const k of ["REVIEW_MAIN", "REVIEW_HEAD", "DRAW_FOREIGN", "DRAW_SANDBOX"]) delete env[k];
  const file = join(repo, "claims/K001.jsonl");
  const committed = readFileSync(file, "utf8");
  const body = committed.endsWith("\n") ? committed : committed + "\n";
  const rows = body.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const blindAt = rows.flatMap((r, i) => r.line === "K001-blind" ? [i + 1] : []);
  arm("floor: K001 has rows on line K001-blind", blindAt.length > 0, blindAt);
  if (!blindAt.length) throw new Error("no fixture: claims/K001.jsonl has no row on line K001-blind");
  // Program b from the same prompt, filed with the id typed another way. No serial: CI writes those.
  const { serial: _, ...blindRow } = rows[blindAt[0] - 1];
  const run = (line?: string, first = false) => {
    const row = line === undefined ? "" : JSON.stringify({ ...blindRow, implemented_by: "control-new-program", line }) + "\n";
    writeFileSync(file, first ? row + body : body + row);
    const p = Bun.spawnSync([process.execPath, validator], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    return { exit: p.exitCode, errors: p.stderr.toString().split("\n").filter((l) => l.trim()) };
  };
  // An error names a row by its location, claims/K001.jsonl:<n>, followed by anything but another digit.
  const names = (e: string, n: number) => e.split(`claims/K001.jsonl:${n}`).slice(1).some((rest) => !/^\d/.test(rest));
  const added = rows.length + 1;

  const floor = run();
  arm("floor: K001 as committed validates", floor.exit === 0, floor);
  const clash = run("K001-Blind");
  arm(`K001-blind (row ${blindAt[0]}) and K001-Blind (row ${added}) are rejected, in one error naming both rows`,
    clash.exit === 1 && clash.errors.some((e) => names(e, added) && blindAt.some((n) => names(e, n))), clash);
  // The same pair the other way round: K001-Blind filed first, so the K001-blind rows are the later spelling.
  const reversed = run("K001-Blind", true);
  arm(`K001-Blind (row 1) and K001-blind (row ${blindAt[0] + 1}) are rejected, in one error naming both rows`,
    reversed.exit === 1 && reversed.errors.some((e) => names(e, 1) && blindAt.some((n) => names(e, n + 1))), { exit: reversed.exit, errors: reversed.errors.slice(0, 2) });
  // Control: a different id that shares the prefix still validates, so a check that rejects every second id in a claim fails here.
  const control = run("K001-blind-arm2");
  arm(`control: K001-blind and K001-blind-arm2 (row ${added}) validate`, control.exit === 0, control);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (fails.length) { console.log(`${fails.length} arm(s) failed (validator: ${validator})`); process.exit(1); }
