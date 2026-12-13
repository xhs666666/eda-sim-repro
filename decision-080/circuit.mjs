// Three series RC sections driven by an ideal source. Only the eight shunts are removable.
export const levels = ['VIN','N1','N2','VOUT'];
const resistances = [10000,15000,22000], capacitances = [47,33,22];
const loads = [[1000000,220000],[4700000,1200000],[8200000,3300000],[10000000,220000]];
export const shunts = loads.flatMap((row,i) => row.map((ohms,j) => ({
  ref:'R'+(10*(i+1)+j+1), node:levels[i], ohms, upstreamOhms:resistances.slice(0,i).reduce((a,b)=>a+b,0)
})));
export const refs = shunts.map(x=>x.ref);
export const thresholds = {gainToleranceDb:0.1,phaseToleranceDeg:0.2,
  tests:[{hz:100,minDb:-4.88},{hz:1000,minDb:-30}]};
export const sweep = Array.from({length:201},(_,i)=>10**(i/50));
const part = (ref,a,b,value) => ({ref,pins:[a,b],value:String(value)});
export const ladder = {
  levels, backbone:resistances.map((r,i)=>part('R'+(i+1),levels[i],levels[i+1],r)),
  capacitors:capacitances.map((c,i)=>part('C'+(i+1),levels[i+1],'GND',c+'nF')),
  resistors:shunts.map(({ref,node,ohms})=>part(ref,node,'GND',ohms))
};
export function parts(removed) {
  if (removed.some(x=>!refs.includes(x)) || new Set(removed).size!==removed.length) throw Error('Invalid removal set');
  return [...ladder.backbone,...ladder.capacitors,...ladder.resistors].filter(p=>!removed.includes(p.ref));
}
export function deck(removed) {
  const components=parts(removed).map(p=>[p.ref,...p.pins.map(n=>n==='GND'?'0':n),p.value.replace(/nF$/,'n')].join(' '));
  return ['Three-stage AC comparison','Vin VIN 0 DC 0 AC 1',...components,
    '.ac dec 50 1 10000','.save v(VIN) v(VOUT)','.end',''].join('\n');
}
// Backward input admittance propagation; H = product of 1/(1+R*Y).
export function solve(removed) {
  const retained = new Set(parts(removed).map(p=>p.ref));
  const g=levels.map(node=>shunts.filter(p=>p.node===node && retained.has(p.ref)).reduce((a,p)=>a+1/p.ohms,0));
  return sweep.map(hz=>{
    let re=0,im=0,magDb=0,phase=0;
    for (let i=2;i>=0;i--) {
      re+=g[i+1]; im+=2*Math.PI*hz*capacitances[i]*1e-9;
      const x=1+resistances[i]*re, y=resistances[i]*im, d=x*x+y*y;
      magDb-=10*Math.log10(d);
      phase-=Math.atan2(y,x)*180/Math.PI;
      [re,im]=[(re*x+im*y)/d,(im*x-re*y)/d];
    }
    if (![magDb,phase].every(Number.isFinite)) throw Error('Invalid AC result');
    return {hz,magDb,phase};
  });
}
export const baseline=solve([]);
export const wrap=d=>((d+180)%360+360)%360-180;
export function check(removed) {
  const curve=solve(removed);
  const tests=thresholds.tests.map(({hz,minDb})=>{
    const i=sweep.indexOf(hz);
    const before=baseline[i].magDb,after=curve[i].magDb;
    return {hz,minDb,before,after,failed:after<minDb,changed:(before<minDb)!==(after<minDb)};
  });
  const worst=diff=>curve.reduce((peak,p,i)=>{
    const delta=Math.abs(diff(p,baseline[i]));
    return delta>peak.delta?{delta,hz:p.hz}:peak;
  },{delta:0,hz:1});
  const gain=worst((p,b)=>p.magDb-b.magDb),phase=worst((p,b)=>wrap(p.phase-b.phase));
  const reasons=tests.filter(t=>t.changed).map(t=>t.hz+' Hz 判定变化');
  if(gain.delta>thresholds.gainToleranceDb) reasons.push('增益偏差超限');
  if(phase.delta>thresholds.phaseToleranceDeg) reasons.push('相位偏差超限');
  if(!tests.some(t=>t.before<t.minDb)) reasons.push('基线没有超限');
  return {removed:[...removed].sort(),tests,gain,phase,reasons,accepted:!reasons.length};
}
export function audit() {
  const rows=Array.from({length:2**refs.length},(_,mask)=>check(refs.filter((_,i)=>mask&(1<<i))));
  const feasible=rows.filter(row=>row.accepted);
  const count=Math.max(...feasible.map(row=>row.removed.length));
  return {total:rows.length,feasible:feasible.length,minimum:parts([]).length-count,
    best:feasible.filter(row=>row.removed.length===count).map(row=>row.removed),rows};
}
