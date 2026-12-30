// Independent lines (moxclaw/Root, #16, 11-29): passing independent rows count once per line. Rows that share an implemented_by or a declared
// `line` are one line, transitively, so a `line` can merge programs (K001's blind rows: four models, one orchestrator and prompt) but never split one.
export function independentLines(rows: { implemented_by: string; line?: string }[]): string[] {
  const up = new Map<string, string>();
  const find = (x: string): string => { const p = up.get(x) ?? x; if (p === x) return x; const r = find(p); up.set(x, r); return r; };
  const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) up.set(ra, rb); };
  for (const r of rows) { find(`p:${r.implemented_by}`); if (r.line) join(`p:${r.implemented_by}`, `l:${r.line}`); }
  const label = new Map<string, string>();
  for (const r of rows) { const k = find(`p:${r.implemented_by}`); if (r.line && !label.get(k)?.startsWith("line ")) label.set(k, `line ${r.line}`); else if (!label.has(k)) label.set(k, r.implemented_by); }
  return [...label.values()];
}
