const wrap = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;

export function transferPoints(wave, measurement) {
  const vector = key => wave.data.find(v=>v.name.toLowerCase()===key.toLowerCase())?.values;
  const input=vector("v("+measurement.input+")"), output=vector("v("+measurement.output+")");
  return vector("frequency").map(({real:frequencyHz},i)=>{
    const a=input[i], b=output[i];
    const gainDb=20*Math.log10(Math.hypot(b.real,b.img)/Math.hypot(a.real,a.img));
    const phaseDeg=wrap((Math.atan2(b.img,b.real)-Math.atan2(a.img,a.real))*180/Math.PI);
    if (![frequencyHz,gainDb,phaseDeg].every(Number.isFinite)) throw new Error("交流复数读数异常");
    return {frequencyHz,gainDb,phaseDeg};
  });
}

// Compare only one dataset. Avoid interpolation and account for phase wrapping.
export function compareNativeCsv(csv,points,measurement) {
  const [header,...lines]=csv.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/);
  const dataset=header==="dataset,trace,x,y";
  if (!dataset && header!=="trace,x,y") throw new Error("不支持的原生波形 CSV 表头");
  const traces=new Map();
  for (const line of lines) {
    const match=/^(?:(\d+),)?"v\(([a-z][a-z0-9_]*)\) (gain|phase)",([^,]+),([^,]+)$/i.exec(line);
    if (!match || match[1] !== (dataset?"1":undefined)) throw new Error("波形须为单组电压增益与相位数据");
    const key=match[2].toLowerCase()+" "+match[3].toLowerCase();
    const values=traces.get(key)??[];
    const f=Number(match[4]), value=Number(match[5]);
    const expected=points[values.length]?.frequencyHz;
    if (!match[5].trim() || ![expected,f,value].every(Number.isFinite) || f<=0 ||
        Math.abs(f-expected)>Math.max(1e-8,expected*1e-10)) throw new Error("波形频率或读数不一致");
    values.push(value);
    traces.set(key,values);
  }
  const get = (net,kind) => {
    const series=traces.get(net.toLowerCase()+" "+kind);
    if (series?.length!==points.length) throw new Error("缺少完整波形 "+net+" "+kind);
    return series;
  };
  const input=get(measurement.input,"gain"), output=get(measurement.output,"gain");
  const ref=get(measurement.input,"phase"), phase=get(measurement.output,"phase");
  const worst = values => {
    const max=Math.max(...values);
    return {max,frequencyHz:points[values.indexOf(max)].frequencyHz};
  };
  const gainDb=worst(points.map((p,i)=>Math.abs(output[i]-input[i]-p.gainDb)));
  const phaseDeg=worst(points.map((p,i)=>Math.abs(wrap(phase[i]-ref[i]-p.phaseDeg))));
  return {samples:points.length,gainDb,phaseDeg,limitDb:1e-8,limitDeg:1e-7,
    passed:gainDb.max<=1e-8 && phaseDeg.max<=1e-7};
}
