// Both regressors see only measured masks. A yielded batch is evaluated once,
// even when both learners propose the same mask. No oracle passed to the learner.
const bits = mask => mask.toString(2).split("1").length-1;
export const deleted = (refs,mask) => refs.filter((_,i)=>mask & (1<<i));
const round = x => Number(x.toFixed(9));
const ratio = (v,max) => max ? v/max : v ? Infinity : 0;
function risk(row,m) {
  const peak=Math.max(ratio(row.maxDeviationDb,m.toleranceDb),ratio(row.phase.delta,m.phaseToleranceDeg));
  // Saturate severe failures. A changed acceptance test must also penalize a proposal.
  return round(Math.min(10,Math.max(peak,row.feasible?0:1.25)));
}

// Dual ridge regression. For binary features, the inner product counts common
// deleted branches. The second kernel adds a feature for every interacting pair.
function fit(observations,pairs) {
  const kernel=(a,b)=>{
    const n=bits(a & b);
    return pairs ? n+n*(n-1)/2 : n;
  };
  const rows=[...observations.keys()];
  const matrix=rows.map((a,i)=>[...rows.map((b,j)=>kernel(a,b)+(i===j?0.001:0)),observations.get(a).risk]);
  // Positive definite Gram matrix with diagonal regularization.
  for(let i=0;i<rows.length;i++) {
    const pivot=matrix[i][i];
    for(let k=i;k<=rows.length;k++) matrix[i][k]/=pivot;
    for(let j=0;j<rows.length;j++) if(i!==j) {
      const coeff=matrix[j][i];
      for(let k=i;k<=rows.length;k++) matrix[j][k]-=coeff*matrix[i][k];
    }
  }
  return mask=>round(Math.max(0,rows.reduce((sum,key,i)=>sum+matrix[i].at(-1)*kernel(key,mask),0)));
}

export function* search(refs,m) {
  if(refs.length>8 || new Set(refs).size!==refs.length || m.phaseToleranceDeg===undefined)
    throw Error("支路或幅相条件无效");
  const masks=Array.from({length:2**refs.length-1},(_,i)=>i+1);
  const singles=masks.filter(x=>bits(x)===1);
  const observed=new Map();
  const models=["greedy","linear","pairwise"].map(id=>({id,seen:new Map(),rounds:[],best:0}));
  function collect(request,results) {
    if(results?.length!==request.length) throw Error("试删结果不完整");
    request.forEach((mask,i)=>{
      const row=results[i];
      if(row?.removed?.join()!==deleted(refs,mask).join() || typeof row.feasible!=="boolean" ||
         ![row.maxDeviationDb,row.phase?.delta].every(x=>Number.isFinite(x)&&x>=0))
        throw Error("试删结果与提议不符");
      observed.set(mask,{risk:risk(row,m),feasible:row.feasible});
    });
  }
  function record(model,mask) {
    const result=observed.get(mask);
    model.seen.set(mask,result);
    if(result.feasible && (bits(mask)>bits(model.best) ||
      bits(mask)===bits(model.best) && result.risk<model.seen.get(model.best).risk)) model.best=mask;
    return result;
  }
  if(singles.length) collect(singles,yield singles);
  for(const model of models) for(const mask of singles) record(model,mask);
  for(let round=1;round<=3;round++) {
    const proposals=[];
    for(const model of models) {
      if(model.id==="greedy") {
        // Baseline: combine individually valid shunts, then drop the riskiest
        // member after each rejection. No fitted weights.
        const eligible=singles.filter(mask=>model.seen.get(mask).feasible)
          .sort((a,b)=>model.seen.get(a).risk-model.seen.get(b).risk||a-b);
        const count=eligible.length-round+1;
        if(count>Math.max(1,bits(model.best))) {
          const mask=eligible.slice(0,count).reduce((a,b)=>a|b,0);
          proposals.push({model,mask,score:null});
        }
        continue;
      }
      const predict=fit(model.seen,model.id==="pairwise");
      const options=masks.filter(mask=>!model.seen.has(mask) && bits(mask)>bits(model.best))
        .map(mask=>({mask,score:predict(mask)}));
      const safe=options.filter(o=>o.score<=1);
      const pick=(safe.length?safe:options).sort((a,b)=>
        (safe.length?bits(b.mask)-bits(a.mask):0)||a.score-b.score||a.mask-b.mask)[0];
      if(pick) proposals.push({model,...pick});
    }
    if(!proposals.length) break;
    const request=[...new Set(proposals.map(p=>p.mask))].filter(mask=>!observed.has(mask));
    if(request.length) collect(request,yield request);
    for(const {model,mask,score} of proposals) {
      const actual=record(model,mask);
      model.rounds.push({round,removed:deleted(refs,mask),score,...actual});
    }
  }
  return {format:"rc-search/1",unique:observed.size,singles:singles.length,
    models:models.map(({id,rounds,seen,best})=>({id,rounds,queries:seen.size,removed:deleted(refs,best)}))};
}

// Replay a historical audit in exactly the same reveal order as a new run.
export function analyze(minimum,accepted,recompute=true) {
  const {refs,measurement:m,subsets,total,feasible}=minimum;
  if(total!==2**refs.length || subsets.length!==total || !subsets[0].feasible ||
     subsets.some((row,i)=>row.removed.join()!==deleted(refs,i).join()) ||
     feasible!==subsets.filter(s=>s.feasible).length) throw Error("组合复验记录不完整");
  let result=minimum.strategy;
  if(recompute) {
    const engine=search(refs,m);
    let step=engine.next();
    while(!step.done) step=engine.next(step.value.map(mask=>subsets[mask]));
    result=step.value;
    if(minimum.strategy && JSON.stringify(minimum.strategy)!==JSON.stringify(result))
      throw Error("提议记录与逐轮回放不一致");
  }
  const base=subsets.findIndex(row=>row.removed.join()===[...accepted].sort().join());
  if(!subsets[base]?.feasible) throw Error("当前工程未通过组合复验");
  const branches=refs.map((ref,i)=>{
    const flag=1<<i;
    const without=subsets.filter((s,j)=>(j&flag)&&s.feasible).length;
    const flips=subsets.filter((s,j)=>(j&flag)&&s.feasible!==subsets[j^flag].feasible).length;
    return {ref,without,flips,kind:!without?"required":flips?"conditional":"free"};
  });
  return {base,branches,search:result};
}
