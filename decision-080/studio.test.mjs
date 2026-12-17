import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {unzipSync} from 'fflate';
import {handle} from '../studio.mjs';
import {verifyHandoff,buildEvidenceManifest} from '../verify-handoff.mjs';
import {readbackTargets} from '../src/eda-targets.mjs';

const host='127.0.0.1:'+(process.env.REPRO_STUDIO_PORT??4317);
const sample={caseId:'decision-080'};
async function request(url,input,origin) {
  const req=Readable.from(input?[JSON.stringify(input)]:[]);
  req.method=input?'POST':'GET';
  req.headers={host,origin,'content-type':'application/json'};
  req.url=url;
  const res={writeHead(status){this.status=status},end(data){this.data=data}};
  await handle(req,res);
  return res;
}

test('dual mode rejects imported projects, custom settings and unconfirmed network requests',async()=>{
  for(const extra of [{strategy:'model'},{project:'foo.cir'},{hz:50},{order:'R11'},{strategy:'dual-model',project:'x'}])
    assert.equal((await request('/api/run',{...sample,...extra})).status,422);
  for(const origin of [undefined,'http://example.invalid'])
    assert.equal((await request('/api/run',{...sample,strategy:'dual-model'},origin)).status,403);
});

async function exerciseUI(report,files) {
  const file=path=>readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
  const el=()=>({hidden:false,classList:{toggle(){}},events:{},dataset:{},setAttribute(k,v){this[k]=v},append(...items){this.children=items},
    replaceChildren(...items){this.items=items},addEventListener(k,fn){this.events[k]=fn}});
  const nodes=Object.fromEntries(Array.from(file('index.html').matchAll(/\bid="([^"]+)"/g),m=>[m[1],el()]));
  const form=nodes.configuration;
  form.elements=Object.fromEntries(['source','caseId','project','minDb','audit','autoMinimum'].map(k=>[k,el()]));
  form.elements.source.value='sample';
  form.elements.caseId.value=sample.caseId;
  form.requestSubmit=()=>{};
  const payloads=[];
  const ctx={document:{getElementById:id=>nodes[id],createElement:el,createElementNS:el,querySelectorAll:()=>[]},
    ResizeObserver:class {observe(){}},requestAnimationFrame:()=>1,confirm:()=>false,
    FormData:class {constructor(){return Object.entries(form.elements).map(([k,v])=>[k,v.value])}},
    fetch:async(url,options)=>{
      if(options) payloads.push(JSON.parse(options.body));
      return {ok:true,json:async()=>report,text:async()=>Buffer.from(files[url.split('/').pop()]).toString()};
    }};
  runInNewContext(file('studio.js'),ctx);
  const submit=submitter=>form.events.submit({preventDefault(){},submitter});
  assert.ok(nodes['model-control'].hidden && nodes['passive-settings'].disabled && !nodes['dual-control'].hidden);
  assert.ok(nodes["auto-option"].hidden && form.elements.autoMinimum.disabled);
  await submit(nodes['run-dual']);
  assert.equal(payloads.length,0);
  await submit(nodes.run);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(payloads,[sample]);
  assert.equal(nodes['part-count'].textContent,'14 → 10');
  assert.equal(nodes.steps.items.length,13);
  assert.match(nodes['graph-note'].textContent,/保留版.*R31/);
  assert.equal(nodes['score-rows'].items.length,2);
  assert.match(nodes['score-note'].textContent,/8 轮.*4 轮.*4 轮.*12 次/);
  assert.equal(nodes['run-dual'].disabled,true);
  nodes['show-circuit'].events.click();
  assert.equal(nodes.chart.hidden,true);
  assert.match(nodes.network['aria-label'],/断开 R11、R12、R21、R31。/);
  await nodes.steps.items[0].events.click();
  assert.match(nodes.network['aria-label'],/均连接/);
  await nodes.steps.items[9].events.click();
  assert.match(nodes.network['aria-label'],/R31、R41。/);
  nodes['show-phase'].events.click();
  assert.equal(nodes.chart.hidden,false);
  assert.equal(nodes.schematic.hidden,true);
  assert.equal(nodes['model-turns'].items.length,8);
  assert.equal(nodes['checks-rows'].items.length,2);
  assert.match(nodes['result-notice'].textContent,/256.*32.*10.*3/);
  assert.match(nodes['graph-note'].textContent,/201 点/);
  assert.equal(nodes['turn-compare'].hidden,false);
  const [before,after]=nodes['turn-options'].items;
  assert.match(before.children[0].textContent,/第4轮.*R41/);
  assert.match(after.children[0].textContent,/第5轮.*R41/);
  await before.events.click();
  assert.match(nodes['graph-note'].textContent,/0.1376°/);
  await after.events.click();
  assert.match(nodes['graph-note'].textContent,/已拒绝.*0.2067°/);
  assert.match(nodes.cursor.textContent,/120.2264.*0.2067°/);
  assert.equal(nodes['show-phase']['aria-pressed'],'true');
  nodes['jump-secondary'].events.click();
  assert.match(nodes.cursor.textContent,/100 Hz.*-4.9186.*-4.8708/);
  assert.match(nodes['limit-label'].textContent,/-4.88/);
  nodes['jump-test'].events.click();
  assert.match(nodes['limit-label'].textContent,/-30/);
  nodes['show-phase'].events.click();
  nodes['jump-peak'].events.click();
  assert.match(nodes.cursor.textContent,/0.2067°/);
  await nodes.steps.items[0].events.click();
  assert.equal(nodes['show-phase'].hidden,true);
  assert.equal(nodes['show-gain']['aria-pressed'],'true');
  await nodes.steps.items.at(-1).events.click();
  assert.match(nodes['candidate-csv'].href,/trial-12-waveform/);
  form.elements.source.value='import';
  form.events.change();
  assert.ok(nodes['dual-control'].hidden && !nodes['passive-settings'].disabled);
}

test('offline Studio exports a replayable project pair and detects tampering even after rehashing',async t=>{
  const res=await request('/api/run',sample);
  assert.equal(res.status,200,String(res.data));
  const report=JSON.parse(res.data);
  t.after(()=>rmSync(new URL('../runs/studio/'+report.id,import.meta.url),{recursive:true,force:true}));
  assert.equal(report.mode,'offline');
  assert.deepEqual(readbackTargets(report).map(([name])=>name),['original','selected']);
  const url='/api/results/'+report.id+'/';
  const files=unzipSync((await request(url+'evidence.zip')).data);
  const selected=unzipSync((await request(url+'project.zip')).data);
  for(const key of ['selected/selected.eprj3','selected/sch/Schematic1/P1.esch2'])
    assert.deepEqual(selected[key],files[key]);
  assert.equal((await request(url+'trial-12-waveform.csv')).data.toString().trim().split('\n').length,202);
  const phaseRows=Buffer.from(files['trial-9-waveform.csv']).toString().trim().split('\n');
  assert.equal(phaseRows[0],'frequency_hz,gain_db,phase_deg');
  assert.equal(phaseRows.length,202);
  await exerciseUI(report,files);
  const dir=mkdtempSync(join(tmpdir(),'dual-zip-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const [name,bytes] of Object.entries(files)) {
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,bytes);
  }
  // Exercise the real CLI entrypoint, including module initialization.
  const cli=fileURLToPath(new URL('../verify-handoff.mjs',import.meta.url));
  const result=JSON.parse(execFileSync(process.execPath,[cli,dir],{encoding:'utf8',timeout:120000}));
  assert.deepEqual(result.pinsChecked,[30,22]);
  assert.equal(result.branchesChecked,13);
  assert.equal(result.gap,0);
  assert.equal(result.manifestFilesVerified,Object.keys(files).length-1);
  delete files['manifest.json'];
  for(const [name,change,reason] of [
    ['result.json',s=>s.replace('"adopted": 4','"adopted": 3'),/证据不一致/],
    ['trial-9-waveform.csv',s=>s.replace(/(\n1,[^,]+,)[^\n]+/,(_,prefix)=>prefix+"99.1"),/证据不一致/],
    ['trial-12-waveform.csv',s=>s+' ',/证据不一致/],
    ['selected/sch/Schematic1/P1.esch2',s=>s.replaceAll('22000','23000'),/原理图|回读/],
    ['eda-check.json',s=>s.replace(/"maxDb": [^,]+,/,'"maxDb": 9,'),/ngspice/],
  ]) {
    const bad=Buffer.from(change(Buffer.from(files[name]).toString()));
    assert.notDeepEqual(new Uint8Array(bad),files[name]);
    writeFileSync(join(dir,name),bad);
    writeFileSync(join(dir,'manifest.json'),buildEvidenceManifest({...files,[name]:bad}));
    await assert.rejects(()=>verifyHandoff(dir),reason);
    writeFileSync(join(dir,name),files[name]);
  }
});

for (const [version,filename] of [['080','dual-rc'],['081','dual-rc-phase']])
test('legacy '+version+' evidence still verifies offline',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dual-legacy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const files=unzipSync(readFileSync(new URL('../evidence/decision-'+version+'/'+filename+'.zip',import.meta.url)));
  for(const [name,bytes] of Object.entries(files)){
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,bytes);
  }
  const verified=await verifyHandoff(dir);
  assert.equal(verified.decisionVerified,true);
  assert.equal(verified.retained,10);
});

test('configuration check does not expose the models, URLs or keys',async()=>{
  const response=await request('/api/dual-status');
  assert.equal(response.status,200);
  assert.match(response.data.toString(),/^\{"configured":(true|false)\}$/);
});
