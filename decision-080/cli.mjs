import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {evidence} from './evidence.mjs';
import {decide,live,offline} from './decision.mjs';
import {crossCheck} from './bridge.mjs';
import {verifyHandoff,buildEvidenceManifest} from '../verify-handoff.mjs';

const json=value=>JSON.stringify(value,null,2)+'\n';
export function decisionFiles(dir,attempts) {
  if(!Number.isInteger(attempts)||attempts<0||attempts>16) throw Error('试删次数无效');
  const names=['result.json','comparison.csv','audit.json','original-waveform.csv','eda-check.json',
    ...Array.from({length:attempts},(_,i)=>'trial-'+(i+1)+'-waveform.csv')];
  for(const name of ['original','selected']) {
    names.push(name+'.cir',name+'-readback.json',name+'/'+name+'.eprj3');
    for(const file of ['P1.esch2','Schematic1.ecfg','Schematic1.evar']) names.push(name+'/sch/Schematic1/'+file);
  }
  return Object.fromEntries(names.map(name=>[name,readFileSync(join(dir,name))]));
}

export async function run(mode,folder,providers) {
  if (!['offline','live'].includes(mode)) throw Error('Unknown mode');
  const dir=resolve(folder);
  if(existsSync(dir)) throw Error('请指定新的运行目录');
  const agents=providers??(mode==='live'?live():offline());
  const result=await decide(agents);
  const {files,summary}=evidence(mode,result);
  mkdirSync(dirname(dir),{recursive:true});
  const temp=mkdtempSync(join(dirname(dir),'.decision-'));
  try {
    for(const [name,content] of Object.entries(files)) writeFileSync(join(temp,name),content);
    await crossCheck(temp,result);
    writeFileSync(join(temp,'manifest.json'),buildEvidenceManifest(decisionFiles(temp,summary.attempts)));
    if(existsSync(dir)) throw Error('目标目录已存在');
    renameSync(temp,dir);
    return summary;
  } catch(error) {
    rmSync(temp,{recursive:true,force:true});
    throw error;
  }
}

export async function verify(folder) {
  const result=await verifyHandoff(folder);
  if(!result.decisionVerified) throw Error('需要 0.8.0 决策证据');
  return result;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [mode,folder,...more]=process.argv.slice(2);
  if (!folder || !['offline','live','verify'].includes(mode) || more.length)
    throw Error('node decision-080/cli.mjs offline|live NEW_FOLDER 或 verify FOLDER');
  const result=mode==='verify'?await verify(folder):await run(mode,folder);
  console.log(json(result));
  if(result.degraded||result.stop==='incomplete') process.exitCode=2;
}
