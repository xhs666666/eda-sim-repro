import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {unzipSync} from "fflate";
import {buildDemo} from "../tools/demo.mjs";

for (const kind of ["dual","phase-guard","series","bandpass","analysis"]) test(kind+" replay uses only pinned evidence and no fetch",async()=>{
  const band=kind==="bandpass"||kind==="analysis", phase=kind==="phase-guard", pair=kind==="series";
  const html=buildDemo(kind);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(html,/<script[^>]*src=|<link[^>]*href=/);
  const text=html.match(/<script id="offline-payload" type="application\/json">([\s\S]+?)<\/script>/)[1];
  const {data}=JSON.parse(text);
  const zip=readFileSync(kind==="analysis"?"evidence/search-0110/series.zip":band?"evidence/mixed-0100/series.zip":pair?"evidence/import-091/series.zip":phase?"evidence/import-090/phase-guard.zip":"evidence/decision-082/dual-rc-review.zip");
  assert.deepEqual(Buffer.from(data["evidence.zip"],"base64"),zip);
  const evidence=unzipSync(zip);
  const project=unzipSync(Buffer.from(data["project.zip"],"base64"));
  assert.equal(Object.keys(project).length,4);
  for(const [key,value] of Object.entries(project)) {
    assert.ok(key.startsWith(band||pair?"trial-3/":phase?"trial-1/":"selected/"));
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
  if(band) {
    assert.equal(nodes["part-count"].textContent,"16 → 11");
    assert.equal(nodes.insight.hidden,kind!=="analysis");
    const projectLink=nodes.download.href;
    nodes["show-reason"].events.click();
    assert.equal(nodes.work.hidden,true);
    assert.match(nodes["impact-kicker"].textContent,/再删 R42/);
    assert.match(nodes["impact-check"].textContent,/10 Hz.*通过变为超差.*-8\.2468 dB.*-6\.5030 dB/);
    assert.equal(nodes["branch-options"].children.length,8);
    assert.equal(nodes["model-list"].children.length,kind==="analysis"?3:0);
    nodes["inspect-net"].children.find(x=>x["data-part"]==="R11").events.click();
    assert.match(nodes["impact-kicker"].textContent,/恢复 R11/);
    assert.match(nodes["impact-evidence"].textContent,/输入电流/);
    assert.equal(nodes.download.href,projectLink);
    nodes["show-work"].events.click();
    assert.equal(nodes.work.hidden,false);
    assert.equal(nodes.stages.children.length,4);
    assert.equal(nodes.stages.children[0].className,"high");
    assert.equal(nodes["band-peak"].textContent,"92.612 Hz");
    assert.match(nodes["matrix-result"].textContent,/301 点/);
    assert.equal(nodes["band-width"].textContent,"497.43 Hz");
    nodes["edge-peak"].onclick();
    assert.match(nodes.cursor.textContent,/92.6119 Hz/);
    nodes.pin.events.click();
    assert.equal(nodes.pin["aria-pressed"],"true");
    nodes["jump-test"].events.click();
    assert.equal(nodes["read-hz"].textContent,"1,000 Hz");
    assert.match(nodes.pin.title,/1,000 Hz/);
    nodes["show-phase"].events.click();
    assert.equal(nodes["read-hz"].textContent,"1,000 Hz");
    assert.equal(nodes["read-diff-label"].textContent,"相位差");
    nodes.pin.events.click();
    assert.equal(nodes.pin["aria-pressed"],"false");
    nodes["show-phase"].events.click();
    assert.match(nodes["graph-note"].textContent,/0.0966°/);
    nodes["version-trial"].events.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes["part-count"].textContent,"16 → 13");
    assert.equal(nodes["band-width"].textContent,"497.76 Hz");
    assert.match(nodes["impact-kicker"].textContent,/再删 R42.*12 件/);
    assert.match(nodes["graph-note"].textContent,/0.0218°/);
    assert.equal(requests,0);
    return;
  }
  if(pair) {
    const {compact}=JSON.parse(text);
    const compactZip=readFileSync("evidence/import-091/compact.zip");
    assert.deepEqual(Buffer.from(compact.data["evidence.zip"],"base64"),compactZip);
    const compactFiles=unzipSync(compactZip);
    const compactProject=unzipSync(Buffer.from(compact.data["project.zip"],"base64"));
    assert.equal(Object.keys(compactProject).length,4);
    for(const [name,bytes] of Object.entries(compactProject)) assert.deepEqual(bytes,compactFiles[name]);
    assert.match(nodes["version-note"].textContent,/54.6%/);
    assert.equal(nodes["choice-rows"].children.length,3);
    assert.equal(nodes["part-count"].textContent,"14 → 10");
    assert.match(nodes["graph-note"].textContent,/0.1092°/);
    const projectURL=nodes.download.href, evidenceURL=nodes["evidence-link"].href;
    nodes["version-trial"].events.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes["part-count"].textContent,"14 → 11");
    assert.match(nodes["graph-note"].textContent,/0.0424°/);
    assert.notEqual(nodes.download.href,projectURL);
    assert.notEqual(nodes["evidence-link"].href,evidenceURL);
    assert.equal(nodes["candidate-csv"].download,"trial-3-waveform.csv");
    assert.equal(nodes["minimum-action"].hidden,true);
    nodes["version-min"].events.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes.download.href,projectURL);
    assert.equal(nodes["evidence-link"].href,evidenceURL);
    assert.equal(nodes["candidate-csv"].download,"trial-1-waveform.csv");
    assert.match(nodes["graph-note"].textContent,/0.1092°/);
    assert.equal(requests,0);
    return;
  }
  if(phase) {
    assert.match(nodes["graph-note"].textContent,/保留版.*R12/);
    assert.equal(nodes["screen-rows"].children.length,2);
    await nodes.network.children.find(c=>c["data-part"]==="R30").events.click();
    assert.match(nodes["graph-note"].textContent,/拒绝.*0.2851°.*超过容差/);
    assert.equal(nodes["read-diff"].dataset.over,"true");
    assert.match(nodes["read-diff-label"].textContent,/相位差.*超差/);
    assert.match(nodes["cursor-position"]["aria-valuetext"],/当前频点超出容差/);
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
  assert.equal(nodes["read-diff"].dataset.over,"false");
  await nodes["restore-network"].events.click();
  assert.match(nodes["graph-note"].textContent,/保留版.*R31/);
  nodes.present.events.click();
  assert.equal(nodes.rail.hidden,true);
  assert.equal(nodes.schematic.hidden,true);
  assert.equal(requests,0);
});
