import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {audit,deck,solve,thresholds,ladder} from './circuit.mjs';
import {compareReviewers,decide,offline,recordJSON,recordNumber} from './decision.mjs';
import {verifyBridge} from './bridge.mjs';

const csvRow=values=>values.map(recordNumber).join(',');
const json=value=>recordJSON(value,2)+'\n';
const phaseHeader='frequency_hz,gain_db,phase_deg';
export function evidence(mode,result,withPhase=true,withScores=true) {
  const {rows,...oracle}=audit();
  const gap=result.retained-oracle.minimum;
  if(!rows.some(r=>r.accepted && isDeepStrictEqual(r.removed,result.removed))) throw Error('Combination audit failed');
  const report={format:'decision-080',mode,baseline:{project:'original/original.eprj3'},selected:{project:'selected/selected.eprj3'},thresholds,ladder,
    ...result,oracle,gap,attempts:result.history.reduce((n,r)=>n+r.trials.length,0)};
  if(withPhase) report.waveformHeader=phaseHeader;
  const scores=compareReviewers(result.history);
  if(withScores) report.scores=scores;
  const csv=['frequency_hz,original_db,original_phase_deg,selected_db,selected_phase_deg'];
  const after=solve(result.removed);
  solve([]).forEach((p,i)=>csv.push(csvRow([p.hz,p.magDb,p.phase,after[i].magDb,after[i].phase])));
  const files={'result.json':json(report),'audit.json':json(rows),'original.cir':deck([]),
    'selected.cir':deck(result.removed),'comparison.csv':csv.join('\n')+'\n'};
  const summary={mode,removed:result.removed,retained:result.retained,rounds:result.history.length,
    attempts:report.attempts,stop:result.stop,degraded:result.degraded,gap,oracle,scores};
  const branches=[[],...result.history.flatMap(r=>r.trials.map(t=>t.removed))];
  branches.forEach((removed,i)=>{
    const name=i?'trial-'+i:'original';
    const header=withPhase?phaseHeader:'frequency_hz,gain_db';
    const samples=solve(removed).map(p=>csvRow(withPhase?[p.hz,p.magDb,p.phase]:[p.hz,p.magDb]));
    files[name+'-waveform.csv']=[header,...samples,''].join('\n');
  });
  return {files,summary};
}

export async function verifyDecision(requireFile,verifySavedProject,full=false) {
  const read=file=>readFileSync(requireFile(file),'utf8');
  const report=JSON.parse(read('result.json'));
  if(!['offline','live'].includes(report.mode)) throw Error('Unknown mode');
  let agents=offline();
  if(report.mode==='live') {
    // Replay recorded votes without contacting providers. This verifies the decision, not provider identity.
    agents=[0,1].map(i=>{
      const name=report.history[0].proposals[i].name;
      return {name,propose:async(state,retry)=>{
        const choice=report.history[state.turn-1].proposals[i];
        if(choice.error==='request_failed' && (retry || choice.attempts===1)) throw Error('Offline replay');
        if(choice.error || (choice.attempts===2 && !retry)) return {};
        return {ref:choice.ref,reason:choice.reason};
      }};
    });
  }
  // Legacy 0.8.0 reports have no header field and contain gain-only waveforms.
  const {files,summary}=evidence(report.mode,await decide(agents),Object.hasOwn(report,'waveformHeader'),Object.hasOwn(report,'scores'));
  for(const [name,expected] of Object.entries(files)) if(read(name)!==expected) throw Error('证据不一致 '+name);
  return {verified:true,decisionVerified:true,...await verifyBridge(report,requireFile,verifySavedProject,full),...summary};
}
