"use strict";
const $ = id => document.getElementById(id);
const environments = {
  alphabot2_abc:{name:"AlphaBot2 · abc-v1 (Data Engine)", context:"Real teleop bag picking · FP_validation target proxy (25 eps) · abc-v1 source pool (100 eps)", hz:10, camera:"4-camera quad view (Front · Top · Left · Right)"},
  square_mh:{name:"RoboMimic · Square MH", context:"Multi-human square nut assembly", hz:20, camera:"Agent view"},
  metaworld:{name:"MetaWorld · Pick-place-wall", context:"Pick-place-wall target · Multi-task source data", hz:80, camera:"Reconstructed corner view"},
  metaworld_door_open:{name:"MetaWorld · Door-open", context:"Door-open target · Multi-task source data (5 held-out 1_of_17 demos)", hz:80, camera:"Reconstructed corner view"},
  libero:{name:"LIBERO · Book-caddy", context:"LIBERO-10 target · Five book-caddy demos · LIBERO-90 source pool", hz:20, camera:"Recorded agent view"},
  push_v2:{name:"MuJoCo · Toy Push", context:"Planar pushing · push_v2", hz:50, camera:"Top view"}
};
const isMetaWorldEnv = env => env === "metaworld" || env === "metaworld_door_open";
const showSourceTasks = env => isMetaWorldEnv(env) || env === "libero";
const datasets = {
  libero90: "LIBERO-90 · 4,500 source demos",
  abc_v1_10fps: "abc-v1 source pool (100 demos · 10 fps aligned)",
  original: "All data (original TUCO split)",
  pos_ori_holes: "All data (pos&ori holes++)",
  metaworld_50: "Original 50 Task Pool",
  metaworld_50_door_open: "Original 50 Task Pool (8,240 excl. 5 held-out)"
};
const holesSelectionNotes = {
  tuco: "TRAK estimates each source demo’s influence on the reference rollouts.",
  datamil_target: "Mean metagradient across 50 rounds using the 12 held-out target demos as the proxy loss.",
  datamil_gap: "Mean metagradient across 50 rounds using six reserved better or okay source demos that start inside both gaps.",
  datamil_mix: "Mean metagradient across 50 rounds using six held-out target demos and six reserved source demos that start inside both gaps. Each group contributes half of the proxy loss."
};
const marginalReports = {};
let runs=[], holesReport={}, run, row=null, episode=null, step=0, pending=0, animation;
let frameSeq=null, framePlaying=false, frameLastTs=0, frameFloatStep=0, lastSingleEnv=null;
const video=$("video");
const frameImg=$("frameImg");
const pageSize = 25;
let bins = [], activeBin = null, matches = [], shown = 0;
const seedKey=r=>r.seed===null?"shared":String(r.seed);
function options(id, entries, previous){
  const sel=$(id);
  sel.replaceChildren(...entries.map(([value,label])=>new Option(label,String(value))));
  if(entries.some(([v])=>String(v)===String(previous)))sel.value=String(previous);
}
function err(message){
  $("error").textContent=message;$("error").hidden=!message;
}
function populate(changed){
  if(changed==="init"){
    const envEntries = [...new Set(runs.map(r=>r.env))].map(k=>[k,environments[k].name]);
    const mwDoorIdx = envEntries.findIndex(([k])=>k==="metaworld_door_open");
    const mwIdx = envEntries.findIndex(([k])=>k==="metaworld");
    if (mwIdx >= 0 && mwDoorIdx > mwIdx + 1) {
      const [doorEntry] = envEntries.splice(mwDoorIdx, 1);
      envEntries.splice(mwIdx + 1, 0, doorEntry);
    }
    const lastMwIdx = Math.max(
      envEntries.findIndex(([k])=>k==="metaworld"),
      envEntries.findIndex(([k])=>k==="metaworld_door_open")
    );
    const mtEntry = ["metaworld_multitask", "MetaWorld · Multi-Task Baskets (16)"];
    if (lastMwIdx >= 0) envEntries.splice(lastMwIdx + 1, 0, mtEntry);
    else envEntries.push(mtEntry);
    options("env", envEntries);
  }
  if($("env").value === "metaworld_multitask"){
    if(lastSingleEnv) $("env").value = lastSingleEnv;
    window.demoScopeNav?.setInspectorMode("multitask");
    return;
  }
  lastSingleEnv = $("env").value;
  const envRuns=runs.filter(r=>r.env===$("env").value);
  const datasetKeys = [...new Set(envRuns.map(r => r.dataset))];
  options("dataset", datasetKeys.map(key => [key, datasets[key]]), $("dataset").value);
  const datasetRuns = envRuns.filter(r => r.dataset === $("dataset").value);
  options("method",[...new Set(datasetRuns.map(r=>r.method))].map(m=>[m,m]),$("method").value);
  const methods=datasetRuns.filter(r=>r.method===$("method").value);
  options("seed",[...new Set(methods.map(seedKey))].map(s=>[s,s==="mean"?"All seeds · mean influence":s==="shared"?(showSourceTasks(envRuns[0].env)?"Mean of scoring rounds":"Shared selection"):"Seed "+s]),$("seed").value);
  const seeds=methods.filter(r=>seedKey(r)===$("seed").value);
  const budgets=[...new Set(seeds.flatMap(r=>r.budgets))].sort((a,b)=>a-b);
  options("budget",budgets.map(k=>[k,k===seeds[0].rows.length && seeds[0].env!=="push_v2"?"All "+k+" candidates":"Top "+k]),$("budget").value);
  run=seeds.find(r=>r.budgets.includes(Number($("budget").value)));
  const info=environments[run.env];
  $("influence-method-info").hidden = run.dataset !== "pos_ori_holes" && run.env !== "libero" && !run.referenceRollouts;
  $("context").textContent=info.context+"  /  "+(run.methodKey ? run.method : isMetaWorldEnv(run.env)?run.method:run.method==="DataMIL"?"DataMIL · base + demo-loss target":"TUCO");
  $("camera").textContent=info.camera+" · 10 fps";
  $("scoreLabel").textContent=run.methodKey==="random"?"Influence score"
    :run.method==="TUCO"||run.methodKey==="tuco"||run.referenceRollouts?"Influence utility":"Metagradient";
  $("influence-distribution").hidden=run.methodKey==="random";
  const hasGap=run.rows.some(item=>item.gap);
  $("gap-column").hidden=!hasGap;
  $("demo-table-head").classList.toggle("has-gap",hasGap);
  const hasTask = showSourceTasks(run.env);
  $("taskFilter").hidden = $("task-column").hidden = !hasTask;
  $("demo-table-head").classList.toggle("has-task", hasTask);
  $("inspector-workspace").classList.toggle("has-task", hasTask);
  if (hasTask) {
    const tasks = [...new Set(currentRows().map(r=>r.task))].sort();
    options("taskFilter",[["","All source tasks"],...tasks.map(t=>[t,t])],$("taskFilter").value);
  }
  const labels=[...new Set(currentRows().map(r=>r.quality))].sort();
  options("quality",[["","All labels"],...labels.map(s=>[s,s.replaceAll("_"," ")])],$("quality").value);
  const scopeChanged = changed === "env" || changed === "dataset";
  if (scopeChanged) $("search").value = "";
  activeBin = null;
  if (run.methodKey !== "random") buildBins(currentRows());
  renderList(scopeChanged ? null : row?.id);
}
function currentRows(){return run.rows.slice(0,Number($("budget").value));}
function node(tag,cls,content){
  const el=document.createElement(tag);el.className=cls;el.textContent=content;return el;
}
function tagClass(label){
  if (["better","in_domain_counter"].includes(label)) return "tag better";
  if (["okay","office_table","white_wall"].includes(label)) return "tag okay";
  if (["worse","bimanual","shelf_right","shelf_left"].includes(label)) return "tag worse";
  return "tag";
}
function axisNumber(value) {
  return Number(value.toPrecision(4)).toString();
}
function buildBins(rows) {
  const scores = rows.map(r => r.score);
  const min = Math.min(...scores), max = Math.max(...scores);
  const magnitudes = scores.filter(s => s !== 0).map(Math.abs).sort((a,b)=>a-b);
  const scale = magnitudes[Math.floor(magnitudes.length * 0.1)] || 1;
  const signedLog = $("influence-scale").value === "signed-log";
  const transform = x => signedLog ? Math.sign(x) * Math.log1p(Math.abs(x) / scale) : x;
  const inverse = y => signedLog ? Math.sign(y) * scale * Math.expm1(Math.abs(y)) : y;
  const left = transform(min), right = transform(max);
  const count = min === max ? 1 : 32;
  const edges = Array.from({length:count}, (_, i) => inverse(left + (right-left)*i/count));
  edges[0] = min;
  const bars = $("bars");
  bars.classList.toggle("crosses-zero", left < 0 && right > 0);
  if (left < 0 && right > 0) bars.style.setProperty("--zero-at", 100*(-left)/(right-left) + "%");
  edges.push(max);
  bins = edges.slice(0, -1).map((start, i) => ({
    start, end:edges[i+1], last:i === count-1, items:[]
  }));
  $("minScore").textContent = axisNumber(min);
  $("maxScore").textContent = axisNumber(max);
  $("histMetric").textContent = signedLog ? "Signed log" : "Linear";
  $("histMetric").title = signedLog
    ? $("scoreLabel").textContent + " · signed log scale, crossover at " + axisNumber(scale)
    : $("scoreLabel").textContent + " · original numbers";
}
function binLabel(bin) {
  if (bin.start === bin.end) return "Score = " + axisNumber(bin.start);
  const upper = bin.last ? " ≤ " : " < ";
  return axisNumber(bin.start) + " ≤ score" + upper + axisNumber(bin.end);
}
function pickBin(index) {
  activeBin = index === activeBin ? null : index;
  renderList(row?.id);
  const focusIndex = index ?? bins.findIndex(bin => bin.items.length);
  $("bars").children[focusIndex]?.focus({preventScroll:true});
}
function drawBars(items) {
  for (const bin of bins) bin.items = [];
  for (const item of items) {
    const bin = bins.find(b => item.score < b.end || b.last);
    bin.items.push(item);
  }
  const peak = Math.max(1, ...bins.map(bin => bin.items.length));
  const status = activeBin === null ? "Choose a bar to inspect its demos." : binLabel(bins[activeBin]);
  const buttons = bins.map((bin, index) => {
    const n = bin.items.length;
    const button = node("button", "hist-bar", "");
    button.disabled = n === 0 && index !== activeBin;
    button.setAttribute("aria-pressed", String(index === activeBin));
    button.title = binLabel(bin) + " · " + n + (n === 1 ? " demo" : " demos");
    button.setAttribute("aria-label", button.title);
    button.onpointerenter = button.onfocus = () => { $("binStatus").textContent = button.title; };
    button.onpointerleave = button.onblur = () => { $("binStatus").textContent = status; };
    const fill = node("span", "bar-fill", "");
    fill.style.height = (n / peak * 90) + "%";
    if (n) fill.style.minHeight = "2px";
    button.append(fill);
    button.onclick = () => pickBin(index);
    return button;
  });
  $("bars").replaceChildren(...buttons);
  $("clearBin").hidden = activeBin === null;
  $("binStatus").textContent = status;
}
function renderList(preferred){
  const search=$("search").value.trim().toLowerCase();
  const items=currentRows().filter(r=>(!$("quality").value||r.quality===$("quality").value)
      && (!showSourceTasks(run.env) || !$("taskFilter").value || r.task===$("taskFilter").value)
      && (run.env === "libero" ? (r.demo+" "+r.task).toLowerCase().includes(search) : ("demo_"+r.id).includes(search)));
  if (run.methodKey !== "random") drawBars(items);
  matches = activeBin === null ? items : bins[activeBin].items;
  renderInfluenceHeatmap(run, matches, runs);
  $("count").textContent = matches.length;
  $("rows").replaceChildren();
  $("rows").scrollTop = 0;
  shown = 0;
  appendRows(activeBin === null && !showSourceTasks(run.env) ? matches.length : pageSize);
  if(!matches.length)$("rows").append(node("p","empty","No matching demonstrations."));
  const next = matches.slice(0,shown).find(r => r.id === preferred) || matches[0] || null;
  if (next !== row) select(next);
}
function appendRows(limit) {
  const page = matches.slice(shown, shown + limit);
  const buttons = page.map(r=>{
    const button=node("button","demo-row","");
    button.dataset.id=r.id;
    button.classList.toggle("active", r === row);
    button.setAttribute("aria-pressed", String(r === row));
    button.append(node("span","demo-num",String(run.rows.indexOf(r)+1).padStart(2,"0")),
      node("span","demo-id",r.demo ?? "demo_"+r.id),node("span",tagClass(r.quality),r.quality.replaceAll("_"," ")));
    if (!$("gap-column").hidden) {
      button.classList.add("has-gap");
      const gap=node("span","gap-label",r.gap || "—");
      gap.title=r.gap==="Both"?"In a position and a heading gap"
        :r.gap==="Outside"?"Outside all gaps":r.gap ? "In a "+r.gap.toLowerCase()+" gap" : "";
      button.append(gap);
    }
    if (!$("task-column").hidden) {
      button.classList.add("has-task");
      const task = node("span", "task-label", r.task || "—");
      task.title = r.task || "";
      button.append(task);
    }
    button.onclick=()=>select(r);
    return button;
  });
  $("rows").append(...buttons);
  shown += page.length;
  $("pages").hidden = activeBin === null && !showSourceTasks(run.env);
  $("shown").textContent = shown + " of " + matches.length + " shown";
  $("more").hidden = shown >= matches.length;
  return buttons[0];
}
$("influence-scale").onchange = () => {
  if (!run || run.methodKey === "random") return;
  activeBin = null;
  buildBins(currentRows());
  renderList(row?.id);
};
$("clearBin").onclick = () => pickBin(null);
$("more").onclick = () => {
  const firstNew = appendRows(pageSize);
  if (firstNew) {
    $("rows").scrollTop = firstNew.offsetTop;
    firstNew.focus({preventScroll:true});
  }
};
function scoreText(n){
  if(n===null||!Number.isFinite(n))return "Unavailable";
  const magnitude = Math.abs(n);
  return (magnitude > 0 && magnitude < .001) || magnitude >= 1e5 ? n.toExponential(3) : n.toFixed(4);
}
function enabled(on){
  for(const id of ["play","back","next","scrub","rate"])$(id).disabled=!on;
}
function setPlayButton(playing){
  $("play").textContent=playing?"Ⅱ":"▶";
  $("play").setAttribute("aria-label",playing?"Pause replay":"Play replay");
}
function stopPlayback(){
  framePlaying=false;
  video.pause();
  cancelAnimationFrame(animation);
  setPlayButton(false);
}
function showFrameForStep(stepIdx){
  if(!frameSeq || !frameSeq.frames || !frameSeq.frames.length) return;
  const stride = frameSeq.stride || 8;
  const idx = Math.max(0, Math.min(frameSeq.frames.length - 1, Math.floor(stepIdx / stride)));
  frameImg.src = frameSeq.frames[idx];
}
function paintStep(i){
  if(!episode)return;
  step=Math.max(0,Math.min(episode.path.length-1,i));
  $("scrub").value=step; $("frame").textContent="Step "+step+" / "+(episode.path.length-1);
  $("time").textContent=(step/environments[run.env].hz).toFixed(2)+" s";
  plots.setFrame(step);
  if(frameSeq) showFrameForStep(step);
}
async function loadFrameSequence(env, id, ticket){
  video.hidden = true;
  frameImg.hidden = true;
  $("videoMessage").textContent = "Reconstructing camera replay…";
  $("videoMessage").hidden = false;
  try{
    const res = await fetch("/frames/"+env+"/"+id);
    if(!res.ok) throw Error("Camera replay unavailable");
    const seq = await res.json();
    if(ticket !== pending) return;
    frameSeq = seq;
    if(episode && Number.isFinite(seq.max_ee_error_m)) episode.max_ee_error_m = seq.max_ee_error_m;
    frameImg.hidden = false;
    $("videoMessage").hidden = true;
    showFrameForStep(step);
  }catch{
    if(ticket === pending){
      $("videoMessage").textContent = "Camera replay unavailable";
      $("videoMessage").hidden = false;
    }
  }
}
async function select(next){
  const ticket=++pending;
  stopPlayback();
  frameSeq=null; frameImg.hidden=true; frameImg.removeAttribute("src");
  video.hidden=false; video.removeAttribute("src");video.load();
  row=next;episode=null;step=0;
  $("videoMessage").hidden=true;enabled(false);plots.setPath([]);
  err("");$("scrub").value=0;$("frame").textContent="Step —";$("time").textContent="0.00 s";
  document.querySelectorAll("#rows .demo-row").forEach(b=>{
    const active=next&&Number(b.dataset.id)===next.id;
    b.classList.toggle("active",Boolean(active));b.setAttribute("aria-pressed",String(Boolean(active)));
  });
  $("title").textContent=next?(next.demo ?? "demo_"+next.id):"Select a demonstration";
  $("badge").hidden=!next;
  for(const id of ["rank","loss","score","steps"])$(id).textContent="—";
  $("coverage").textContent="";
  if(!next)return;
  if(next.segments) {
    $("coverage").textContent = next.selectedSegments + " / " + next.segments + " segments selected";
  } else if(next.contributors) {
    $("coverage").textContent = (run.seed === "mean" ? "" : "Mean "+scoreText(next.meanScore)+" · ") +
      next.contributors + (next.contributors===1?" seed":" seeds");
  } else if(next.roundsScored) {
    $("coverage").textContent = next.roundsScored+" / "+run.rounds+" rounds scored";
  }
  $("badge").className=tagClass(next.quality);$("badge").textContent=next.quality.replaceAll("_"," ");
  $("rank").textContent="#"+(run.rows.indexOf(next)+1);
  $("loss").textContent=scoreText(next.loss);$("score").textContent=scoreText(next.score);$("steps").textContent=next.steps;
  const env=run.env;
  if(!isMetaWorldEnv(env)) video.src="/videos/"+env+"/"+next.id;
  video.playbackRate=parseFloat($("rate").value);
  try{
    const response=await fetch("/episodes/"+env+"/"+next.id);
    if(!response.ok)throw Error("Trajectory could not be loaded.");
    const data=await response.json();
    if(ticket!==pending)return;
    episode=data;plots.setPath(data.path);$("scrub").max=data.path.length-1;paintStep(0);enabled(true);
    if(isMetaWorldEnv(env)) {
      $("badge").textContent = next.task+" · "+next.quality;
      if(data.video_mode === "frames"){
        loadFrameSequence(env, next.id, ticket);
      } else {
        $("videoMessage").textContent = "Reconstructing camera replay…";
        $("videoMessage").hidden = Boolean(data.cached);
        video.hidden = false;
        video.src="/videos/"+env+"/"+next.id;
      }
    }
  }catch(ex){if(ticket===pending)err(ex.message);}
}
function seek(n){
  if(!episode)return;
  stopPlayback();paintStep(n);
  if(!frameSeq && !video.hidden && Number.isFinite(video.duration)){
    video.currentTime=step/environments[run.env].hz;
  }
}
function tick(){
  if(!episode||video.paused)return;
  paintStep(Math.floor(video.currentTime*environments[run.env].hz+1e-6));
  animation=requestAnimationFrame(tick);
}
function tickFrames(ts){
  if(!episode||!framePlaying)return;
  const hz = environments[run.env].hz;
  const rate = parseFloat($("rate").value) || 1;
  const dt = Math.max(0, (ts - frameLastTs) / 1000);
  frameLastTs = ts;
  frameFloatStep += dt * hz * rate;
  const last = episode.path.length - 1;
  if(frameFloatStep >= last){
    paintStep(last);
    stopPlayback();
    return;
  }
  paintStep(Math.floor(frameFloatStep));
  animation = requestAnimationFrame(tickFrames);
}
async function play(){
  if(!episode)return;
  if(frameSeq || video.hidden){
    if(framePlaying){
      stopPlayback();
    } else {
      if(step >= episode.path.length - 1) paintStep(0);
      framePlaying = true;
      frameFloatStep = step;
      frameLastTs = performance.now();
      setPlayButton(true);
      animation = requestAnimationFrame(tickFrames);
    }
    return;
  }
  if(video.paused){
    if(step===episode.path.length-1||video.ended)seek(0);
    const ticket=pending;
    try{await video.play();}catch(ex){if(ticket===pending && ex.name!=="AbortError")err("Camera playback failed. "+ex.message);}
  }else video.pause();
}
video.onloadeddata=async()=>{
  $("videoMessage").hidden=true;
  if(!isMetaWorldEnv(run?.env) || !episode || episode.cached) return;
  const ticket = pending;
  try {
    const res = await fetch("/episodes/"+run.env+"/"+row.id);
    if(res.ok) {
      const fresh = await res.json();
      if(ticket===pending) episode=fresh;
    }
  } catch { /* The recorded trajectory is already available. */ }
};
video.onplay=()=>{ setPlayButton(true);cancelAnimationFrame(animation);tick(); };
video.onpause=()=>{if(!framePlaying)setPlayButton(false);cancelAnimationFrame(animation);};
video.onended=()=>{if(episode)paintStep(episode.path.length-1);};
video.onerror=()=>{
  if(video.getAttribute("src")){
    if(isMetaWorldEnv(run?.env) && row && !frameSeq){
      loadFrameSequence(run.env, row.id, pending);
    } else {
      $("videoMessage").textContent="Camera replay unavailable";$("videoMessage").hidden=false;
    }
  }
};
$("play").onclick=play;$("back").onclick=()=>seek(step-1);$("next").onclick=()=>seek(step+1);
$("rate").onchange=()=>{video.playbackRate=parseFloat($("rate").value);};
$("scrub").oninput=()=>seek(Number($("scrub").value));plots.onSeek(seek);
for(const id of ["env","dataset","method","seed","budget"])$(id).onchange=()=>populate(id);
$("taskFilter").onchange=$("quality").onchange=()=>renderList(row?.id);$("search").oninput=()=>renderList(row?.id);
function selectionDescription(){
  if (run.dataset === "pos_ori_holes") return holesSelectionNotes[run.methodKey];
  if (run.seed === "mean") return "Arithmetic mean by demo ID across the seeds that scored it. The mean view ranks TUCO by descending mean utility and DataMIL by ascending mean metagradient. Budgets show prefixes of this derived ranking.";
  if (run.referenceRollouts) return "TUCO greedily selects 825 source trajectories using signed rollout utility and coverage. The remaining candidates appear in descending utility.";
  if (run.env === "libero") return "The score for each source demo is the mean of its segment scores after 30 DataMIL rounds. Lower scores predict a greater reduction in the book-caddy proxy loss. Octo trained on the saved top 4,670 segments from all 46,705 candidates. A demo’s score ranks it for inspection, and its selected segment count shows what entered training.";
  if (run.env === "alphabot2_abc") return "DataMIL on LeRobot ACT (checkpoint 030000, frozen ResNet-18, fresh AdamW per round). Target split: 85 FP_validation anchors + 25 held-out proxy demos (25 unseen test reserved). More negative metagradients indicate a larger estimated reduction in held-out target proxy loss.";
  if (run.env === "metaworld_door_open") return "One door-open datamodel with 50 scoring rounds using the five held-out 1_of_17 target demos as the standard proxy target loss (8,240 non-held-out source candidates). Each score averages the rounds where that source episode was scored. Lower is more helpful. The top 825 are the training run’s saved selection.";
  if (run.env === "metaworld") return "One pick-place-wall datamodel with 50 scoring rounds. Each score averages the rounds where that source episode was scored. Lower is more helpful. The top 825 are the training run’s saved selection.";
  if (run.method === "TUCO") return "Saved TUCO selection order. Influence utility is the signed utility of the candidate. TUCO also uses feasibility and coverage to select demonstrations.";
  return "DataMIL base_demos_v2. Scores average 50 rounds. More negative metagradients indicate a greater estimated reduction in target loss.";
}
function details(){
  if(!run)return;
  const metaworld = isMetaWorldEnv(run.env);
  const loss = run.metric;
  const facts=[
    ["Environment",environments[run.env].name],
    ["Dataset", datasets[run.dataset]],
    ["Selection", selectionDescription()]
  ];
  if (run.methodKey === "tuco") facts.push(
    ["Reference rollouts", "TUCO used all 120 uniform-pose base-policy rollouts per seed, including starts inside and outside the gaps. Across the three seeds, there were 216 successes and 144 failures."],
    ["Influence utility", "TUCO weights each candidate’s estimated influence by +1 for success or −1 for failure and sums across rollouts. The histogram shows this signed utility. The saved selection order also accounts for feasibility and coverage."]
  );
  if (run.referenceRollouts) {
    const {successes, failures, feasible, overflow, maxWindows, projectionDim, diffusionDraws} = run.referenceRollouts;
    facts.push(
      ["Reference rollouts", successes + " successes · " + failures + " failures · " + (successes + failures) + " total for this seed"],
      ["Influence utility", "Each success contributes +1 and each failure −1. A failure-only ranking uses the direction away from the observed failures. Its policy evaluation appears in Mix Policy Rollout."],
      ["Selection", feasible + " candidates in the feasibility cone · " + overflow + " of 825 filled by utility"],
      ["Gradient features", "Up to " + maxWindows + " windows per trajectory, " + projectionDim + " projected dimensions" +
        (diffusionDraws ? ", and " + diffusionDraws + " diffusion noise draws per window." : ".")]
    );
  }
  facts.push(["Sample loss",loss],["Reference policy",run.model||"Checkpoint fingerprint unavailable"],
    ["Ranking file",run.source],
    ["Replay data file",metaworld?"metaworld/prior/"+(episode?.file||""):run.env==="libero"?"LIBERO-90 / "+(episode?.file ?? "—"):run.env==="alphabot2_abc"?"abc-v1/data/chunk-000/file-000.parquet (10 fps aligned)":run.env==="square_mh"?"square_mh/data/cupid_data/robomimic/datasets/square/mh/low_dim_abs.hdf5":"push_v2/data/source.zarr"],
    ["Replay",environments[run.env].hz+" Hz recorded control steps · 10 fps camera replay. The trajectory cursor can move between camera frames."]);
  if(metaworld)facts.push(["Camera reconstruction","Logged actions replayed from an estimated reset state. The trajectory plot uses recorded hand positions."],
    ["Source task",episode?.task||"—"]);
  if(Number.isFinite(episode?.max_ee_error_m))facts.push(["Maximum reconstructed hand error",episode.max_ee_error_m.toFixed(3)+" m"]);
  if(episode?.operator)facts.push(["Dataset operator",episode.quality+" operator "+episode.operator]);
  if(episode?.success!==undefined)facts.push(["Recorded outcome",episode.success?"Success":"Failure"]);
  const terms = facts.flatMap(([k,v])=>[node("dt","",k),node("dd","",v)]);
  if (metaworld && !run.referenceRollouts) {
    const explanation = node("dd", "", "");
    explanation.append($("metaworld-influence-notes").content.cloneNode(true));
    const afterLoss = 2 * (facts.findIndex(([label]) => label === "Reference policy") + 1);
    terms.splice(afterLoss, 0, node("dt", "", "Interpreting the metagradient"), explanation);
  }
  $("dialogTitle").textContent = "Run details";
  $("metadata").replaceChildren(...terms);
  $("dialog").showModal();
}
$("details").onclick = () => {
  if (window.demoScopeNav?.isMultiTaskActive()) {
    window.demoScopeMultiTask?.openDetails("run");
  } else {
    details();
  }
};
$("lossInfo").onclick = $("influence-method-info").onclick = details;
$("close").onclick=()=>$("dialog").close();
document.addEventListener("keydown", e=>{
  if($("dialog").open||!episode||$("inspector").hidden||$("orig-inspector-body").hidden||/INPUT|SELECT|BUTTON/.test(e.target.tagName))return;
  if(e.code==="Space"){e.preventDefault();play();}
  if(e.key==="ArrowLeft"){e.preventDefault();seek(step-1);}
  if(e.key==="ArrowRight"){e.preventDefault();seek(step+1);}
});
const catalogReady = fetch("/api/catalog").then(res => {
  if (!res.ok) throw Error("Could not load the experiment catalog.");
  return res.json();
});
(async()=>{
  enabled(false);
  try{
    runs=await catalogReady;
    if(!runs.length)throw Error("No prepared datasets found. Check the --data directory.");
    populate("init");
  }catch(ex){err(ex.message);$("context").textContent="Experiment catalog unavailable";}
})();

async function refreshHoles() {
  try {
    await Promise.all(["pos", "ori", "original"].map(async variant => {
      try {
        const result = await fetch("/api/square-holes/" + variant);
        if (result.ok) marginalReports[variant] = await result.json();
      } catch { /* retain prior results */ }
    }));
    const response = await fetch("/api/square-holes");
    if (!response.ok) return;
    const updated = await response.json();
    holesReport = updated;
    window.dispatchEvent(new Event("holes-report"));
  } catch {
    // Keep completed rollouts and rankings available across transient connection failures.
  }
}
async function refreshMetaWorldRankings() {
  if (!isMetaWorldEnv($("env").value) || $("inspector").hidden) return;
  try {
    const response = await fetch("/api/catalog/metaworld");
    if (!response.ok) return;
    const updated = await response.json();
    const key = run => [run.env, run.method, run.seed, run.rounds, run.referenceRollouts?.successes, run.referenceRollouts?.failures].join("|");
    const previous = runs.filter(item => isMetaWorldEnv(item.env));
    const unchanged = updated.length === previous.length && updated.every((run, i) => key(run) === key(previous[i]));
    if (unchanged || !isMetaWorldEnv($("env").value) || $("inspector").hidden) return;
    runs = [...runs.filter(item => !isMetaWorldEnv(item.env)), ...updated];
    populate("method");
  } catch { /* continue showing the last published rankings */ }
}
setInterval(refreshMetaWorldRankings, 60000);

async function reloadCatalog() {
  try {
    const res = await fetch("/api/catalog");
    if (!res.ok) return;
    const updated = await res.json();
    if (updated.length) {
      runs = updated;
      populate("method");
    }
  } catch { /* retain current catalog */ }
}

window.demoScopeSingle = {
  stopPlayback,
  redrawPlots: () => plots.redraw(),
  refreshAll: async () => {
    await Promise.all([reloadCatalog(), refreshHoles()]);
  },
};

catalogReady.then(refreshHoles).catch(() => {});
setInterval(refreshHoles, 60000);
