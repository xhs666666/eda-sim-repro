import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {buildCircuit,solveAC} from '../repro.mjs';
import {transferPoints} from '../src/native-wave.mjs';
import {passiveValue} from '../src/project-source.mjs';
import {ladder,deck,solve,wrap,parts,refs} from './circuit.mjs';
import {hash} from './decision.mjs';

const spec={core:{input:'VIN',output:'VOUT',inputRef:'J1',outputRef:'J2'},ladder};
const targets=result=>[['original',[]],['selected',result.removed]];

async function simulateBranches(result,full=false) {
  const checked=[];
  const branches=full ? Array.from({length:2**refs.length},(_,mask)=>refs.filter((_,i)=>mask&(1<<i)))
    : [[],...result.history.flatMap(row=>row.trials.map(t=>t.removed)),result.removed];
  const unique=new Map(branches.map(branch=>[branch.join(','),branch]));
  for (const removed of unique.values()) {
    const waveform=transferPoints(await solveAC(deck(removed)),spec.core);
    const expected=solve(removed);
    if(waveform.length!==expected.length) throw Error('Incomplete ngspice sweep');
    let maxDb=0,maxDeg=0;
    waveform.forEach(({frequencyHz,gainDb,phaseDeg},i)=>{
      const p=expected[i];
      if(![frequencyHz,gainDb,phaseDeg].every(Number.isFinite)||Math.abs(frequencyHz/p.hz-1)>1e-8)
        throw Error('ngspice frequency mismatch');
      maxDb=Math.max(maxDb,Math.abs(gainDb-p.magDb));
      maxDeg=Math.max(maxDeg,Math.abs(wrap(phaseDeg-p.phase)));
    });
    if(maxDb>1e-6||maxDeg>1e-5) throw Error('AC solver disagreement for '+removed.join(','));
    checked.push({removed,maxDb,maxDeg});
  }
  return checked;
}

export async function crossCheck(dir,result) {
  const checked=await simulateBranches(result);
  const projects=[];
  for (const [name,removed] of targets(result)) {
    const receipt=buildCircuit(spec,dir,name,removed);
    if (receipt.pinCount!==2*(14-removed.length)+2 || receipt.parts.length!==14-removed.length)
      throw Error('Project inventory mismatch');
    projects.push({name,removed,project:receipt.project,schematicSha256:receipt.schematicSha256,
      projectSha256:hash(readFileSync(join(dir,receipt.project))),pins:receipt.pinCount});
  }
  writeFileSync(join(dir,'eda-check.json'),JSON.stringify({checked,projects},null,2)+'\n');
}

// Read the actual schematics and compare every pin and value with the fixed exercise.
// The independent simulator only sees locally regenerated decks, never an uploaded deck.
export async function verifyBridge(report,requireFile,verifySavedProject,full) {
  const eda=JSON.parse(readFileSync(requireFile('eda-check.json'),'utf8'));
  const projects=[];
  for(const [name,removed] of targets(report)) {
    const project=name+'/'+name+'.eprj3';
    const sheet=name+'/sch/Schematic1/';
    for(const file of ['Schematic1.ecfg','Schematic1.evar','P1.esch2']) requireFile(sheet+file);
    const saved=verifySavedProject(project,spec.core,requireFile,true);
    const expected=parts(removed).map(({ref,pins,value})=>({
      ref,pins,value:String(passiveValue(value,ref.startsWith('R')?'Ω':'F'))
    }));
    expected.push({ref:'J1',pins:['VIN']},{ref:'J2',pins:['VOUT']});
    const byRef=list=>new Map(list.map(p=>[p.ref,p]));
    if(!isDeepStrictEqual(byRef(saved.components),byRef(expected))) throw Error('工程与试删组合不符 '+name);
    projects.push({name,removed,project,schematicSha256:saved.stamp.schematic,
      projectSha256:hash(readFileSync(requireFile(project))),pins:2*saved.parts.length+2});
  }
  if(!isDeepStrictEqual(projects,eda.projects)) throw Error('工程回读摘要不一致');
  const checked=await simulateBranches(report);
  // Keep raw simulator residuals in the receipt. Different math libraries can vary at ~1e-13.
  const validResidual=(stored,actual)=>Number.isFinite(stored) && stored>=0 && Math.abs(stored-actual)<=1e-10;
  if(!Array.isArray(eda.checked) || checked.length!==eda.checked.length ||
    checked.some(({removed,maxDb,maxDeg},i)=>{
      const saved=eda.checked[i];
      return !isDeepStrictEqual(removed,saved?.removed) ||
        !validResidual(saved.maxDb,maxDb) || !validResidual(saved.maxDeg,maxDeg);
    })) throw Error('ngspice 对照记录不一致');
  const audit=full ? await simulateBranches(report,true) : null;
  return {branchesChecked:checked.length,pinsChecked:projects.map(p=>p.pins),
    ...(audit ? {ngspiceAudit:{count:audit.length,maxDb:Math.max(...audit.map(c=>c.maxDb)),
      maxDeg:Math.max(...audit.map(c=>c.maxDeg))}} : {})};
}
