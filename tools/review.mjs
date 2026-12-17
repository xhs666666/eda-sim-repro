import { exportMinimum } from "../src/export-minimum.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareLadder } from "./ladder-bench.mjs";
import { verifyHandoff } from "../verify-handoff.mjs";

mkdirSync("runs", {recursive:true});
const root = mkdtempSync(join("runs","review-"));
const summary = [];
const differences = new Map([["ladder-sense",1],["ladder-loads",0],["ladder-criteria",0]]);
for (const [caseId, mode, expected, counts] of [
  ["ladder-sense","replay",6,[7,7,6]],
  ["ladder-loads","replay",6,[8,6,6]],
  ["ladder-criteria","replay",8,[8,8,8]],
  ["ladder-three","rules",9,[12,11]],
]) {
  const target = join(root,caseId);
  const {comparison,report} = await compareLadder({mode,target,caseId,settings:{audit:true}});
  const {minimum} = await verifyHandoff(join(target,comparison.outcomes.at(-1).strategy));
  const {total,feasible,minimumParts,best} = minimum;
  assert.equal(total,caseId==="ladder-three" ? 256 : 32);
  assert.ok(comparison.outcomes.every(o=>o.reproduced));
  assert.equal(minimumParts,expected);
  assert.deepEqual(comparison.outcomes.map(o=>o.finalParts),counts);
  if (caseId==="ladder-three") {
    const {verified} = await exportMinimum(join(target,"heuristic"),join(target,"minimum"));
    assert.equal(verified.minimum.gap,0);
    assert.equal(verified.handoff.passives,9);
  }
  if (caseId==="ladder-criteria") {
    assert.deepEqual(best,[["R38"]]);
    const r41 = minimum.subsets.find(s=>s.removed.join()==="R41");
    assert.deepEqual(r41.changed,["shape"]);
    assert.ok(r41.maxDeviationDb < report.measurement.toleranceDb);
  }
  assert.equal(comparison.modelBenefit?.partsSaved, differences.get(caseId));
  if (caseId==="ladder-criteria") assert.equal(comparison.modelBenefit.simulationsSaved, 2);
  const row = {caseId,mode,trialBudget:comparison.trialBudget,modelBenefit:comparison.modelBenefit,
    total,feasible,minimumParts,best,strategies:comparison.outcomes.map(
    ({strategy,finalParts,gap,simulations})=>({strategy,finalParts,gap,simulations}))};
  summary.push(row);
  console.log(report.title,mode==="rules" ? "本机规则" : "历史 AI 回放", "| 合格组合",feasible + "/" + total,
    "| 最少保留",minimumParts, "| 各策略保留",row.strategies.map(s=>s.finalParts).join(" / "));
  if (row.modelBenefit) {
    console.log("较最佳规则少留件数",row.modelBenefit.partsSaved,"｜少做复算",row.modelBenefit.simulationsSaved);
  }
}
writeFileSync(join(root,"summary.json"),JSON.stringify(summary,null,2)+"\n");
console.log("复验通过。详细记录位于",root);
