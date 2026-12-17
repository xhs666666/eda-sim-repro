import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual as same} from "node:util";

// Original 0.3.0 replies. All verdicts and waveforms are recomputed.
const archived={
  "model-input.txt":["prompt.txt","277a4386b6feeae10d60b47a3250819342c0f251fe318f69411f64b66d4f0465"],
  "model-reply.json":["gpt/reply.json","e945a1004e1651317a57f9080c6fc16f17600c8ae9d994a03dde886298113fa1"],
  "model.json":["gpt/model.json","ee6944d8a35825ec0f2852927e032d349e1e168f728877a082465ded716d6abe"],
  "benchmark.json":["gpt/benchmark.json","70484135970b0d5c297ba298d55f4738a801d5541f19bbcb0f29a840677df5f1"]
};
export function loadTrial(read=path=>readFileSync(new URL("./evidence/model-benchmark/"+path,import.meta.url))) {
  const files={};
  for(const [name,[path,digest]] of Object.entries(archived)) {
    const bytes=read(path);
    if(createHash("sha256").update(bytes).digest("hex")!==digest) throw Error("GPT 历史记录与原始存档不一致");
    files[name]=bytes;
  }
  return {files,model:JSON.parse(files["model.json"]),plans:JSON.parse(files["model-reply.json"]),
    benchmark:JSON.parse(files["benchmark.json"])};
}
function sample(label) {
  const {files,model,plans,benchmark}=loadTrial();
  const row=benchmark.results.find(item=>item.label===label);
  if(!row || !same(plans[label].order,row.order)) throw Error("GPT 案例或顺序无效");
  return {row,files,proposal:{name:model.model+" · 0.3.0 历史回放",provider:model.vendor,mode:"recorded",label,
    replySha256:archived["model-reply.json"][1],liveCalls:0,...plans[label]}};
}
export function verifyRecording(report,requireFile) {
  const {row,files,proposal}=sample(report.model?.label);
  for(const [name,bytes] of Object.entries(files))
    if(!bytes.equals(readFileSync(requireFile(name)))) throw Error("GPT 原始存档不一致");
  if(!same(report.model,proposal) || report.planSource!=="model" ||
    !same(report.steps.map(x=>x.ref+":"+x.decision),row.decision) ||
    !same(report.accepted,report.steps.filter(x=>x.decision==="accepted").map(x=>x.ref)))
      throw Error("GPT 提议或试删记录与固定案例不一致");
}
export async function replayTrial(label,dir) {
  const {row,files,proposal}=sample(label);
  const {reduceProject}=await import("./src/reduce.mjs");
  const {verifyHandoff}=await import("./verify-handoff.mjs");
  const report=await reduceProject({caseId:row.id},dir,async()=>{
    for(const [name,bytes] of Object.entries(files)) writeFileSync(join(dir,name),bytes);
    return proposal;
  });
  if(!(await verifyHandoff(dir)).verified) throw Error("工程复验失败");
  return report;
}

export function verifySecondOpinion(report,requireFile) {
  const meta=JSON.parse(readFileSync(requireFile("model.json")));
  const input=readFileSync(requireFile("model-input.txt")),raw=readFileSync(requireFile("model-reply.json"));
  const plan=JSON.parse(raw);
  const {files,plans}=loadTrial();
  const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
  if(meta.mode!=="deepseek-live" || meta.provider!=="DeepSeek" || meta.liveCalls!==1 ||
     !/^deepseek-/i.test(meta.name) || !/^[ABC]$/.test(meta.label) ||
     !files["model-reply.json"].equals(readFileSync(requireFile("gpt-history.json"))) ||
     digest(raw)!==meta.replySha256 || digest(input)!==meta.inputSha256 ||
     Object.keys(plan).sort().join()!=="order,reason" || !same(report.model,{...meta,...plan}) ||
     !same(plan.order,report.steps.map(s=>s.ref)) ||
     !same([...plan.order].sort(),[...plans[meta.label].order].sort()))
    throw Error("DeepSeek 输入、提议或记录与试删顺序不一致");
}
