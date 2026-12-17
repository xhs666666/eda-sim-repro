import { identifyLadder, fixedShunts, stageMap } from "./ladder.mjs";
import { compareSweeps } from "./sweep-check.mjs";

// First row [A,B] of the cascaded two-port matrices. The measured output is
// unloaded beyond the shunts already in the ladder, so Vout/Vin = 1/A.
// An ideal source fixes Vin even if there are additional shunts at the input.
export function matrixSweep(ladder,frequencies) {
  const grounds=[...fixedShunts(ladder),...ladder.resistors].sort((a,b)=>a.ref.localeCompare(b.ref,"en"));
  const sections=ladder.backbone.map(({ref,value},i)=>{
    let g=0,c=0;
    for(const p of grounds.filter(p=>p.pins.includes(ladder.levels[i+1]))) {
      if(p.ref.startsWith("C")) c+=Number(p.value);
      else g+=1/Number(p.value);
    }
    return {seriesCap:ref.startsWith("C"),value:Number(value),g,c};
  });
  return frequencies.map(f=>{
    const w=2*Math.PI*f;
    let ar=1,ai=0,br=0,bi=0;
    for(const {seriesCap,value,g,c} of sections) {
      const zr=seriesCap?0:value, zi=seriesCap?-1/(w*value):0;
      // Series Z, then shunt Y. The updated B must be used when computing A.
      br+=ar*zr-ai*zi;
      bi+=ar*zi+ai*zr;
      ar+=br*g-bi*w*c;
      ai+=br*w*c+bi*g;
    }
    return [f,-20*Math.log10(Math.hypot(ar,ai)),-Math.atan2(ai,ar)*180/Math.PI];
  });
}

// Only report crossings bracketed by measured samples around the sampled peak.
// These interpolations describe the plot and never replace acceptance samples.
export function bandEdges(rows,logAxis) {
  let peak=0;
  for(let i=1;i<rows.length;i++) if(rows[i][1]>rows[peak][1]) peak=i;
  const [peakHz,peakDb]=rows[peak],level=peakDb-3;
  function crossing(direction) {
    for(let i=peak;rows[i+direction];i+=direction) {
      const [a,ga]=rows[i], [b,gb]=rows[i+direction];
      if(gb<=level) {
        const fraction=(level-ga)/(gb-ga);
        return logAxis?a*(b/a)**fraction:a+(b-a)*fraction;
      }
    }
    return null;
  }
  const lowerHz=crossing(-1),upperHz=crossing(1);
  return {peakHz,peakDb,lowerHz,upperHz,widthHz:lowerHz!==null && upperHz!==null?upperHz-lowerHz:null};
}

export function checkResponse(parts,measurement,rows) {
  const path=parts.filter(p=>!p.pins.includes("GND"));
  if(path.length<=3 && !path.some(p=>p.ref.startsWith("C"))) return;
  const {ladder}=identifyLadder([...parts,{ref:"J1",pins:[measurement.input]},
    {ref:"J2",pins:[measurement.output]}],measurement);
  const curve=matrixSweep(ladder,rows.map(row=>row[0]));
  const phase=measurement.phaseToleranceDeg!==undefined;
  const error=compareSweeps(rows,curve,1e-8,phase?1e-7:undefined);
  if(!error.passed) throw Error("传输矩阵与 ngspice 波形不一致，停止交付");
  return {stages:stageMap(ladder),samples:rows.length,gainErrorDb:error.maxDeviationDb,
    ...(phase?{phaseErrorDeg:error.phase.delta}:{}),band:bandEdges(rows,measurement.sweep?.scale==="dec")};
}
