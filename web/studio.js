const node = id => document.getElementById(id);
const form = node("configuration");
const localButton = node("run");
const dualButton = node("run-dual");
const modelButton = node("run-model");
const replayButton = node("run-replay");
const canvas = node("chart");
const slider = node("cursor-position");
const labels = { accepted: "可删", rejected: "保留", protected: "受保护" };
const strategies = { exhaustive:"全组合独立复验", sensitivity:"本机幅相预筛", model: "AI 试删", provided: "指定顺序", topology: "固定顺序", heuristic: "按阻值与拓扑", adaptive: "AI 逐轮选择" };
const palette = {
  original:"#205da9", trial:"#c75519", delta:"#037b72", limit:"#a13b48", text:"#506474",
  grid:"#dce4ea", cursor:"#384d61", overflow:"#fff3e9",
};
const frequencies = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 });
const waveforms = new Map();
let pair, active, picture, chartRequest = 0, viewMode = "gain", index = 0;
let plot, frameRequest, pinnedHz=null;
const pin=node("pin");
function setPin(value) {
  pinnedHz=value;
  pin.setAttribute("aria-pressed",String(value!==null));
  assign("pin-label",value===null?"固定游标":"取消固定");
  pin.title=value===null?"固定当前频点，切换支路时保持读数位置":"已固定 "+hz(value)+"，点击恢复鼠标跟随";
}
pin.addEventListener("click",()=>{
  if(picture) setPin(pinnedHz===null?picture.original[index][0]:null);
});

const db = (number, digits = 2) => Number.isFinite(number) ? number.toFixed(digits) + " dB" : "—";
const hz = number => frequencies.format(number) + " Hz";
const assign = (id, text) => { node(id).textContent = text; };
const payload=node("offline-payload");
const archive=payload?JSON.parse(payload.textContent):null;
const downloads=new Map();
function archivedData(runId) {
  return runId==="compact" ? archive.compact.data : archive.data;
}
function artifact(runId,file) {
  if(!archive) return "/api/results/"+runId+"/"+file;
  const key=runId+"/"+file;
  if(!downloads.has(key)) {
    const zip=file.endsWith(".zip"), raw=archivedData(runId)[file];
    const bytes=zip?Uint8Array.from(atob(raw),c=>c.charCodeAt(0)):raw;
    const type=zip?"application/zip":file.endsWith(".csv")?"text/csv":"application/json";
    downloads.set(key,URL.createObjectURL(new Blob([bytes],{type})));
  }
  return downloads.get(key);
}

function status(message, error = false) {
  assign("form-message", message);
  node("form-message").classList.toggle("error", error);
}

function notice(message,audit=false) {
  node("result-notice").classList.toggle("audit",audit);
  assign("result-notice", message);
  node("result-notice").hidden = !message;
}

function loadWaveform(runId, file, header) {
  if (!waveforms.has(file)) {
    const source=archive ? Promise.resolve(archivedData(runId)[file]) : fetch(artifact(runId,file)).then(response=>{
      if (!response.ok) throw new Error("波形文件读取失败，请重新选择该记录。");
      return response.text();
    });
    const request=source.then(text=>{
      const [first,...lines] = text.trim().split(/\r?\n/);
      if (header && first!==header) throw Error("波形列名与报告不一致。");
      const rows = lines.map(line => line.split(",").map(x => x.trim() ? Number(x) : NaN));
      if (rows.length < 2 || rows.some((row,i) => row.length !== (header ? 3 : 2) ||
          !row.every(Number.isFinite) || (i>0 && row[0]<=rows[i-1][0]))) {
        throw new Error("波形采样数据不完整。");
      }
      return rows;
    });
    waveforms.set(file, request);
    request.catch(() => { if (waveforms.get(file) === request) waveforms.delete(file); });
  }
  return waveforms.get(file);
}

function niceStep(span, ticks) {
  const approx = Math.max(span / ticks, 0.000001);
  const decade = 10 ** Math.floor(Math.log10(approx));
  return ([1, 2, 2.5, 5, 10].find(step => step * decade >= approx) ?? 10) * decade;
}

function drawChart() {
  frameRequest = undefined;
  if (!picture || canvas.hidden) return;
  const { original, trial, cutoff, frequency } = picture;
  const phase = viewMode==="phase", deltaMode = viewMode!=="gain";
  const difference = phase ? picture.phaseDiff : picture.difference;
  const bounds = canvas.getBoundingClientRect();
  const w = bounds.width, h = bounds.height, factor = window.devicePixelRatio || 1;
  if (!w || !h) return;
  const width = Math.round(w * factor), height = Math.round(h * factor);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(factor, 0, 0, factor, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const box = { left: w < 370 ? 47 : 56, right: w - 18, top: 10, bottom: h - 35 };
  const first = original[0][0], last = original.at(-1)[0];
  const limit = phase ? picture.phase.limit : deltaMode ? picture.sweep.toleranceDb : cutoff;
  const data = deltaMode ? difference : [...original, ...trial];
  const low = deltaMode ? 0 : Math.min(limit, ...data.map(p => p[1]));
  const high = Math.max(limit, ...data.map(p => p[1]));
  const step = niceStep(high - low || 1, 5);
  const bottom = deltaMode ? 0 : Math.floor(low / step) * step;
  const top = Math.max(bottom + step, high<=0 && high>=-step && !deltaMode ? 0 : Math.ceil(high / step + 0.12) * step);
  const logAxis = active.measurement.sweep?.scale === "dec";
  const fraction = f => logAxis ? Math.log(f/first)/Math.log(last/first) : (f-first)/(last-first);
  const at = ratio => logAxis ? first*(last/first)**ratio : first+(last-first)*ratio;
  const x = f => box.left + fraction(f) * (box.right - box.left);
  const y = gain => box.bottom - (gain - bottom) / (top - bottom) * (box.bottom - box.top);
  plot = { ...box, at };

  function line(points, color, dash = [], weight = 1) {
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.setLineDash(dash);
    ctx.beginPath();
    points.forEach(([a, b], i) => i ? ctx.lineTo(a, b) : ctx.moveTo(a, b));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const band=picture.response?.band;
  if(!deltaMode && band?.widthHz!=null) {
    const a=x(band.lowerHz), b=x(band.upperHz);
    ctx.fillStyle="rgba(37,127,103,0.08)";
    ctx.fillRect(a,box.top,b-a,box.bottom-box.top);
    for(const u of [a,b]) line([[u,box.top],[u,box.bottom]],"#74a499",[3,3]);
  }
  if (deltaMode && high > limit) {
    ctx.fillStyle = palette.overflow;
    ctx.fillRect(box.left, box.top, box.right - box.left, y(limit) - box.top);
  }
  ctx.font = "11px ui-monospace, Menlo, monospace";
  ctx.textBaseline = "middle";
  ctx.fillStyle = palette.text;
  for (let level = bottom; level <= top + step / 10; level += step) {
    line([[box.left, y(level)], [box.right, y(level)]], palette.grid);
    ctx.textAlign = "right";
    ctx.fillText(frequencies.format(level), box.left - 7, y(level));
  }
  // Reserve both endpoints first, then fit intermediate labels into the
  // remaining pixels. Prefer powers of ten on wide logarithmic sweeps.
  const ticks=[first];
  if(logAxis && last/first>=10) {
    for(let power=Math.ceil(Math.log10(first));10**power<last*(1-1e-9);power++) {
      if(10**power>first*(1+1e-9)) ticks.push(10**power);
    }
  } else {
    const intervals=w<360?2:4;
    for(let i=1;i<intervals;i++) ticks.push(at(i/intervals));
  }
  ticks.push(last);
  const tickDigits=Math.min(14,Math.max(4,Math.ceil(Math.log10(last/(last-first)))+3));
  function tickText(f) {
    const value=Number(f.toPrecision(tickDigits));
    const unit=value>=1e6?1e6:value>=1000?1000:1;
    return String(Number((value/unit).toPrecision(tickDigits)))+(unit===1e6?"M":unit===1000?"k":"");
  }
  let used=box.left;
  const endLabelLeft=box.right-ctx.measureText(tickText(last)).width;
  for(const f of ticks) {
    const text=tickText(f), size=ctx.measureText(text).width;
    const labelLeft=x(f)-(f===first?0:f===last?size:size/2);
    if(f!==first && f!==last && (labelLeft<used+8 || labelLeft+size+8>endLabelLeft)) continue;
    line([[x(f), box.top], [x(f), box.bottom]], palette.grid);
    ctx.textAlign="left";
    ctx.fillText(text,labelLeft,box.bottom+13);
    used=labelLeft+size;
  }
  ctx.textAlign = "center";
  ctx.fillText("Hz", (box.left + box.right) / 2, h - 7);
  ctx.save();
  ctx.translate(9, (box.top + box.bottom) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText(phase ? "°" : "dB", 0, 0);
  ctx.restore();

  line([[box.left, y(limit)], [box.right, y(limit)]], palette.limit, [4, 4], 1.4);
  line([[x(frequency), box.top], [x(frequency), box.bottom]], palette.grid, [4, 4]);
  const series = deltaMode ? [[difference, palette.delta, []]] : [[original, palette.original, []], [trial, palette.trial, [5, 4]]];
  const cursorX = x(original[index][0]);
  line([[cursorX, box.top], [cursorX, box.bottom]], palette.cursor, [3, 4]);
  for (const [rows, color, dash] of series) {
    if (!rows.length) continue;
    if(deltaMode) {
      const fill=ctx.createLinearGradient(0,box.top,0,box.bottom);
      fill.addColorStop(0,"rgba(22,119,110,0.23)");
      fill.addColorStop(1,"rgba(22,119,110,0.025)");
      ctx.beginPath();
      ctx.moveTo(box.left,box.bottom);
      for(const [f,v] of rows) ctx.lineTo(x(f),y(v));
      ctx.lineTo(box.right,box.bottom);
      ctx.closePath();
      ctx.fillStyle=fill;
      ctx.fill();
    }
    line(rows.map(([f, value]) => [x(f), y(value)]), color, dash, 2.2);
    const [f, value] = rows[index];
    ctx.beginPath();
    ctx.arc(x(f), y(value), 4.4, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle="#fff";
    ctx.lineWidth=1.6;
    ctx.stroke();
    if(deltaMode) {
      const valueText=phase?degrees(value):db(value,4);
      const span=ctx.measureText(valueText).width+14;
      const left=Math.max(box.left,Math.min(cursorX-span/2,box.right-span));
      const top=y(value)-33<box.top?y(value)+11:y(value)-33;
      ctx.fillStyle=value>limit?palette.limit:palette.delta;
      ctx.beginPath();
      ctx.roundRect(left,top,span,22,5);
      ctx.fill();
      ctx.fillStyle="white";
      ctx.textAlign="center";
      ctx.fillText(valueText,left+span/2,top+11);
    }
  }
}

function redraw() {
  if (frameRequest === undefined) frameRequest = requestAnimationFrame(drawChart);
}

function setCursor(next) {
  index = next;
  slider.value = index;
  const [frequency, original] = picture.original[index];
  const trial = picture.trial[index]?.[1];
  const phase = viewMode==="phase";
  const digits = active.waveformHeader || hasPlan(active.model) ? 4 : 3;
  const source = phase ? degrees(picture.original[index][2]) : db(original, digits);
  const readings = [hz(frequency), "原始 " + source];
  assign("read-hz", readings[0]);
  assign("read-original", source);
  const deviation = phase ? picture.phaseDiff[index][1] : Math.abs(original - trial);
  const limit = phase ? picture.phase.limit : picture.sweep?.toleranceDb;
  const over = Number.isFinite(limit) && deviation > limit;
  node("read-diff").dataset.over = String(over);
  assign("read-diff-label", (phase ? "相位差" : "增益差") + (over ? " ↑ 超差" : ""));
  if (trial !== undefined) {
    const result = phase ? degrees(picture.trial[index][2]) : db(trial, digits);
    const diff = phase ? degrees(deviation) : db(deviation, digits);
    assign("read-trial", result);
    assign("read-diff", diff);
    readings.push("试删 " + result, (phase ? "相差 " : "偏差 ") + diff);
  } else {
    assign("read-trial", "—");
    assign("read-diff", "—");
  }
  if(pinnedHz!==null) setPin(frequency);
  if (over) readings.push("当前频点超出容差");
  assign("cursor", readings.join("  /  "));
  slider.setAttribute("aria-valuetext", readings.join("，"));
  redraw();
}

function goToFrequency(frequency) {
  let nearest = 0;
  picture.original.forEach(([f], i) => {
    if (Math.abs(f - frequency) < Math.abs(picture.original[nearest][0] - frequency)) nearest = i;
  });
  setCursor(nearest);
}

const degrees = value => value.toFixed(4) + "°";
const phaseDistance = (a,b) => Math.abs(((a-b+180)%360+360)%360-180);
// Only allow navigation to an actual trial. Never start a simulation on a diagram click.
function branchTrials(ref) {
  return active.steps.filter(step=>active.network.kind==="active" || active.planSource==="exhaustive"
    ? step.removed.includes(ref) : (step.part??step.ref)===ref && step.decision!=="protected");
}

function drawNetwork(step,inspect) {
  const svg=node(inspect?"inspect-net":"network"), network=active.network;
  const removed=step?.removed??[];
  svg.replaceChildren();
  function draw(tag,attrs,text,parent=svg) {
    const el=document.createElementNS("http://www.w3.org/2000/svg",tag);
    for(const [key,val] of Object.entries(attrs)) el.setAttribute(key,val);
    if(text!==undefined) el.textContent=text;
    parent.append(el);
    return el;
  }
  const path=(d,style="",parent)=>draw("path",{d,class:style},undefined,parent);
  const label=(x,y,text,style="",parent)=>draw("text",{x,y,class:style},text,parent);
  const dot=(cx,cy)=>draw("circle",{cx,cy,r:3});
  const ground=(x,y,style,parent)=>path("M"+(x-10)+" "+y+"h20m-17 5h14m-11 5h8",style,parent);
  function series(cx,y,part) {
    if(part.ref.startsWith("C")) path("M"+(cx-23)+" "+y+"h19m0-14v28m8-28v28m0-14h19");
    else path("M"+(cx-23)+" "+y+"v-7h46v14h-46v-7");
    label(cx,y-17,part.ref);
    label(cx,y+26,part.label,"value");
  }
  let interactive=false, multiple=false;
  function shunt(x,y,part) {
    const off=removed.includes(part.ref);
    const style=off?"open":"";
    const group=draw("g",{transform:"translate("+x+" "+y+")"});
    const trials=part.fixed ? [] : branchTrials(part.ref);
    const locked=part.fixed && part.ref.startsWith("R");
    const description=part.ref+" · "+part.label+(locked?" · 高通回流，固定保留":off?" · 已断开":" · 已连接");
    draw("title",{},description,group);
    if(locked) {
      draw("rect",{x:-27,y:10,width:54,height:162,rx:2,class:"protected-return"},undefined,group);
      path("M9 26v-4a5 5 0 0 1 10 0v4m-12 0h14v11H7z","lock",group);
    }
    if(inspect && !part.fixed && network.analysis.branches.some(b=>b.ref===part.ref)) {
      group.setAttribute("class","branch"+(part.ref===inspect?" inspecting":""));
      group.setAttribute("role","button");
      group.setAttribute("tabindex","0");
      group.setAttribute("data-part",part.ref);
      group.setAttribute("aria-label",description+"，检查 "+part.ref);
      draw("rect",{x:-28,y:10,width:56,height:162,rx:2},undefined,group);
      group.addEventListener("click",()=>explainBranch(part.ref));
      group.addEventListener("keydown",event=>{
        if(event.key==="Enter" || event.key===" ") {
          event.preventDefault();
          explainBranch(part.ref);
          svg.querySelector('[data-part="'+part.ref+'"]')?.focus({preventScroll:true});
        }
      });
    } else if(!inspect && trials.length) {
      interactive=true;
      if(trials.length>1) multiple=true;
      const selected=trials.includes(step);
      const next=selected?(trials.indexOf(step)+trials.length-1)%trials.length:
        network.kind==="active"?0:trials.length-1;
      const target=trials[next];
      group.setAttribute("class","branch"+(selected?" inspecting":""));
      group.setAttribute("role","button");
      group.setAttribute("tabindex","0");
      group.setAttribute("data-part",part.ref);
      group.setAttribute("aria-label",description+"，查看 "+target.ref+" 试删记录");
      draw("rect",{x:-28,y:10,width:56,height:162,rx:2},undefined,group);
      async function choose(keyboard) {
        await selectStep(target,viewMode);
        if(keyboard) svg.querySelector('[data-part="'+part.ref+'"]')?.focus({preventScroll:true});
      }
      group.addEventListener("click",()=>choose(false));
      group.addEventListener("keydown",event=>{
        if(event.key==="Enter" || event.key===" ") {
          event.preventDefault();
          choose(true);
        }
      });
    }
    dot(x,y);
    path("M0 0v24"+(off?"m0 16":"v16"),style,group);
    if(off) path("M-5 27l10 10m0-10l-10 10","cross",group);
    if(part.ref.startsWith("C")) path("M0 40v15m-12 0h24m-24 8h24m-12 0v42",style,group);
    else path("M0 40v2h-7v34h14v-34h-7m0 34v29",style,group);
    ground(0,105,style,group);
    label(0,139,part.ref,style,group);
    const value=label(0,157,part.label,"value "+style,group);
    if(part.label.length>8) {
      value.setAttribute("textLength",54);
      value.setAttribute("lengthAdjust","spacingAndGlyphs");
    }
  }

  function ladder() {
    const y=69;
    let left=54;
    network.nodes.forEach(({net,branches},i)=>{
      const right=left+Math.max(0,branches.length-1)*64;
      const center=(left+right)/2;
      const netText=net.length>12?net.slice(0,5)+"…"+net.slice(-5):net;
      const title=label(center,24,netText,"net");
      if(netText!==net) draw("title",{},net,title);
      path("M"+(i?left-43:12)+" "+y+"H"+(right+(i===network.series.length?42:43)));
      branches.forEach((part,j)=>shunt(left+j*64,y,part));
      if(i<network.series.length) series(right+66,y,network.series[i]);
      left=right+132;
    });
    return [left-78,262];
  }

  function sallenKey() {
    const p=network.parts;
    path("M12 140H101M147 140H237M283 140H448");
    series(124,140,p.R1);
    series(260,140,p.R2);
    label(52,112,"VIN","net");
    label(196,127,"N1","net");
    label(346,112,"N2","net");
    dot(180,140);
    path("M180 140V30H338M338 18V42M346 18V42M346 30H626V120");
    label(309,20,p.C1.ref);
    label(385,20,p.C1.label,"value");
    path("M448 62L548 120L448 178ZM548 120H702M448 100H417V52H582V120");
    dot(582,120);
    dot(626,120);
    path("M488 85V76M488 155V191");
    ground(488,191);
    label(488,70,"VCC","net");
    label(461,105,"−");
    label(461,145,"+");
    label(493,125,"U1");
    label(674,103,"VOUT","net");
    label(515,242,"U1 · OPAx333","net");
    label(515,262,"VCC  3.3 V","value");
    shunt(52,140,p.R3);
    shunt(318,140,p.C2);
    shunt(382,140,p.R4);
    shunt(658,120,p.R5);
    return [716,324];
  }
  const filter=network.kind==="active";
  const [width,height]=filter?sallenKey():ladder();
  svg.setAttribute("viewBox","0 0 "+width+" "+height);
  svg.setAttribute("width",width);
  svg.setAttribute("class",filter?"filter":network.series.length===4?"long four":network.series.length===3?"long":network.series.length===2?"medium":"short");
  const note=removed.length?"断开 "+removed.join("、")+"。":
    step?.decision==="protected"?"主通路受保护，未断开元件。":"原始连接，支路均连接。";
  const title=filter?"Sallen-Key 有源低通":network.series.length+" 级 RC · "+network.nodes.map(n=>n.net).join(" → ");
  svg.setAttribute("aria-label",title+"。"+note);
  if(inspect) return;
  const hint=active.planSource==="exhaustive"?"":multiple?"重复点选支路可切换记录。":"点选支路查看记录。";
  const locked=network.stages?.filter(s=>s.type==="high").map(s=>s.ground)??[];
  assign("network-note",note+(locked.length?"固定回流电阻 "+locked.join("、")+"。":"")+(interactive?hint:""));
  assign("network-path",title);
  const stages=node("stages");
  stages.hidden=!active.original.response;
  if(!stages.hidden) stages.replaceChildren(...network.stages.map(stage=>{
    const el=document.createElement("li");
    const heading=document.createElement("strong");
    heading.textContent=stage.type==="high"?"高通":"低通";
    el.className=stage.type;
    el.append(heading,stage.series+" · "+stage.ground);
    return el;
  }));
}

function reviewerName(name) {
  if(active.mode==="live") return name;
  return name==="rule/value"?"按阻值":name==="rule/loading"?"按负载":name;
}

function showScores(report) {
  node("scores").hidden=!report.scores;
  if(!report.scores) return;
  const {reviewers,agree,differ,unpaired}=report.scores;
  assign("score-title",report.mode==="live"?"双模型提议对照":"双规则提议对照");
  assign("score-note",report.history.length+" 轮中，"+agree+" 轮提议相同，"+differ+" 轮提议不同"+
    (unpaired?"，"+unpaired+" 轮至少一方停止或失败":"")+"。共复算 "+report.attempts+" 次。");
  node("score-rows").replaceChildren(...reviewers.map(score=>{
    const row=document.createElement("tr");
    for(const key of ["name","proposed","passed","adopted","stopped","errors","retries"]) {
      const col=document.createElement(key==="name"?"th":"td");
      col.textContent=key==="name"?reviewerName(score.name):String(score[key]);
      row.append(col);
    }
    return row;
  }));
}

let dualConfigured=false;
async function checkProviders() {
  try {
    const response=await fetch("/api/dual-status");
    dualConfigured=response.ok && (await response.json()).configured===true;
    assign("dual-status",dualConfigured?"GPT 与 DeepSeek 已配置 · 查看发送范围":"GPT 与 DeepSeek 未就绪 · 查看配置");
  } catch {
    assign("dual-status","无法检查模型配置");
  }
  dualButton.disabled=localButton.disabled || !dualConfigured;
}

let presenting=false, previousRail=false;
function setPresentation(enabled) {
  if(presenting===enabled) return;
  if(enabled) previousRail=!node("rail").hidden;
  presenting=enabled;
  node("shell").classList.toggle("presenting",enabled);
  node("present").setAttribute("aria-pressed",String(enabled));
  showSettings(!enabled && previousRail && !compact.matches);
  if(picture) chartMode(viewMode==="circuit"?(picture.phase?"phase":"gain"):viewMode);
}
node("present").addEventListener("click",()=>setPresentation(!presenting));
node("restore-network").addEventListener("click",()=>selectStep(retainedStep(),viewMode));
function showSettings(show) {
  show=show && !archive;
  node("rail").hidden=!show;
  node("shell").classList.toggle("wide",!show);
  node("toggle-settings").setAttribute("aria-expanded",String(show));
}
node("toggle-settings").addEventListener("click",()=>{
  const expand=node("rail").hidden;
  if(presenting) setPresentation(false);
  showSettings(expand);
});
const compact=typeof matchMedia==="function" && matchMedia("(max-width: 860px)");
if(compact) {
  showSettings(!compact.matches);
  compact.addEventListener("change",event=>showSettings(!event.matches && !presenting));
}

function syncTrace(mode) {
  const dual=active.format==="decision-080";
  if(!dual && !active.waveformHeader) return;
  const secondary=dual && picture.frequency===active.original.checks[0].hz;
  const labels={gain:hz(picture.frequency)+" 增益",phase:"最大相差",delta:"最大增益差",circuit:"断开支路"};
  assign("trace-note",labels[mode]);
  const steps=[null,...active.steps];
  document.querySelectorAll(".trace-group .trace-gain").forEach((cell,i)=>{
    const step=steps[i];
    if(step && !step.waveform && mode!=="circuit") {cell.textContent="—";return}
    cell.textContent=mode==="phase"?degrees(step?.phase?.delta??0)
      :mode==="delta"?db(step?.sweep.maxDeviationDb??0,4)
      :mode==="circuit"?(step?.removed.length??0)+" 条":db(secondary?(step?.checks??active.original.checks)[0].db:(step?.db??active.original.db),4);
  });
}

function revealSelection() {
  const list=node("steps");
  const row=list.querySelector?.('[aria-pressed="true"]');
  if(!row) return;
  const box=list.getBoundingClientRect(), selected=row.getBoundingClientRect();
  if(presenting && (selected.left<box.left || selected.right>box.right))
    list.scrollLeft+=selected.left-box.left-(box.width-selected.width)/2;
  if(selected.top<box.top || selected.bottom>box.bottom)
    list.scrollTop+=selected.top-box.top-(box.height-selected.height)/2;
}

function retainedStep() {
  if(active.format==="active-070") return active.steps[active.selected.mask-1];
  return active.steps.findLast(step=>step.decision==="accepted");
}

const bandHz=value=>value==null?"未覆盖":Number(value.toPrecision(5))+" Hz";
function showResponse(response) {
  node("response").hidden=!response;
  if(!response) return;
  const {band,samples,gainErrorDb,phaseErrorDeg}=response;
  assign("matrix-result","传输矩阵与 ngspice 一致 · "+samples+" 点");
  node("matrix-result").title="最大增益误差 "+gainErrorDb.toExponential(2)+" dB"+
    (phaseErrorDeg===undefined?"":"，最大相位误差 "+phaseErrorDeg.toExponential(2)+"°");
  for(const [key,hz] of [["low",band.lowerHz],["peak",band.peakHz],["high",band.upperHz]]) {
    assign("band-"+key,bandHz(hz));
    const button=node("edge-"+key);
    button.disabled=hz==null;
    button.onclick=()=>{chartMode("gain");goToFrequency(hz)};
  }
  assign("band-width",bandHz(band.widthHz));
  assign("band-caption","相对采样峰值 "+db(band.peakDb,3)+" 下降 3 dB 的交点由相邻样点估算。点频率可定位最近实测点。");
}

function chartMode(mode) {
  if (!picture) return;
  if ((mode==="phase" && !picture.phase) || (mode==="delta" && !picture.sweep)) mode="gain";
  viewMode = mode;
  node("graph-note").classList.toggle("plot-error",false);
  syncTrace(mode);
  const {step,phase,sweep,cutoff,frequency} = picture;
  const showPhase = mode==="phase", showDelta = mode!=="gain";
  const state=step===retainedStep()?"保留版":!step?"原始工程":
    ({alternative:"备选",rejected:"已拒绝",accepted:"中间方案",protected:"受保护"})[step.decision];
  const prefix=state+" · "+(step?step.ref+" · ":"");
  for (const name of ["gain","delta","phase","circuit"]) {
    node("show-"+name).setAttribute("aria-pressed",String(mode===name));
  }
  node("show-phase").hidden = !phase;
  node("step-reason").hidden=!step || (!presenting && active.format!=="decision-080");
  const diagram=mode==="circuit";
  node("show-circuit").hidden=presenting || !active.network;
  node("schematic").hidden=!diagram && !presenting;
  showResponse(diagram?null:picture.response);
  if(diagram || presenting) {
    drawNetwork(step);
    node("restore-network").disabled=step===retainedStep();
  }
  node("chart-frame").hidden=node("legend").hidden=node("chart-controls").hidden=canvas.hidden=diagram;
  assign("chart-heading",diagram?"支路连接":presenting?"电路与扫频":"交流扫频");
  if(diagram) {
    assign("graph-note",prefix+(step?step.removed.length+" 条支路断开":"基线 · 原始连接"));
    revealSelection();
    return;
  }
  node("baseline-legend").hidden = showDelta;
  node("trial-legend").hidden = showDelta || !picture.trial.length;
  node("delta-legend").hidden = !showDelta;
  assign("limit-label", showPhase ? "相位容差 " + phase.limit + "°" :
    showDelta ? "增益容差 " + db(sweep.toleranceDb) : hz(frequency) + " 增益下限 " + db(cutoff));
  canvas.setAttribute("aria-label", (showPhase ? "最短相位差" : showDelta ? "增益绝对偏差" : "交流增益") + "曲线。采样读数见下方。");
  const detail = showPhase
    ? sweep.samples + " 点最大相差 " + degrees(phase.delta) + " @ " + hz(phase.hz) + (phase.delta>phase.limit?" · 超过容差":" · 容差内")
    : sweep ? sweep.samples + " 点最大偏差 " + db(sweep.maxDeviationDb, 3) + " @ " + hz(sweep.atHz) + "（容差 " + db(sweep.toleranceDb) + "）"
    : step?.reason ?? "基线实测曲线";
  assign("graph-note",prefix+detail);
  if (pinnedHz!==null) goToFrequency(pinnedHz);
  else if (showPhase) goToFrequency(phase.hz);
  else if (showDelta) goToFrequency(sweep.atHz);
  else goToFrequency(frequency);
  revealSelection();
}

function jumpToCheck(secondary=false) {
  if (!picture) return;
  const check=secondary ? active.original.checks[0] : active.measurement;
  picture.frequency=check.hz;
  picture.cutoff=check.minDb;
  if (pinnedHz!==null) setPin(check.hz);
  chartMode("gain");
}

function renderChecks(step) {
  const baseline = active.original.checks;
  node("checks-panel").hidden = !baseline;
  if (!baseline) return;
  const selected = step ? step.checks : baseline;
  const statusLabels = { pass: "通过", fail: "超差", invalid: "参考失效" };
  const readout = check => check ? db(check.db, 4) + " · " + statusLabels[check.status] : "未复算";
  assign("checks-note", step ? "试删 " + step.ref + " 后逐项对照原工程。" : "原工程各项实测结果。");
  const rows = baseline.map((check, index) => {
    const next = selected?.[index];
    const row = document.createElement("tr");
    if (next && check.status !== next.status) row.className = "check-changed";
    const limit = [check.minDb === undefined ? null : "≥ " + check.minDb,
      check.maxDb === undefined ? null : "≤ " + check.maxDb].filter(Boolean).join(" / ") + " dB";
    const reference = baseline.find(item => item.id === check.referenceId);
    const frequency = hz(check.hz) + (reference ? " 相对 " + hz(reference.hz) : "");
    const state = next ? statusLabels[check.status] + " → " + statusLabels[next.status] : "—";
    for (const [i, value] of [check.label + " · " + frequency, limit, readout(check), readout(next), state].entries()) {
      const cell = document.createElement(i === 0 ? "th" : "td");
      if (i === 0) cell.scope = "row";
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  });
  node("checks-rows").replaceChildren(...rows);
}

async function selectStep(step, requestedMode=viewMode) {
  const request = ++chartRequest;
  const report = active;
  try {
    const [original, trial] = await Promise.all([
      loadWaveform(report.id, "original-waveform.csv",report.waveformHeader),
      step?.waveform ? loadWaveform(report.id, step.waveform,report.waveformHeader) : [],
    ]);
    if (request !== chartRequest) return;
    if (trial.length && (original.length !== trial.length || original.some(([f], i) => f !== trial[i][0]))) {
      throw new Error("两条波形的采样频点不一致。");
    }
    const difference = trial.map(([f, value], i) => [f, Math.abs(original[i][1] - value)]);
    const sweep = step?.sweep;
    const phase = report.waveformHeader ? step?.phase : undefined;
    const phaseDiff = phase ? trial.map(([f,,v],i)=>[f,phaseDistance(original[i][2],v)]) : [];
    if (phase) {
      const peak=phaseDiff.find(([f])=>f===phase.hz);
      if (phaseDiff.length!==sweep.samples || !peak || Math.abs(peak[1]-phase.delta)>1e-7 ||
        Math.abs(Math.max(...phaseDiff.map(p=>p[1]))-phase.delta)>1e-7) throw Error("相位曲线与判定记录不符。");
    }
    renderChecks(step);
    showScreening(step);
    assign("step-reason",step?step.ref+" · "+step.reason:"");
    const check=report.format==="decision-080" && requestedMode==="gain" && picture?.frequency===report.original.checks[0].hz
      ?report.original.checks[0]:report.measurement;
    picture = { original, trial, difference, phaseDiff, phase, step, response:step?.response??report.original.response,
      cutoff:check.minDb, frequency:check.hz, sweep };
    explainTrial(step);
    document.querySelectorAll(".trace-row, .turn-options button, #trial-choice button").forEach(row =>
      row.setAttribute("aria-pressed", String(row.dataset.ref === (step?.ref ?? ""))));
    node("jump-secondary").hidden = report.format!=="decision-080";
    assign("jump-test",report.format==="decision-080"?"1 kHz":"验收频点");
    node("chart-placeholder").hidden = true;
    canvas.hidden = node("legend").hidden = node("chart-controls").hidden = node("chart-modes").hidden = false;
    node("show-delta").disabled = !sweep;
    node("jump-peak").hidden = !sweep;
    node("candidate-csv").hidden = !step?.waveform;
    if (step?.waveform) {
      node("candidate-csv").href=artifact(report.id,step.waveform);
      node("candidate-csv").download=step.waveform;
    }
    slider.max = original.length - 1;
    slider.disabled = false;
    chartMode(requestedMode);
    if (pinnedHz===null && viewMode==="gain" && sweep && !sweep.passed && !hasPlan(report.model)) goToFrequency(sweep.atHz);
  } catch (error) {
    if (request !== chartRequest) return;
    if (!picture) {
      assign("chart-placeholder", "波形读取失败。请从试删记录重新选择，或下载完整证据查看原始文件。");
    }
    status(error.message, true);
    node("graph-note").classList.toggle("plot-error",true);
    assign("graph-note",error.message+(picture?" 当前仍显示上次成功读取的波形。":""));
  }
}

function traceRow(step, original) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "trace-row";
  row.dataset.ref = step?.ref ?? "";
  row.setAttribute("aria-pressed", "false");
  const heading = document.createElement("span");
  const title = document.createElement("b");
  title.className = "trace-ref";
  title.textContent = step?.ref ?? "基线";
  heading.append(title);
  if (step) {
    const tag = document.createElement("span");
    tag.className = "status " + step.decision;
    tag.textContent = active.format==="decision-080"
      ? {accepted:"采纳",alternative:"备选",rejected:"拒绝"}[step.decision]
      : active.format==="active-070"
      ? (step.decision==="accepted" ? "候选" : "拒绝") : labels[step.decision];
    heading.append(tag);
  }
  const gain = document.createElement("span");
  gain.className = "trace-gain";
  gain.textContent = db(step ? step.db : original.db);
  row.append(heading, gain);
  if (step && active.format!=="decision-080") {
    const reason = document.createElement("span");
    reason.className = "trace-reason";
    reason.textContent = step.reason+(step.phase?.passed?" · 最大相差 "+degrees(step.phase.delta):"");
    row.append(reason);
  }
  row.addEventListener("click", () => compact.matches ? inspectTurn(step,viewMode) : selectStep(step));
  return row;
}

function showScreening(step) {
  node("screen-panel").hidden=!step?.ranking;
  if(!step?.ranking) return;
  const m=active.measurement;
  assign("screen-note","本轮先复算 "+step.ranking.length+" 条候选支路，选择 "+step.ref+
    " 写入工程复验。增益容差 "+db(m.toleranceDb)+"，相位容差 "+m.phaseToleranceDeg+"°。");
  node("screen-rows").replaceChildren(...step.ranking.map(item=>{
    const tr=document.createElement("tr");
    if(item.ref===step.ref) tr.className="inspected";
    for(const v of [item.ref+(item.ref===step.ref?" · 本次试删":""),db(item.db,5),degrees(item.deg),item.ok?"通过":"未通过"]) {
      const td=document.createElement("td");td.textContent=v;tr.append(td);
    }
    return tr;
  }));
}

let analysisOpen=!!archive?.insight, analysisURL;
const strategyNames={greedy:"单支路排序",linear:"线性岭回归",pairwise:"交互项岭回归"};
function switchView(open) {
  const enabled=!!active.network?.analysis;
  node("views").hidden=!enabled;
  analysisOpen=open && enabled;
  node("show-work").setAttribute("aria-pressed",String(!analysisOpen));
  node("show-reason").setAttribute("aria-pressed",String(analysisOpen));
  node("insight").hidden=!analysisOpen;
  node("work").hidden=analysisOpen;
  node("results").classList.toggle("explaining",analysisOpen);
  node("present").hidden=analysisOpen || !active.network;
  if(!analysisOpen && picture) redraw();
}
node("show-work").addEventListener("click",()=>switchView(false));
node("show-reason").addEventListener("click",()=>switchView(true));

function explainBranch(ref) {
  const {base,branches}=active.network.analysis, {subsets,total,measurement:m}=active.minimum;
  const i=branches.findIndex(b=>b.ref===ref), b=branches[i];
  const candidate=subsets[base^(1<<i)], restore=!!(base&(1<<i));
  const action=(restore?"恢复 ":"再删 ")+ref;
  for(const button of node("branch-options").children)
    button.setAttribute("aria-pressed",String(button.dataset.ref===ref));
  drawNetwork({removed:candidate.removed},ref);
  const selected=node("inspect-net").querySelector(".inspecting");
  if(selected) {
    const pane=node("inspect-net").parentElement;
    const rect=selected.getBoundingClientRect(), box=pane.getBoundingClientRect();
    if(rect.right>box.right || rect.left<box.left) pane.scrollLeft+=(rect.left+rect.right-box.left-box.right)/2;
  }
  assign("inspect-legend","红叉表示断开。幅相偏差对照原始 "+active.baseline.parts.length+" 件版，工程下载仍为 "+active.finalPartCount+" 件版。");
  const ok=candidate.feasible;
  node("impact").classList.toggle("blocked",!ok);
  assign("impact-kicker",action+"  /  "+(active.finalPartCount+(restore?1:-1))+" 件");
  assign("impact-title",ok?"仍能复现原问题":"无法保持原验收结果");
  const changes=candidate.changed.map(id=>{
    const check=active.original.checks.find(c=>c.id===id);
    const before=subsets[base].checks.find(c=>c.id===id);
    const after=candidate.checks.find(c=>c.id===id);
    const labels={pass:"通过",fail:"超差",invalid:"参考失效"};
    return hz(check.hz)+" "+check.label+"从"+labels[before.status]+"变为"+labels[after.status]+
      "（"+db(before.db,4)+" → "+db(after.db,4)+"）。";
  });
  if(!candidate.checks && (candidate.db<m.minDb)!==active.original.failed)
    changes.push(hz(m.hz)+" 原有超差消失，增益变为 "+db(candidate.db,4)+"。");
  if(candidate.maxDeviationDb>m.toleranceDb) changes.push(hz(candidate.atHz)+" 增益差超限。");
  if(!candidate.phase.passed) changes.push(hz(candidate.phase.hz)+" 相位差超限。");
  assign("impact-check",changes.join("") || "原有判定保持不变，整段扫频的幅相偏差均在容差内。");
  const meters=[["最大增益差",candidate.maxDeviationDb,m.toleranceDb," dB"],["最大相位差",candidate.phase.delta,m.phaseToleranceDeg,"°"]];
  node("impact-meters").replaceChildren(...meters.map(([name,value,limit,unit])=>{
    const row=document.createElement("div"), title=document.createElement("span"),number=document.createElement("strong"),bar=document.createElement("progress");
    title.textContent=name;
    number.textContent=value.toFixed(5)+" / "+limit+unit;
    bar.max=1;bar.value=limit?Math.min(1,value/limit):Number(value>0);
    bar.setAttribute("aria-label",name+"占容差比例");
    row.className=value>limit?"over":"";
    row.append(title,number,bar);return row;
  }));
  const message=b.kind==="required"?"不含 "+ref+" 的 "+total/2+" 种组合全部被拒绝。":
    b.kind==="free"?"逐对比较 "+total/2+" 组，单独切换 "+ref+" 从未改变复现判定。":
    "有 "+b.without+" 种合格组合不含 "+ref+"。它能否删除取决于其他支路。";
  const ideal=active.network.nodes[0].branches.some(p=>p.ref===ref);
  assign("impact-evidence",message+(ideal?"理想源固定输入电压，输入电流未验收。":"仅适用于本次电路和验收条件。"));
}

function renderAnalysis() {
  if(analysisURL) {URL.revokeObjectURL(analysisURL);analysisURL=undefined;}
  switchView(analysisOpen);
  const a=active.network?.analysis;
  if(!a) return;
  const {branches,base,search}=a,{total,feasible,subsets,minimumParts}=active.minimum;
  assign("scope-count",feasible+" / "+total+" 种组合合格");
  assign("insight-intro","以 "+active.finalPartCount+" 件版为起点，点选任一旁路，查看只改变这一处的结果。");
  const kinds={required:"必留",conditional:"有条件",free:"可删"};
  node("branch-options").replaceChildren(...branches.map(b=>{
    const btn=document.createElement("button"),category=document.createElement("span");
    btn.type="button";btn.dataset.ref=b.ref;btn.className=b.kind;
    category.textContent=kinds[b.kind];
    btn.append(b.ref,category);
    btn.addEventListener("click",()=>explainBranch(b.ref));
    return btn;
  }));
  const priority=i=>{
    const s=subsets[base^(1<<i)];
    return [s.feasible?0:1,s.changed.length,s.phase.delta];
  };
  const order=branches.map((_,i)=>i).sort((i,j)=>{
    const x=priority(i),y=priority(j);
    return y[0]-x[0] || y[1]-x[1] || y[2]-x[2];
  });
  explainBranch(branches[order[0]].ref);
  const rows=[];
  if(!search) {
    assign("budget-note","逐一仿真 "+total+" 种支路组合，"+feasible+" 种满足全部复现条件。");
    node("model-list").replaceChildren();
  } else {
  assign("budget-note",(archive?"归档数据逐轮回放":"本机逐轮仿真")+" · 每种策略先看 "+search.singles+
    " 个单删结果，再提议最多 3 组。共查验 "+search.unique+" 种不同组合。完整核验仍覆盖 "+total+" 种。");
  node("model-list").replaceChildren(...search.models.map(model=>{
    const block=document.createElement("div"), name=document.createElement("h3"), value=document.createElement("strong"), detail=document.createElement("small");
    const count=active.baseline.parts.length-model.removed.length;
    name.textContent=strategyNames[model.id];
    value.textContent=count+" 件";
    const hit=model.rounds.find(t=>t.feasible && t.removed.length===model.removed.length);
    const first=!model.removed.length?0:search.singles+(hit?.round??0);
    detail.textContent="查 "+model.queries+" 组 · "+(count!==minimumParts?"多留 "+(count-minimumParts)+" 件":
      first?"第 "+first+" 组达到最小":"原版已最小");
    block.append(name,value,detail);
    for(const trial of model.rounds) {
      const row=document.createElement("tr");
      for(const text of [name.textContent,trial.round,trial.removed.join("、"),trial.score?.toFixed(3)??"—",
        trial.risk.toFixed(3),trial.feasible?"合格":"拒绝"]) {
        const cell=document.createElement("td");cell.textContent=text;row.append(cell);
      }
      rows.push(row);
    }
    return block;
  }));
  }
  node("rounds").open=false;node("rounds").hidden=!rows.length;
  node("round-data").replaceChildren(...rows);
  const record={mode:archive?"replay":"local",measurement:active.measurement,selected:active.accepted,
    minimum:active.minimum,...a};
  analysisURL=URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:"application/json"}));
  node("search-json").href=analysisURL;
}

function renderMinimum(minimum) {
  node("minimum").hidden = !minimum;
  if (!minimum) return;
  node("minimum-project").hidden = node("minimum-evidence").hidden = true;
  node("build-minimum").hidden = node("build-minimum").disabled = false;
  node("minimum-action").hidden = minimum.gap === 0 || !!pair;
  assign("build-progress","");
  const { gap, minimumParts, total, feasible, best, samples, subsets } = minimum;
  assign("minimum-title", "最少保留 " + minimumParts + " 件 · " +
    (gap ? "当前方案多留 " + gap + " 件" : "当前方案已达到最小规模"));
  assign("minimum-description", "固定各级滤波元件，核对 " + total + " 种可试删旁路组合（含原版），" +
    feasible + " 种保持验收状态且 " + samples + " 点扫频均在容差内。组合复算单独计数。");
  const choice=pair?.compact.accepted ?? (gap ? best[0] : active.accepted);
  assign("minimum-example", choice.length ? (pair?"最小方案删去 ":"最小方案之一可删除 ")+choice.join("、")+
    (pair?"。工程和证据下载跟随上方所选方案。":"。上方下载对应本轮实际试删结果。") : "没有可以删除的接地电阻。");
  node("shortlist").hidden=!pair || pair.compact.choices.length<2;
  if(!node("shortlist").hidden) {
    const byRef=new Map(pair.compact.minimum.subsets.map(row=>[row.removed.join(),row]));
    node("choice-rows").replaceChildren(...pair.compact.choices.map(({removed,ratio},i)=>{
      const item=byRef.get(removed.join()), row=document.createElement("tr");
      for(const value of [(i?"":"推荐 · ")+removed.join("、"),db(item.maxDeviationDb,5),degrees(item.phase.delta)]) {
        const cell=document.createElement("td");cell.textContent=value;row.append(cell);
      }
      const cell=document.createElement("td"), bar=document.createElement("meter");
      bar.min=0;bar.max=1;bar.value=ratio;bar.setAttribute("aria-label","容差占用");
      cell.append(bar,(ratio*100).toFixed(1)+"%");row.append(cell);
      return row;
    }));
  }
  const names = new Map(active.original.checks?.map(c=>[c.id,c.label]));
  node("minimum").querySelector("details").open = false;
  node("minimum-rows").replaceChildren(...subsets.map(s => {
    const row = document.createElement("tr");
    const issues = s.changed.map(id=>names.get(id) ?? id);
    if (s.maxDeviationDb > minimum.measurement.toleranceDb) issues.push("扫频超差");
    if(s.phase && !s.phase.passed) issues.push("最大相差 "+degrees(s.phase.delta));
    if (!issues.length && !s.feasible) issues.push("原超差消失");
    if (s.feasible) row.className = "feasible";
    for (const value of [s.removed.join("、") || "原版",db(s.maxDeviationDb,6),hz(s.atHz),
      s.feasible ? "符合要求" : "拒绝 · " + issues.join("、")]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  }));
}

function displayVersion(kind) {
  if(!pair || active===pair[kind]) return;
  const previousMode=viewMode;
  active=pair[kind];
  renderReport(previousMode);
}

function showPair(trial,compact) {
  pair={trial,compact:{...compact,title:trial.title}};
  active=pair.compact;
  renderReport();
}
node("version-trial").addEventListener("click",()=>displayVersion("trial"));
node("version-min").addEventListener("click",()=>displayVersion("compact"));

function versionSummary() {
  node("versions").hidden=!pair;
  if(!pair) return;
  const {trial,compact}=pair, selected=active===compact;
  assign("version-trial","逐次试删 · "+trial.finalPartCount+" 件");
  assign("version-min","最小方案 · "+compact.finalPartCount+" 件");
  node("version-trial").setAttribute("aria-pressed",String(!selected));
  node("version-min").setAttribute("aria-pressed",String(selected));
  const choices=compact.choices;
  const explanation=selected ? (choices.length>1 ? choices.length+" 种最小方案中，容差占用最低 "+
    (choices[0].ratio*100).toFixed(1)+"%" : "已独立复验唯一的最小方案") :
    "已试删 "+trial.steps.length+" 次，比最小方案多 "+trial.minimum.gap+" 件";
  assign("version-note",explanation+"。当前下载 "+active.finalPartCount+" 件版。");
  if(archive) {
    for(const [id,file] of [["download","project.zip"],["evidence-link","evidence.zip"],["report-link","result.json"]])
      node(id).download=active.finalPartCount+"-parts-"+file;
  }
}

async function buildMinimum(run,automatic=false) {
  node("build-minimum").disabled = true;
  const progress="试删后保留 "+run.finalPartCount+" 件，正在独立重建并复验 "+run.minimum.minimumParts+" 件方案…";
  assign("build-progress",progress);
  if(automatic) {notice(progress);status(progress)}
  try {
    const response = await fetch("/api/minimum/" + run.id, {
      method:"POST", headers:{"Content-Type":"application/json"}, body:"{}",
    });
    const data = await response.json();
    if (run !== active) return;
    if (!response.ok) throw new Error(data.error || "生成失败");
    if(run.waveformHeader && data.view) {
      showPair(run,{...data.view,id:data.id});
      if(!automatic) {
        node("versions").scrollIntoView({block:"center"});
        notice("最小工程已独立复验，可切换两份方案。",true);
      }
      return true;
    }
    for (const [id,file] of [["minimum-project","project.zip"],["minimum-evidence","evidence.zip"]]) {
      node(id).href = artifact(data.id,file);
      node(id).hidden = false;
    }
    node("build-minimum").hidden = true;
    assign("build-progress",data.finalParts + " 件方案复验通过，独立于上方试删结果。");
    return true;
  } catch (error) {
    if (run === active) {
      assign("build-progress",error.message);
      if(automatic) {
        const message="逐次试删已完成，最小工程生成失败。可在下方重试。"+error.message;
        status(message,true);notice(message);
      }
    }
    return false;
  } finally {
    if (run === active) node("build-minimum").disabled = false;
  }
}
node("build-minimum").addEventListener("click",()=>buildMinimum(active));

function decisionNotice(data) {
  const {oracle,gap,assessment} = data;
  notice("八条支路共 "+oracle.total+" 种组合，"+oracle.feasible+" 种符合条件。最少保留 "+oracle.minimum+
    " 件，共 "+oracle.best.length+" 种最小方案。本次"+(gap?"多保留 "+gap+" 件":"达到最小规模")+
    "，最大增益差 "+db(assessment.gain.delta,4)+"，最大相差 "+assessment.phase.delta.toFixed(4)+"°。",true);
}

function decisionReport(data) {
  const {assessment,thresholds,history,retained,removed} = data;
  const checks = (trial,key) => trial.tests.map(t=>({
    id:String(t.hz),label:"增益",hz:t.hz,minDb:t.minDb,db:t[key],status:t[key]<t.minDb?"fail":"pass",
  }));
  const test = assessment.tests[1];
  let number = 0;
  const steps = history.flatMap(row=>row.trials.map(t=>({
    part:t.ref, removed:t.removed, phase:{...t.phase,limit:thresholds.phaseToleranceDeg},
    ref:"第"+row.turn+"轮 · "+t.ref, waveform:"trial-"+(++number)+"-waveform.csv",
    decision:row.chosen===t.ref?"accepted":t.accepted?"alternative":"rejected",
    db:t.tests[1].after, checks:checks(t,"after"),
    reason:(t.reasons.join("、") || (row.chosen===t.ref?"符合全部判据":"同轮另一个方案偏差更小或并列")) +
      " · 最大相差 "+t.phase.delta.toFixed(4)+"° · 累计试删 "+t.removed.join("、"),
    sweep:{samples:201,toleranceDb:thresholds.gainToleranceDb,maxDeviationDb:t.gain.delta,
      atHz:t.gain.hz,passed:t.gain.delta<=thresholds.gainToleranceDb}
  })));
  return {...data,title:"三级 RC 低通",
    source:{type:"sample"},measurement:{hz:test.hz,minDb:test.minDb,sweep:{scale:"dec"}},
    baseline:{...data.baseline,parts:[...data.ladder.backbone,...data.ladder.capacitors,...data.ladder.resistors]},
    original:{db:test.before,failed:test.before<test.minDb,checks:checks(assessment,"before")},
    current:{db:test.after},accepted:removed,finalPartCount:retained,steps};
}

async function inspectTurn(step,mode) {
  await selectStep(step,mode);
  node("plot-panel").scrollIntoView?.({block:"nearest"});
}

// Match a previously feasible branch to its later rejection. Live runs can follow a different order.
function compareTurns(report) {
  const panel=node("turn-compare");
  panel.hidden=true;
  node("turn-options").replaceChildren();
  if (report.format!=="decision-080" || !report.waveformHeader) return;
  const alternatives=new Map();
  const selected=report.steps.findLast(step=>step.decision==="accepted");
  for (const next of report.steps) {
    if (next.decision==="alternative") alternatives.set(next.part,next);
    const prior=alternatives.get(next.part);
    if (!prior || next.decision!=="rejected" || !selected) continue;
    const added=next.removed.filter(ref=>!prior.removed.includes(ref));
    const changed=next.checks.filter((c,i)=>c.status!==prior.checks[i].status);
    const impacts=changed.map(c=>hz(c.hz)+" 的超差消失");
    if (!next.sweep.passed) impacts.push("增益差超过 "+db(next.sweep.toleranceDb));
    if (next.phase.delta>next.phase.limit) impacts.push("相位差超过 "+next.phase.limit+"°");
    assign("turn-title","为什么这次要保留 "+next.part+"？");
    assign("turn-explanation","两次试删之间已删去 "+added.join("、")+"。再删 "+next.part+"，"+impacts.join("，")+"。");
    node("turn-options").replaceChildren(...[prior,next].map(step=>{
      const button=document.createElement("button");
      button.type="button";
      button.dataset.ref=step.ref;
      const title=document.createElement("b");
      title.textContent=step.ref+(step===prior?" · 备选":" · 拒绝");
      const note=document.createElement("span");
      const metrics=changed.map(c=>hz(c.hz)+" 增益 "+db(step.checks.find(k=>k.id===c.id).db,5));
      if (!next.sweep.passed) metrics.push("最大增益差 "+db(step.sweep.maxDeviationDb,4));
      metrics.push("最大相差 "+degrees(step.phase.delta));
      note.textContent=metrics.join("　");
      if (step===next) note.className="changed";
      button.append(title,note);
      button.addEventListener("click",()=>inspectTurn(step,next.phase.delta>next.phase.limit?"phase":!next.sweep.passed?"delta":"gain"));
      return button;
    }));
    node("return-selected").onclick=()=>inspectTurn(selected,"gain");
    panel.hidden=false;
    return;
  }
}

function showProposals(report) {
  node("model-trace").hidden = node("model-turns").hidden = false;
  assign("model-name","查看 "+report.history.length+" 轮提议与取舍");
  node("model-turns").replaceChildren(...report.history.map(row=>{
    const line = document.createElement("li");
    line.textContent = row.chosen ? "采纳 "+row.chosen : "本轮未删减";
    for (const p of row.proposals) {
      const reason = document.createElement("p");
      const name = reviewerName(p.name);
      reason.textContent = name+" · "+(p.error ? (p.error==="request_failed"?"请求失败":"无效提议")
        : (p.ref ?? "停止")+" · "+p.reason)+(p.attempts>1?"（已重试）":"");
      line.append(reason);
    }
    return line;
  }));
}

function activeReport(data) {
  const base = data.combinations[0], chosen = data.combinations[data.selected.mask];
  const steps = data.combinations.slice(1).map(c => ({
    ref:c.removed.join(" + "), db:c.vendor.db, sweep:c.vendor.sweep, waveform:c.waveform,
    decision:c.accepted ? "accepted" : "rejected",
    reason:"理想跟随器 " + db(c.ideal.db,3) + " · 回放相位最大偏差 " +
      c.vendor.maxPhaseDeg.toFixed(2) + "° · " + c.warnings.length + " 条告警",
  }));
  return {...data, title:"Sallen-Key 有源低通", source:{type:"active-070"},
    original:base.vendor, current:chosen.vendor, accepted:chosen.removed,
    finalPartCount:data.handoff.parts.length, steps};
}

let canReview=false;
const hasPlan=model=>["recorded","deepseek-live"].includes(model?.mode);
function updateReview() {
  node("review-deep").hidden=!canReview || active?.model?.mode!=="recorded";
}
node("review-deep").addEventListener("click",async()=>{
  if(!canReview || localButton.disabled || active?.model?.mode!=="recorded" ||
    !confirm("将向 DeepSeek 官方接口发送当前内置案例的元件、测量条件和问题，调用一次，可能产生费用。继续吗？")) return;
  const label=active.model.label;
  localButton.disabled=node("parameters").disabled=node("review-deep").disabled=true;
  node("second-opinion").hidden=false;
  assign("second-opinion","正在请求 DeepSeek，随后重新仿真…");
  try {
    const response=await fetch("/api/run",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({caseId:"gpt-"+label,strategy:"deepseek"})});
    const data=await response.json();
    if(!response.ok) throw Error(data.error);
    active=data;
    renderReport();
  } catch(error) {assign("second-opinion",error.message+" 当前仍显示 GPT 历史方案。")}
  finally {localButton.disabled=node("parameters").disabled=node("review-deep").disabled=false}
});
function renderProposal(model) {
  const enabled=hasPlan(model);
  node("results").classList.toggle("sample-plan",enabled);
  node("inference").hidden=node("case-library").hidden=!enabled;
  if(!enabled) return;
  updateReview();
  const live=model.mode==="deepseek-live";
  assign("proposal-model",live?"DeepSeek":"GPT");
  assign("proposal-source",live?"本次提议":"历史提议 · 0.3.0");
  node("second-opinion").hidden=!live;
  if(live) assign("second-opinion","GPT 历史顺序 "+active.historical.order.join(" → ")+"。DeepSeek 本次理由  "+model.reason);
  assign("proposal-order",model.order.join(" → "));
  node("proposal-raw").href=artifact(active.id,"model-reply.json");
  for(const letter of ["A","B","C"])
    node("sample-"+letter).setAttribute("aria-current",letter===model.label?"page":"false");
  node("trial-choice").replaceChildren(...[null,...active.steps].map((step,index)=>{
    const button=document.createElement("button");
    button.type="button";
    button.dataset.ref=step?.ref??"";
    const additional=step && active.steps.slice(0,index-1).some(trial=>trial.decision==="accepted");
    button.textContent=step?(additional?"再试删 ":"试删 ")+step.ref:"原始电路";
    button.className=step?.decision??"baseline";
    button.addEventListener("click",()=>selectStep(step,step?.sweep && model.label==="B"?"delta":"gain"));
    return button;
  }));
  assign("trial-outcome","");
  assign("trial-finding","正在读取原始电路…");
}
function explainTrial(step) {
  if(!hasPlan(active.model)) return;
  const point=hz(active.measurement.hz);
  const sweep=step?.sweep;
  let outcome, detail;
  if (!step) {
    outcome="先看原始电路";
    detail=active.steps.length ?
      "点「试删 "+active.steps[0].ref+"」，看原来的超限能否保留。" : "当前没有试删记录。";
  } else if (step.decision==="accepted") {
    outcome="可以删 "+step.ref;
    detail="原来的超限仍能复现，"+sweep.samples+" 个频点的最大增益差为 "+db(sweep.maxDeviationDb,4)+"。";
  } else {
    outcome="必须保留 "+step.ref;
    if (!sweep) {
      detail="删去会影响测量通路，程序保留该元件。";
    } else if (active.model.label==="B") {
      detail=point+" 仍然超限，但 "+hz(sweep.atHz)+" 的差值为 "+db(sweep.maxDeviationDb,4)+"，超过 "+db(sweep.toleranceDb)+" 的容差。";
    } else {
      detail=point+" 的增益从 "+db(active.original.db)+" 升到 "+db(step.db)+"，原来的超限消失了。";
    }
  }
  assign("trial-outcome",outcome);
  assign("trial-finding",detail);
  node("trial-reading").dataset.result=step?.decision??"baseline";
}
function renderReport(preferredMode) {
  const { id, title, source, measurement, original, baseline, current, steps, accepted, finalPartCount, planSource, model, modelTurns, comparison } = active;
  setPin(null);
  versionSummary();
  renderProposal(model);
  renderMinimum(active.minimum);
  const replay = comparison?.mode === "replay";
  const shortTitle=hasPlan(model)?{
    A:"示例 · 哪些电阻可以删？",
    B:"示例 · 只看一个频点够吗？",
    C:"示例 · 哪些元件不能动？",
  }[model.label]:null;
  assign("report-title",shortTitle?"缩小电路，保留原来的故障":((archive && original.response?"四级 RC 带通":title) + (replay ? " · 历史回放" : "")));
  node("present").hidden=!active.network;
  if(active.network) steps.forEach((step,i)=>{step.removed=active.network.open[i]});
  const dual = active.format === "decision-080";
  const isFilter = active.format === "active-070";
  assign("trace-note","选择记录查看波形");
  assign("trace-heading", planSource==="exhaustive"?"组合复验":isFilter ? "独立删减组合" : "试删记录");
  const origin = model?.mode==="deepseek-live"?"DeepSeek 本次提议 "+model.label : model?.mode==="recorded"?"GPT 历史提议 "+model.label : archive ? (pair?(original.response?"高通 × 1 · 低通 × 3":"三级 RC 离线对照"):dual?"双规则离线回放":"幅相验收离线回放") : dual ? (active.mode==="live"?"双模型决策":"双规则离线试删") : isFilter ? "OPAx333 历史回放" : source.type === "spice-ac"
    ? "交流网表 · " + (measurement.sweep.scale === "dec" ? "对数" : "线性") + measurement.sweep.points + " 点"
    : comparison || source.type === "sample" ? "自建样板" : "导入工程";
  assign("report-subtitle", origin + " · " + hz(measurement.hz) +
    " · 增益下限 " + db(measurement.minDb) + (isFilter ? " · 四组对照" : dual ? " · " + steps.length + " 次试删" : steps.length ? " · " + strategies[planSource] : ""));
  if (shortTitle) {
    assign("report-subtitle","找出哪些元件可以去掉，交付一个还能复现超限的嘉立创工程。");
    assign("trial-case",shortTitle);
    assign("trial-problem","原始电路在 "+hz(measurement.hz)+" 的增益是 "+db(original.db)+"，低于 "+db(measurement.minDb)+" 的要求。");
  }
  const precision=dual || active.waveformHeader || hasPlan(model) ? 4 : 2;
  assign("baseline-value", db(original.db,precision));
  assign("selected-value", db(current.db,precision));
  assign("part-count", baseline.parts.length + " → " + finalPartCount);
  const decision = node("decision");
  decision.className = "decision" + (!original.failed ? " neutral" : accepted.length ? "" : " warning");
  assign("verdict", !original.failed ? "基线已经达标" : accepted.length ? "可保留精简版" : "保留原工程");
  assign("verdict-note", !original.failed ? "无需启动试删" : accepted.length ? "删去 " + accepted.join("、") + " 后仍可复现超限" :
    steps.length ? "本轮候选均未获接受" : "未识别到可试删支路");

  if (hasPlan(model)) {
    assign("verdict",accepted.length ? "交付方案 · 删去 "+accepted.join("、") : "交付方案 · 保留原工程");
    const kept=steps.filter(step=>step.decision!=="accepted").map(step=>step.ref);
    assign("verdict-note", (kept.length?"保留 "+kept.join("、")+"，":"")+hz(measurement.hz)+" 增益仍低于下限");
  }
  if(planSource==="exhaustive") assign("verdict","最小方案复验通过");
  if (dual && (active.degraded || active.stop==="incomplete")) {
    decision.className = "decision warning";
    assign("verdict",active.stop==="incomplete"?"决策未完成":"模型响应不完整");
    assign("verdict-note",accepted.length?"已验证删减 "+accepted.join("、"):"暂时保留原工程");
  } else if (dual && !steps.length) {
    assign("verdict-note","两方均建议停止");
  }
  if (isFilter) {
    decision.className = "decision warning";
    assign("verdict","求解待复核");
    assign("verdict-note","仅删 " + accepted.join("、") + " · 保留原告警");
  }
  for (const [link, file] of [["download", "project.zip"], ["evidence-link", "evidence.zip"],
    ["report-link", "result.json"], ["baseline-csv", "original-waveform.csv"]]) node(link).href = artifact(id, file);
  node("summary").hidden = node("report-tools").hidden = node("trace-note").hidden = node("data-links").hidden = false;
  node("report-tools").open=!shortTitle;
  node("model-trace").hidden = !model && !modelTurns;
  node("model-trace").open = false;
  for (const id of ["model-reason", "model-input", "model-output"]) node(id).hidden = !model;
  node("model-turns").hidden = !modelTurns;
  if (dual) showProposals(active);
  if (model) {
    assign("model-name", model.name + " · 查看模型提议");
    assign("model-reason", (model.mode==="recorded"?"GPT 历史原话  ":"模型原话：") + model.reason);
    node("model-input").href = artifact(id, "model-input.txt");
    node("model-output").href = artifact(id, "model-reply.json");
  }
  if (modelTurns) {
    assign("model-name", modelTurns[0].name + " · 查看各轮提议");
    node("model-turns").replaceChildren(...modelTurns.map((turn, index) => {
      const line = document.createElement("li");
      line.textContent = (turn.ref || "停止试删") + " · " + turn.reason + " ";
      for (const [label, suffix] of [["本轮输入", "input.txt"], ["原始回复", "reply.json"]]) {
        const link = document.createElement("a");
        link.textContent = label;
        link.href = artifact(id, "model-turn-" + (index + 1) + "-" + suffix);
        line.append(link);
      }
      return line;
    }));
  }
  node("comparison").hidden = !comparison;
  node("checks-panel").hidden = true;
  if (comparison) {
    assign("comparison-note", "每种策略最多试删 " + comparison.trialBudget + " 次。复算次数包含基线，交接复验单独执行。");
    const benefit = comparison.modelBenefit;
    node("comparison-benefit").hidden = !benefit;
    if (benefit) {
      const {ruleStrategy, partsSaved, simulationsSaved} = benefit;
      const describe = (difference, unit, tie) => difference===0 ? tie :
        (difference>0?"少 ":"多 ")+Math.abs(difference)+" "+unit;
      const modelLabel = replay ? "历史 AI 提议" : "本轮 AI 提议";
      assign("comparison-benefit", modelLabel+"较最佳规则（"+strategies[ruleStrategy]+"）"+
        describe(partsSaved,"件","保留件数相同")+"，"+describe(simulationsSaved,"次复算","复算次数相同")+"。");
    }
    node("comparison-json").href = artifact(id, "comparison.json");
    node("comparison-rows").replaceChildren(...comparison.outcomes.map(result => {
      const row = document.createElement("tr");
      for (const [index, text] of [replay && result.strategy === "adaptive" ? "AI 历史回放" : strategies[result.strategy], result.initialParts + " → " + result.finalParts,
        String(result.simulations), db(result.maxDeviationDb, 3), !original.failed ? "基线已达标" : result.reproduced ? "一致" : "不一致", String(result.gap ?? "—")].entries()) {
        const cell = document.createElement(index === 0 ? "th" : "td");
        if (index === 0) cell.scope = "row";
        cell.textContent = text;
        row.append(cell);
      }
      return row;
    }));
  }

  const list = node("steps");
  showScores(active);
  compareTurns(active);
  list.className = dual ? "trace-group dual-list" : "trace-group";
  list.replaceChildren(...[null, ...steps].map(step => traceRow(step, original)));
  picture = undefined;
  waveforms.clear();
  node("screen-panel").hidden=node("response").hidden=true;
  viewMode = preferredMode ?? (original.response?"gain":dual || active.waveformHeader ? "phase" : "gain");
  node("schematic").hidden=true;
  node("chart-frame").hidden=false;
  node("step-reason").hidden=true;
  assign("graph-note","正在读取波形");
  assign("chart-heading","交流扫频");
  list.scrollTop=0;
  canvas.hidden = node("legend").hidden = node("chart-controls").hidden = node("chart-modes").hidden = node("candidate-csv").hidden = true;
  assign("chart-placeholder", "正在读取波形");
  node("chart-placeholder").hidden = false;
  renderAnalysis();
  const recorded=hasPlan(model);
  selectStep(recorded?null:retainedStep(),viewMode);
}

let upload,reading=false,revision=0,sourceMode="sample";
const localFields=["input","output","hz","minDb","toleranceDb","acceptance","order"];
const fieldValues={};
function rememberSource(next) {
  if(sourceMode===next || !form.elements.input) return;
  fieldValues[sourceMode]=Object.fromEntries(localFields.map(k=>[k,form.elements[k].value]));
  const defaults={input:"VIN",output:"VOUT",hz:"1000",minDb:"-18",toleranceDb:"0.1",acceptance:"",order:""};
  for(const [key,value] of Object.entries(fieldValues[next]??defaults)) form.elements[key].value=value;
  sourceMode=next;
}

function resetUpload() {
  ++revision;
  reading=false;
  upload=undefined;
  node("net-summary").hidden=true;
  node("net-file").value="";
  assign("net-error","");
  switchSource();
}

async function inspectFile(file,example) {
  if(localButton.disabled || form.elements.source.value!=="import" || archive) return;
  resetUpload();
  const ticket=revision;
  reading=true;
  form.elements.project.value="";
  assign("net-error","正在核对网表…");
  status("");
  if(active) notice("网表已更改。当前显示上一次复验结果。");
  try {
    if(!file || !/\.cir$/i.test(file.name) || file.size>65536) throw Error("请选择 64 KiB 以内的 .cir 文件");
    const bytes=new Uint8Array(await file.arrayBuffer());
    const source={name:file.name,base64:btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(""))};
    const response=await fetch("/api/inspect",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({upload:source})});
    const info=await response.json();
    if(ticket!==revision) return;
    if(!response.ok) throw Error(info.error||"无法解析该文件");
    upload=source;
    const {startHz,stopHz,points}=info.sweep;
    assign("net-name",source.name);
    assign("net-route",info.levels.join(" → "));
    const protectedR=info.stages.filter(s=>s.type==="high").map(s=>s.ground);
    assign("net-stages",info.stages.map(s=>s.type==="high"?"高通":"低通").join(" → ")+
      (protectedR.length?" · 固定回流电阻 "+protectedR.join("、"):""));
    assign("net-sweep",info.parts+" 件 · "+info.branches.length+" 条旁路 · "+points+" 点，"+hz(startHz)+" – "+hz(stopHz));
    for(const k of ["input","output","hz"]) form.elements[k].value=info[k];
    for(const k of ["acceptance","order"]) form.elements[k].value="";
    if(example) {
      const three=example==="three-stage", band=example==="bandpass";
      form.elements.minDb.value=band?"-9":three?"-30":"-18";
      form.elements.toleranceDb.value="0.1";
      form.elements.phaseLimit.value="0.2";
      form.elements.acceptance.value=three?JSON.stringify({checks:[{id:"low",kind:"gain",label:"低频",hz:100,minDb:-4.88}]}):"";
      for(const key of ["audit","screen","autoMinimum"]) form.elements[key].checked=true;
      if(band) {
        form.elements.acceptance.value=JSON.stringify({checks:[
          {id:"lower",kind:"gain",label:"低频抑制",hz:10,maxDb:-7},
          {id:"center",kind:"gain",label:"通带增益",hz:100,minDb:-3},
          {id:"upper",kind:"gain",label:"高频抑制",hz:10000,maxDb:-45}
        ]});
        assign("net-sweep",node("net-sweep").textContent+" · 另验 10 Hz、100 Hz、10 kHz");
      }
      if(three) assign("net-sweep",node("net-sweep").textContent+" · 另验 100 Hz ≥ −4.88 dB");
    }
    node("net-summary").hidden=false;
    assign("net-error","");
  } catch(error) {
    if(ticket===revision) assign("net-error",error.message);
  } finally {
    if(ticket===revision) {reading=false;switchSource()}
  }
}
node("clear-net").addEventListener("click",()=>{resetUpload();status("已移除网表，请选择文件或填写路径。")});
node("net-file").addEventListener("change",event=>inspectFile(event.target.files[0]));
async function loadExample(example) {
  if(localButton.disabled || reading) return;
  resetUpload();
  const ticket=revision;
  reading=true;
  assign("net-error","正在载入示例…");
  const file=example+".cir";
  try {
    const response=await fetch("/"+file);
    if(!response.ok) throw Error("示例网表读取失败");
    const blob=await response.blob();
    if(ticket===revision) await inspectFile(new File([blob],file),example);
  } catch(error) {if(ticket===revision) assign("net-error",error.message)}
  finally {if(ticket===revision) reading=false}
}
node("try-net").addEventListener("click",()=>loadExample("phase-guard"));
node("to-band").addEventListener("click",async()=>{
  if(localButton.disabled || reading || archive) return;
  setPresentation(false);
  showSettings(true);
  form.elements.source.value="import";
  switchSource();
  await loadExample("bandpass");
  if(upload) node("net-summary").scrollIntoView({block:"nearest"});
});
node("try-band").addEventListener("click",()=>loadExample("bandpass"));
node("try-three").addEventListener("click",()=>loadExample("three-stage"));
for(const type of ["dragover","dragleave","drop"]) node("drop-net").addEventListener(type,event=>{
  event.preventDefault();
  node("drop-net").classList.toggle("over",type==="dragover");
  if(type==="drop") inspectFile(event.dataTransfer.files[0]);
});

function switchSource() {
  const imported = form.elements.source.value === "import";
  const recorded=!imported && /^gpt-[ABC]$/.test(form.elements.caseId.value);
  const filter = !imported && form.elements.caseId.value === "active-070";
  const dual = !imported && form.elements.caseId.value === "decision-080";
  node("decision-settings").hidden = node("dual-control").hidden = !dual;
  node("sample-control").hidden = imported;
  rememberSource(imported?"import":"sample");
  const allowAuto=imported && form.elements.audit.checked;
  node("auto-option").hidden=form.elements.autoMinimum.disabled=!allowAuto;
  node("phase-settings").hidden=node("phase-settings").disabled=!imported;
  form.elements.project.disabled = !imported || !!upload;
  node("path-field").hidden=!!upload;
  node("model-control").hidden = imported || filter || dual || recorded;
  node("active-settings").hidden = !filter;
  node("passive-settings").hidden = node("passive-settings").disabled = filter || dual || recorded;
  localButton.textContent = recorded ? "用原始提议重新仿真" : dual ? "运行双规则复验" : filter ? "复算并回放运放波形" : "运行本机复验";
  replayButton.hidden = node("replay-hint").hidden = imported ||
    !["ladder-sense","ladder-loads","ladder-criteria"].includes(form.elements.caseId.value);
  node("project-control").hidden = !imported;
  form.elements.project.required = imported && !upload;
  localButton.classList.toggle("primary", imported || filter || dual || recorded);
  localButton.classList.toggle("secondary", !imported && !filter && !dual && !recorded);
}

form.addEventListener("change", event => {
  if(event?.target===node("net-file")) return;
  if(reading && form.elements.source.value!=="import") resetUpload();
  switchSource();
  if(active) {
    status("设置已更改，请运行复验。");
    notice("设置已更改。当前结果和下载仍对应上一次复验。");
  }
});
form.elements.caseId.addEventListener("change", event => {
  form.elements.minDb.value = event.currentTarget.selectedOptions[0].dataset.minDb ?? "-18";
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (archive || localButton.disabled) return;
  if(reading) {status("请等待网表预检结束。");return}
  const submittedWithSettings=!node("rail").hidden;
  const fields = Object.fromEntries(new FormData(form));
  const imported=fields.source==="import";
  const recorded=!imported && /^gpt-[ABC]$/.test(fields.caseId);
  const filter = fields.source === "sample" && fields.caseId === "active-070";
  const dual = fields.source === "sample" && fields.caseId === "decision-080";
  const useDual = dual && event.submitter === dualButton;
  if (useDual && !dualConfigured) return;
  if (useDual && !confirm("将向 GPT 和 DeepSeek发送固定三级 RC 样板和仿真反馈，最多 32 次请求，可能产生费用。确认继续？")) return;
  const useModel = event.submitter === modelButton;
  const replay = event.submitter === replayButton;
  if ((useModel || replay) && fields.order?.trim()) {
    status("请清空手工试删顺序，或选择运行本机复验。", true);
    return;
  }
  localButton.disabled = dualButton.disabled = modelButton.disabled = replayButton.disabled = node("parameters").disabled = true;
  form.setAttribute("aria-busy", "true");
  status(useDual ? "正在请求双模型并逐轮复算…" : replay ? "正在逐轮核对历史模型输入并重新仿真…" : useModel ? "正在复算基线并请求模型提出试删计划…" : "正在重建工程并复算波形…");
  notice(active ? "新一轮复验正在运行。当前显示的是上一次结果。" : "");
  if (!active) assign("chart-placeholder", "正在生成实测曲线");
  try {
    const extra = fields.acceptance?.trim() ? JSON.parse(fields.acceptance) : {};
    if (!extra || typeof extra !== "object" || Array.isArray(extra) ||
        Object.keys(extra).some(key => key !== "sweep" && key !== "checks")) {
      throw new Error("验收配置 JSON 仅接受 sweep 和 checks。");
    }
    const response = await fetch("/api/run", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dual ? {caseId:fields.caseId,strategy:useDual?"dual-model":undefined} : filter || recorded ? {caseId:fields.caseId} : {
        caseId: fields.source === "sample" ? fields.caseId : undefined, project: fields.source === "import" ? fields.project : undefined,
        upload:imported ? upload : undefined,phaseToleranceDeg:imported?Number(fields.phaseLimit):undefined,
        strategy:imported ? (fields.screen && !fields.order?.trim()?"sensitivity":undefined) : useModel ? "model" : replay ? "replay" : undefined, audit: replay || Boolean(fields.audit),
        input: fields.input, output: fields.output, order: fields.order,
        hz: Number(fields.hz), minDb: Number(fields.minDb), toleranceDb: Number(fields.toleranceDb),
        ...extra,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "运行失败");
    pair=undefined;
    active = dual ? decisionReport(data) : filter ? activeReport(data) : data;
    renderReport();
    if((startPresentation || (imported && upload)) && active.network) setPresentation(true);
    startPresentation=false;
    if(submittedWithSettings && compact.matches && !node("rail").hidden) {
      showSettings(false);
      node("results").scrollIntoView({block:"start"});
    }
    if(imported) {
      if(fields.autoMinimum && data.minimum?.gap>0 && !await buildMinimum(active,true)) return;
      notice("本机复验 · "+data.measurement.input+" → "+data.measurement.output+" · 增益容差 "+db(data.measurement.toleranceDb)+" · 相位容差 "+data.measurement.phaseToleranceDeg+"°"+(data.source.type==="spice-ac"?" · 证据包含原网表":""),true);
      status("本机复验完成。");
      return;
    }
    if (dual) {
      decisionNotice(data);
      status(data.degraded?"部分模型提议缺失，请查看各轮记录。":useDual?"双模型试删完成。":"双规则复验完成，未调用模型。",data.degraded);
      return;
    }
    notice(filter ? "原版理想跟随器在 1 kHz 为 " + db(data.combinations[0].ideal.db,3) +
      "。图中曲线来自 OPAx333 归档，原版有 " + data.combinations[0].warnings.length +
      " 条收敛告警。候选仅供复现排查，详见完整证据。" : "");
    status(recorded ? "已重新仿真并复核交接工程，本轮未调用模型。" : replay ? "历史回放完成，本次没有请求模型。" : useModel && !data.model && !data.modelTurns && !data.original.failed ? "基线已达标，本次未调用模型。" : "复验完成。");
  } catch (error) {
    status(error.message, true);
    notice(active ? "本轮复验失败：" + error.message + "。当前显示的是上一次结果。" : "");
    if (!active) assign("chart-placeholder", "复验失败：" + error.message);
  } finally {
    localButton.disabled = modelButton.disabled = replayButton.disabled = node("parameters").disabled = false;
    dualButton.disabled=!dualConfigured;
    form.setAttribute("aria-busy", "false");
  }
});

new ResizeObserver(redraw).observe(canvas);
new ResizeObserver(revealSelection).observe(node("steps"));
for (const type of ["pointermove", "pointerdown"]) canvas.addEventListener(type, event => {
  if (!picture || !plot || (type==="pointermove" && (event.pointerType!=="mouse" || pinnedHz!==null))) return;
  const ratio = Math.max(0, Math.min(1, (event.offsetX - plot.left) / (plot.right - plot.left)));
  goToFrequency(plot.at(ratio));
  if(type==="pointerdown") setPin(picture.original[index][0]);
});
slider.addEventListener("input", () => setCursor(Number(slider.value)));
node("jump-test").addEventListener("click", () => jumpToCheck());
node("jump-secondary").addEventListener("click", () => jumpToCheck(true));
node("jump-peak").addEventListener("click", () => goToFrequency(viewMode==="phase"?picture.phase.hz:picture.sweep.atHz));
for (const mode of ["gain","delta","phase","circuit"]) {
  node("show-"+mode).addEventListener("click",()=>chartMode(mode));
}
let startPresentation=false;
if (typeof location!=="undefined") {
  startPresentation=new URLSearchParams(location.search).get("view")==="demo";
  const requested=new URLSearchParams(location.search).get("case");
  const sample=Array.from(form.elements.caseId.options).find(item=>item.value===requested);
  form.elements.source.value="sample";
  if(sample) {
    form.elements.caseId.value=sample.value;
    form.elements.minDb.value=sample.dataset.minDb??"-18";
  }
}
dualButton.disabled=true;
if(archive) {
  const report=JSON.parse(archive.data["result.json"]);
  const data={...report,network:archive.network};
  active=report.format==="decision-080" ? decisionReport(data) : data;
  for(const [id,file] of Object.entries({download:"project.zip","evidence-link":"evidence.zip",
    "report-link":"result.json","baseline-csv":"original-waveform.csv","candidate-csv":"trial-waveform.csv"})) {
    node(id).download=file;
  }
  setPresentation(true);
  if(archive.compact) {
    showPair({...active,id:"trial"},{...archive.compact.view,id:"compact"});
    notice("离线回放 · 两份工程均已独立复验，切换方案可查看各自的波形和证据。",true);
  } else {
    renderReport();
    if(report.format==="decision-080") decisionNotice(report);
    else notice("离线回放 · 点 R30 查看相位超差，再切到增益差核对。完整证据包含示例网表。",true);
  }
} else {
  checkProviders();
  fetch("/api/deepseek-status").then(r=>r.ok?r.json():{}).then(s=>{canReview=s.configured===true;updateReview()}).catch(()=>{});
  switchSource();
  form.requestSubmit(localButton);
}
