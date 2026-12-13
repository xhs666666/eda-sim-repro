import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {check,solve,refs,wrap,audit} from './circuit.mjs';
import {offline,decide,live,hash,recordNumber} from './decision.mjs';
import {run,verify} from './cli.mjs';
const choice=ref=>({ref,reason:'trial'});
function folder(t) {
  const root=mkdtempSync(join(tmpdir(),'decide-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return join(root,'out');
}
test('same single-frequency failure can lose another required failure',()=>{
  const r=check(['R22']);
  assert.ok(r.tests[1].failed && !r.tests[1].changed);
  assert.deepEqual(r.reasons,['100 Hz 判定变化']);
  assert.equal(check(['R41']).accepted,true);
  assert.equal(check(['R21','R31']).accepted,true);
  assert.equal(check(['R21','R31','R41']).accepted,false);
  assert.throws(()=>solve(['R1']));
  assert.throws(()=>solve(['R11','R11']));
  assert.equal(wrap(359),-1);
  assert.deepEqual(solve(['R11','R12']),solve([]));
});
test('two rules compare siblings against one original, then independently enumerate',async()=>{
  const r=await decide(offline());
  assert.deepEqual(r.removed,['R11','R12','R21','R31']);
  assert.equal(r.history[0].chosen,'R11');
  assert.equal(r.history[0].trials.length,2);
  assert.deepEqual(r.history[0].trials[1].removed,['R41']);
  const a=audit();
  assert.deepEqual([a.total,a.feasible,a.minimum,a.best.length],[256,32,10,3]);
  assert.ok(a.rows.some(t=>t.accepted&&t.removed.join()===r.removed.join()));
});
test('duplicate votes cost one trial; rejected branch is fed back and cannot be replayed',async()=>{
  const r=await decide(['A','B'].map(name=>({name,propose:async(s,retry)=>{
    if(s.turn===1) return choice('R22');
    if(s.turn===2) {
      assert.equal(s.feedback[0].trials[0].accepted,false);
      assert.ok(!s.available.includes('R22'));
      return choice(retry?'R12':'R22');
    }
    return choice(null);
  }})));
  assert.equal(r.history[0].trials.length,1);
  assert.equal(r.history[1].proposals[0].attempts,2);
  assert.equal(r.stop,'reviewers_stopped');
  assert.deepEqual(r.removed,['R12']);
});
test('malformed and unavailable reviewers do not become positive decisions',async t=>{
  const dir=folder(t);
  const r=await run('live',dir,[{name:'x',propose:async()=>choice('R1')},
    {name:'y',propose:async()=>{throw Error('sensitive debug detail')}}]);
  assert.equal(r.stop,'incomplete');
  assert.equal(r.degraded,true);
  assert.equal(r.attempts,0);
  assert.ok(!readFileSync(join(dir,'result.json'),'utf8').includes('sensitive'));
  assert.ok((await verify(dir)).decisionVerified);
});
test('network adapters use separate credentials, share identical input and allow offline replay',async t=>{
  const env={},inputs=[],digests=[];
  for(const slot of ['A','B']) {
    env['REPRO_'+slot+'_URL']='https://'+slot+'.invalid/chat/completions';
    env['REPRO_'+slot+'_KEY']='secret-'+slot;
    env['REPRO_'+slot+'_MODEL']=(slot==='A'?'gpt-':'deepseek-')+slot;
  }
  const providers=live(env,async(url,options)=>{
    const body=JSON.parse(options.body);
    const slot=body.model.slice(-1);
    assert.equal(url.hostname,slot.toLowerCase()+'.invalid');
    assert.equal(options.headers.authorization,'Bearer secret-'+slot);
    const s=JSON.parse(body.messages[1].content);
    inputs.push(s);
    digests.push(hash(body.messages[1].content));
    const ref=s.turn===1?(slot==='A'?'R22':'R11'):null;
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(choice(ref))}}]})};
  });
  const dir=folder(t), r=await run('live',dir,providers);
  assert.equal(r.degraded,false);
  assert.deepEqual(r.removed,['R11']);
  assert.deepEqual(inputs[0],inputs[1]);
  const report=JSON.parse(readFileSync(join(dir,'result.json')));
  assert.deepEqual(digests,report.history.flatMap(row=>[row.inputSha256,row.inputSha256]));
  assert.equal(inputs[2].feedback[0].chosen,'R11');
  assert.ok(!readFileSync(join(dir,'result.json'),'utf8').includes('secret-'));
  assert.ok((await verify(dir)).decisionVerified);
  assert.throws(()=>live({...env,REPRO_B_MODEL:env.REPRO_A_MODEL}));
  assert.throws(()=>live({...env,REPRO_B_URL:'http://invalid'}));
});
test('failed single provider is marked even if the other recommendation succeeds',async t=>{
  const dir=folder(t);
  const r=await run('live',dir,[{name:'x',propose:async()=>{throw Error()}},
    {name:'y',propose:async s=>choice(s.turn===1?'R12':null)}]);
  assert.ok(r.degraded);
  assert.deepEqual(r.removed,['R12']);
  assert.ok((await verify(dir)).decisionVerified);
});
test('do not overwrite old evidence, reject tampered output and incomplete EDA runs',async t=>{
  const dir=folder(t);
  await run('offline',dir);
  await assert.rejects(()=>run('offline',dir));
  assert.ok((await verify(dir)).decisionVerified);
  for(const file of ['result.json','manifest.json','comparison.csv','audit.json','selected.cir']) {
    const p=join(dir,file),original=readFileSync(p,'utf8');
    writeFileSync(p,file==='manifest.json'?original.replace('audit.json','absent.json'):original+' ');
    await assert.rejects(()=>verify(dir));
    writeFileSync(p,original);
  }
  rmSync(join(dir,'eda-check.json'));
  await assert.rejects(()=>verify(dir));
});

test('round-off does not change recorded inputs, but meaningful changes do',()=>{
  const a=0.07465420945753243,b=0.07465420945753287;
  assert.equal(recordNumber(a),recordNumber(b));
  assert.equal(hash({delta:a}),hash({delta:b}));
  assert.notEqual(hash({delta:a}),hash({delta:a+1e-7}));
  assert.throws(()=>recordNumber(NaN));
});

test('shared-state comparison separates repeated, unselected, stopped and failed suggestions',async()=>{
  const {compareReviewers}=await import('./decision.mjs');
  const local=compareReviewers((await decide(offline())).history);
  assert.deepEqual([local.agree,local.differ,local.unpaired],[4,4,0]);
  assert.deepEqual(local.reviewers.map(r=>[r.proposed,r.passed,r.adopted]),[[8,4,0],[8,4,4]]);
  const mixed=await decide([
    {name:'x',propose:async(s,retry)=>s.turn===1?choice(retry?'R11':'invalid'):choice(null)},
    {name:'y',propose:async s=>{if(s.turn===1)return choice('R11'); throw Error()}}
  ]);
  const result=compareReviewers(mixed.history);
  assert.deepEqual([result.agree,result.differ,result.unpaired],[1,0,1]);
  assert.deepEqual(result.reviewers.map(r=>[r.adopted,r.stopped,r.errors,r.retries]),[[1,1,0,1],[1,0,1,0]]);
  assert.equal(mixed.history[0].trials.length,1);
});

test('escaped credentials from either endpoint never become proposal reasons',async()=>{
  const env={REPRO_A_URL:'https://a.invalid',REPRO_A_MODEL:'gpt-alpha',REPRO_A_KEY:'key-1',
    REPRO_B_URL:'https://b.invalid',REPRO_B_MODEL:'deepseek-beta',REPRO_B_KEY:'key-2'};
  const reviewers=live(env,async()=>({ok:true,json:async()=>({
    choices:[{message:{content:'{"ref":null,"reason":"key-\\u0032"}'}}]
  })}));
  const r=await decide(reviewers);
  assert.equal(r.stop,'incomplete');
  assert.ok(!JSON.stringify(r).includes('key-2'));
});

test("GPT and DeepSeek use separate official defaults and reject unexpected routes or model families",async()=>{
  const env={OPENAI_API_KEY:"fake-openai",DEEPSEEK_API_KEY:"fake-deepseek"};
  const calls=[];
  const agents=live(env,async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push([url.href,opts.headers.authorization,body.model,body.thinking]);
    return {ok:true,json:async()=>({model:body.model,choices:[{message:{content:JSON.stringify(choice(null))}}]})};
  });
  assert.equal((await decide(agents)).degraded,false);
  assert.deepEqual(calls,[
    ["https://api.openai.com/v1/chat/completions","Bearer fake-openai","gpt-5-mini",undefined],
    ["https://api.deepseek.com/chat/completions","Bearer fake-deepseek","deepseek-flash",{type:"disabled"}]
  ]);
  for(const patch of [{REPRO_A_MODEL:"other"},{REPRO_B_MODEL:"gpt-5"},{REPRO_B_URL:"https://other.invalid"},{OPENAI_API_KEY:""}])
    assert.throws(()=>live({...env,...patch}));
  const wrong=live(env,async()=>({ok:true,json:async()=>({model:"other",choices:[{message:{content:JSON.stringify(choice(null))}}]})}));
  assert.equal((await decide(wrong)).stop,"incomplete");
});
