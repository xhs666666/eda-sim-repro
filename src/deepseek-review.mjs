import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {loadTrial} from "../gpt-archive.mjs";
import {reduceProject} from "./reduce.mjs";
import {verifyHandoff} from "../verify-handoff.mjs";

const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const model="deepseek-flash";
export async function reviewSample(label,dir,secret,send=fetch) {
  const {files,benchmark,plans}=loadTrial();
  const row=benchmark.results.find(item=>item.label===label);
  if(!row || !secret?.trim()) throw Error("请先在本机配置 DeepSeek");
  const source=files["model-input.txt"].toString();
  const exercise=JSON.parse(source.slice(source.indexOf("["))).find(item=>item.label===label);
  const messages=[
    {role:"system",content:"理想交流电压源固定输入，基线已超限。目标是保留原超限，整段扫频在容差内。按题目给出试删顺序，程序会重新仿真。仅输出 JSON 对象，order 为位号字符串数组，reason 为简短中文理由。"},
    {role:"user",content:JSON.stringify(exercise)}
  ];
  // One request, no redirects, no automatic retries and no user inputs.
  let payload,raw,plan;
  try {
    const response=await send("https://api.deepseek.com/chat/completions",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(45000),
      headers:{authorization:"Bearer "+secret,"content-type":"application/json"},
      body:JSON.stringify({model,messages,thinking:{type:"disabled"},response_format:{type:"json_object"}})
    });
    if(!response.ok) throw Error();
    payload=await response.json();
    raw=payload.choices[0].message.content;
    if(!/^deepseek-[a-z0-9.-]{1,75}$/i.test(payload.model) || payload.model.includes(secret) ||
       typeof raw!=="string" || raw.length>2400 || raw.includes(secret)) throw Error();
    plan=JSON.parse(raw);
    if(Object.keys(plan).sort().join()!=="order,reason" || !Array.isArray(plan.order) ||
       typeof plan.reason!=="string" || !plan.reason.trim() || plan.reason.length>400 ||
       plan.reason.includes(secret) || plan.order.length!==plans[label].order.length ||
       [...plan.order].sort().join()!==[...plans[label].order].sort().join() ||
       !plan.order.every(ref=>typeof ref==="string" && /^R[1-9]$/.test(ref))) throw Error();
  } catch {
    throw Error("DeepSeek 请求失败或回复不完整。请检查网络、授权和可用额度。本轮未自动重试。");
  }
  const input=JSON.stringify(messages,null,2)+"\n";
  const identity={provider:"DeepSeek",name:payload.model,requested:model,label,mode:"deepseek-live",liveCalls:1,
    inputSha256:sha(input),replySha256:sha(raw)};
  const report=await reduceProject({caseId:row.id},dir,async()=>{
    writeFileSync(join(dir,"model-input.txt"),input);
    writeFileSync(join(dir,"model-reply.json"),raw);
    writeFileSync(join(dir,"model.json"),JSON.stringify(identity,null,2)+"\n");
    writeFileSync(join(dir,"gpt-history.json"),files["model-reply.json"]);
    return {...identity,...plan};
  });
  if(!(await verifyHandoff(dir)).verified) throw Error("DeepSeek 提议生成的工程未通过交接复验");
  return {...report,historical:plans[label]};
}
