import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {unzipSync} from "fflate";
import {buildDemo} from "./demo.mjs";

for (const kind of ["dual","phase-guard"]) test(kind+" replay uses only pinned evidence and no fetch",async()=>{
  const phase=kind==="phase-guard";
  const html=buildDemo(kind);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/<script[^>]*src=|<link[^>]*href=/);
  const text=html.match(/<script id="offline-payload" type="application\/json">([\s\S]+?)<\/script>/)[1];
  const {data}=JSON.parse(text);
  const zip=readFileSync(phase?"evidence/import-090/phase-guard.zip":"evidence/decision-082/dual-rc-review.zip");
  assert.deepEqual(Buffer.from(data["evidence.zip"],"base64"),zip);
  const evidence=unzipSync(zip);
  const project=unzipSync(Buffer.from(data["project.zip"],"base64"));
  assert.equal(Object.keys(project).length,4);
  for(const [key,value] of Object.entries(project)) {
    assert.ok(key.startsWith(phase?"trial-1/":"selected/"));
    assert.deepEqual(value,evidence[key]);
  }
  for (const key of Object.keys(evidence).filter(k=>k==="result.json"||k.endsWith("-waveform.csv")))
    assert.equal(data[key],Buffer.from(evidence[key]).toString());
  const el=()=>({classList:{toggle(){}},dataset:{},events:{},children:[],querySelector(tag){return tag==="details"?{}:null},
    setAttribute(k,v){this[k]=v},addEventListener(k,fn){this.events[k]=fn},
    append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items}});
  const nodes=Object.fromEntries(Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>[m[1],el()]));
  nodes["offline-payload"].textContent=text;
  nodes.configuration.elements={caseId:el()};
  let requests=0;
  const ctx={document:{getElementById:id=>nodes[id],createElement:el,createElementNS:el,querySelectorAll:()=>[]},
    ResizeObserver:class {observe(){}},requestAnimationFrame:()=>1,
    fetch(){requests++;throw Error("Unexpected network access")},Blob,atob,URL,Uint8Array};
  runInNewContext(html.match(/<script type="module">([\s\S]+?)<\/script>/)[1],ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.rail.hidden,true);
  assert.equal(nodes.present["aria-pressed"],"true");
  assert.equal(nodes.chart.hidden,false);
  assert.equal(nodes.schematic.hidden,false);
  if(phase) {
    assert.match(nodes["graph-note"].textContent,/保留版.*R12/);
    assert.equal(nodes["screen-rows"].children.length,2);
    await nodes.network.children.find(c=>c["data-part"]==="R30").events.click();
    assert.match(nodes["graph-note"].textContent,/拒绝.*0.2851°.*超过容差/);
    assert.equal(nodes["candidate-csv"].download,"trial-2-waveform.csv");
    assert.equal(nodes["screen-rows"].children.length,1);
    assert.equal(requests,0);
    return;
  }
  assert.match(nodes["graph-note"].textContent,/保留版.*0.1092°/);
  const branch=()=>nodes.network.children.find(child=>child["data-part"]==="R41");
  await branch().events.click();
  assert.match(nodes["graph-note"].textContent,/第5轮.*0.2067°/);
  assert.equal(nodes["candidate-csv"].download,"trial-9-waveform.csv");
  await branch().events.click();
  assert.match(nodes["graph-note"].textContent,/第4轮.*0.1376°/);
  await nodes["restore-network"].events.click();
  assert.match(nodes["graph-note"].textContent,/保留版.*R31/);
  nodes.present.events.click();
  assert.equal(nodes.rail.hidden,true);
  assert.equal(nodes.schematic.hidden,true);
  assert.equal(requests,0);
});
