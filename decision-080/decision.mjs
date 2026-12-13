import {createHash} from 'node:crypto';
import {check, ladder, parts, refs, shunts, thresholds} from './circuit.mjs';
// Normalize only recorded numbers and provider input. Evaluations and ranking keep full precision.
export function recordNumber(value) {
  if(!Number.isFinite(value)) throw Error('Non-finite evidence value');
  return Number(value.toFixed(9));
}
export const recordJSON = (value,indent)=>JSON.stringify(value,
  (_,v)=>typeof v==='number'?recordNumber(v):v,indent);
export const hash = data=>createHash('sha256').update(typeof data==='string' || Buffer.isBuffer(data)?data:recordJSON(data)).digest('hex');

export function offline() {
  return [
    {name:'rule/value', propose:async state=>{
      const ranked=shunts.filter(p=>state.available.includes(p.ref)).sort((a,b)=>b.ohms-a.ohms);
      return {ref:ranked[0].ref,reason:'优先试删阻值最大的接地电阻'};
    }},
    {name:'rule/loading', propose:async state=>{
      const weight=p=>p.upstreamOhms/p.ohms;
      const ranked=shunts.filter(p=>state.available.includes(p.ref)).sort((a,b)=>weight(a)-weight(b));
      return {ref:ranked[0].ref,reason:'优先试删上游串联阻值相对较小的支路'};
    }}
  ];
}

// Two independently configured Chat Completions endpoints. Only the fixed exercise is sent.
export function providerConfig(env=process.env) {
  const slots=[
    ["A","OPENAI_API_KEY","https://api.openai.com/v1/chat/completions","gpt-5-mini",/^gpt-[a-z0-9.-]+$/i],
    ["B","DEEPSEEK_API_KEY","https://api.deepseek.com/chat/completions","deepseek-flash",/^deepseek-[a-z0-9.-]+$/i],
  ];
  const config={};
  for(const [slot,key,official,model,pattern] of slots) {
    const prefix="REPRO_"+slot+"_";
    const url=env[prefix+"URL"]?.trim()||official;
    const name=env[prefix+"MODEL"]?.trim()||model;
    if(!pattern.test(name)) throw Error(slot==="A"?"A 仅接受 GPT 模型":"B 仅接受 DeepSeek 模型");
    // Never forward a provider's default key to a separately configured proxy.
    config[prefix+"KEY"]=env[prefix+"KEY"]?.trim() || (url===official?env[key]?.trim():undefined);
    config[prefix+"MODEL"]=name;
    config[prefix+"URL"]=url;
  }
  return config;
}

export function live(settings=process.env, send=fetch) {
  const env=providerConfig(settings);
  const secrets=[env.REPRO_A_KEY,env.REPRO_B_KEY].filter(Boolean);
  const sensitive=value=>secrets.some(key=>value.includes(key));
  const models=['A','B'].map(slot=>{
    const endpoint=env['REPRO_'+slot+'_URL'];
    if(!URL.canParse(endpoint)) throw Error('请在启动工作台前配置 REPRO_'+slot+'_URL、MODEL 和 KEY');
    const url=new URL(endpoint);
    const name=env['REPRO_'+slot+'_MODEL']?.trim(), key=env['REPRO_'+slot+'_KEY'];
    if(url.protocol!=='https:' || url.password || url.username || url.search || url.hash || !key?.trim() ||
       !name || name.length>150 || sensitive(name)) throw Error('模型配置无效 '+slot);
    return {name,propose:async (state,retry)=>{
      const prompt='你是电路精简审查员。只从 available 选择一个尚未试删的接地电阻。保留所有原始超限状态，考虑已删元件的累计影响及整段扫频偏差。仅输出 JSON，字段为 ref 和简短中文 reason。若建议停止，ref 为 null。'+
        (retry?'上次回答格式或位号无效，请重新选择。':'');
      const response=await send(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
        headers:{authorization:'Bearer '+key,'content-type':'application/json'},
        body:JSON.stringify({model:name,...(slot==="B"?{thinking:{type:"disabled"}}:{}),messages:[{role:'system',content:prompt},
          {role:'user',content:recordJSON(state)}],response_format:{type:'json_object'}})});
      if(!response.ok) throw Error('HTTP '+response.status);
      const payload=await response.json();
      if(payload.model && !(slot==="A"?/^gpt-/i:/^deepseek-/i).test(payload.model)) throw Error("Unexpected model family");
      const value=payload.choices?.[0]?.message?.content;
      if(typeof value!=='string'||value.length>2000||sensitive(value)) throw Error('Invalid reply');
      const reply=JSON.parse(value);
      if(typeof reply?.reason==='string' && sensitive(reply.reason)) throw Error('Invalid reply');
      return reply;
    }};
  });
  if(models[0].name.toLowerCase()===models[1].name.toLowerCase()) throw Error('请配置两个不同的模型');
  return models;
}

async function ask(provider,state) {
  let attempts=0;
  while(attempts<2) {
    attempts++;
    try {
      const choice=await provider.propose(structuredClone(state),attempts>1);
      if(!choice || Object.keys(choice).sort().join(',')!=='reason,ref' ||
         !(choice.ref===null || state.available.includes(choice.ref)) ||
         typeof choice.reason!=='string' || !choice.reason.trim() || choice.reason.length>300) continue;
      return {name:provider.name,attempts,ref:choice.ref,reason:choice.reason};
    } catch(error) {
      if(error instanceof SyntaxError) continue;
      // Do not persist transport exceptions containing provider details.
      return {name:provider.name,attempts,error:'request_failed'};
    }
  }
  return {name:provider.name,attempts,error:'invalid_proposal'};
}

export async function decide(providers) {
  if(providers.length!==2 || new Set(providers.map(p=>p.name)).size!==2) throw Error('Two distinct reviewers required');
  const history=[],removed=[],blocked=new Set();
  let stop='exhausted';
  for(let turn=1;turn<=refs.length;turn++) {
    const available=refs.filter(ref=>!removed.includes(ref)&&!blocked.has(ref));
    if(!available.length) break;
    const state={turn,ladder,drive:'ideal VIN, AC 1 V',output:'VOUT',sweep:'1 Hz - 10 kHz, 50 intervals/decade',
      thresholds,baseline:check([]),removed:[...removed],available,feedback:history.map(r=>({chosen:r.chosen,trials:r.trials}))};
    const proposals=await Promise.all(providers.map(p=>ask(p,state)));
    const candidates=[...new Set(proposals.map(p=>p.ref).filter(Boolean))].sort();
    // Compare siblings from exactly the same accepted state. The oracle is run only after the loop.
    const trials=candidates.map(ref=>({ref,...check([...removed,ref])}));
    const rank=t=>Math.max(t.gain.delta/thresholds.gainToleranceDb,t.phase.delta/thresholds.phaseToleranceDeg);
    const chosen=trials.filter(t=>t.accepted).sort((a,b)=>rank(a)-rank(b)||a.ref.localeCompare(b.ref))[0]?.ref??null;
    history.push({turn,inputSha256:hash(state),proposals,trials,chosen});
    if(!trials.length) {
      stop=proposals.some(p=>p.error)?'incomplete':'reviewers_stopped';
      break;
    }
    for(const trial of trials) if(!trial.accepted) blocked.add(trial.ref);
    if(chosen) removed.push(chosen);
  }
  const assessment=check(removed);
  if(!assessment.accepted) throw Error('Invalid reduction');
  return {stop,history,removed:assessment.removed,assessment,retained:parts(removed).length,
    degraded:history.some(row=>row.proposals.some(p=>p.error))};
}

// A shared trial is credited to both proposers, but only simulated once.
// Stops and failures never count as agreements or as successful suggestions.
export function compareReviewers(history) {
  const reviewers=history[0].proposals.map(({name})=>({
    name,proposed:0,passed:0,adopted:0,stopped:0,errors:0,retries:0
  }));
  const totals={agree:0,differ:0,unpaired:0,reviewers};
  for(const {proposals,trials,chosen} of history) {
    const [a,b]=proposals;
    if(!a.ref || !b.ref) totals.unpaired++;
    else if(a.ref===b.ref) totals.agree++;
    else totals.differ++;
    proposals.forEach((p,i)=>{
      const score=reviewers[i];
      score.retries+=p.attempts-1;
      if(p.error) score.errors++;
      else if(p.ref===null) score.stopped++;
      else {
        const trial=trials.find(t=>t.ref===p.ref);
        if(!trial) throw Error('缺少对应的试删结果');
        score.proposed++;
        if(trial.accepted) score.passed++;
        if(p.ref===chosen) score.adopted++;
      }
    });
  }
  return totals;
}
