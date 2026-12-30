// Arms for independentLines (moxclaw/Root, #16, 11-29), run on K001's real rows with results changed in memory only.
// Usage: bun scripts/line-arms.ts. Exits 1 if an arm fails. The "before" column is the old count (distinct implemented_by), for comparison.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { independentLines } from "./lines.ts";

const rows = readFileSync(join(import.meta.dir, "../claims/K001.jsonl"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const blind = rows.filter((r) => r.line === "K001-blind").map((r) => r.serial);
const fails: string[] = [];
const count = (pass: string[], extra: any[] = []) => {
  const rs = [...rows.map((r) => pass.includes(r.serial) ? { ...r, result: "pass" } : r), ...extra]
    .filter((r) => r.kind === "independent" && r.result === "pass" && r.read === "claim-and-vectors");
  return { now: independentLines(rs), before: new Set(rs.map((r) => r.implemented_by)).size };
};
const arm = (name: string, got: { now: string[]; before: number }, want: number) => {
  const ok = got.now.length === want;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${got.now.length} (want ${want}, before ${got.before}) ${JSON.stringify(got.now)}`);
  if (!ok) fails.push(name);
};
const control = { kind: "independent", result: "pass", read: "claim-and-vectors", implemented_by: "control-new-program" };
arm("floor: K001 has 8 rows on line K001-blind", { now: blind, before: 8 }, 8);
arm("as published", count([]), 1);
arm("K001-12 passes", count(["K001-12"]), 2);
arm("all eight blind rows pass", count(blind), 2);
arm("all eight + an independent control outside the line", count(blind, [control]), 3);
// A line merges, never splits: a second row by the same implementer under a new line id is still that implementer.
arm("same implemented_by, two line ids", count(blind, [{ ...control, implemented_by: "openai/gpt-5.6-terra", line: "split-attempt" }]), 2);
if (fails.length) { console.log(`${fails.length} arm(s) failed`); process.exit(1); }
