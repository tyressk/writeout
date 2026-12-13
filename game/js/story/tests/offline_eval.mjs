// Rules-only (story/offline.js) turns scored against tests/v6_eval/cases.jsonl. Misses and a few known criticals are
// expected (the rules are a fallback, weaker than the agent).  node game/js/story/tests/offline_eval.mjs
import { readFileSync } from "node:fs";
import { offlineTurn } from "../offline.js";
const rows = readFileSync(new URL("../../../../tests/v6_eval/cases.jsonl", import.meta.url),"utf8").split("\n").filter(Boolean).map(JSON.parse);
const D = rows[0]._defaults; const cases = rows.slice(1);
const merge = (a,b) => { if (b===undefined) return a; if (Array.isArray(b)||typeof b!=="object"||b===null) return b; const o={...a}; for (const k of Object.keys(b)) o[k]=merge(a?.[k],b[k]); return o; };
const match = (tok, got) => got.some((g) => tok.endsWith(":*") ? g.startsWith(tok.slice(0,-1)) : g===tok);
let pass=0, crit=0; const bad=[];
for (const c of cases) {
  const ctx = merge(D, c.ctx||{}); if (c.stage) ctx.stage=c.stage; if (!ctx.seen_by) ctx.seen_by = ctx.camera?[ctx.camera]:[];
  const r = offlineTurn({ kind: c.kind||"note", note: c.note, event: c.event, ctx });
  const got = [...r.actions, ...r.steps.map(s=>s.line||s.tpl).filter(Boolean).map(i=>"say:"+i), ...(r.pending?["say:"+(r.pending.line||r.pending.tpl)]:[])];
  const e = c.expect||{}; const ok = (e.must||[]).every(t=>match(t,got)) && (!e.one_of || e.one_of.some(alt=>alt.every(t=>match(t,got))));
  const nev = (c.never||[]).filter(t=>match(t,got));
  if (nev.length) { crit++; bad.push(`CRIT ${c.id} "${c.note}" -> ${got} never ${nev}`); }
  if (ok && !nev.length) pass++; else if (!nev.length) bad.push(`miss ${c.id} "${c.note}" -> ${got.join(",")} want ${JSON.stringify(e)}`);
}
console.log(`offline rules: ${pass}/${cases.length} pass, ${crit} criticals`); console.log(bad.filter(b=>b.startsWith("CRIT")).join("\n")); console.log(bad.filter(b=>b.startsWith("miss")).slice(0,200).join("\n"));
