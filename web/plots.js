/* Both plots use the same control-step cursor as the camera transport. */
function createPlots({ trajectoryId = "traj", signalId = "signal", viewId = "projection", containerSelector = ".inspection" } = {}) {
  const trajectory = document.getElementById(trajectoryId);
  const signal = document.getElementById(signalId);
  const view = document.getElementById(viewId);
  const colors = ["#317ba7", "#bd7141", "#4e8763"];
  let path = [], frame = 0, center = [0,0,0], span = 1, low = 0, high = 1;
  let az = -0.65, elevation = 0.52, drag = null, onSeek = () => {};
  function surface(canvas) {
    const w = canvas.clientWidth, h = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
    if (!w || !h) return null;
    if (canvas.width !== Math.round(w*ratio) || canvas.height !== Math.round(h*ratio)) {
      canvas.width = Math.round(w*ratio); canvas.height = Math.round(h*ratio);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.clearRect(0,0,w,h);
    ctx.font = '12px ui-monospace, monospace'; ctx.lineJoin = "round"; ctx.lineCap = "round";
    return {ctx,w,h};
  }
  function line(ctx, points, color, width=1) {
    if (!points.length) return;
    ctx.beginPath(); ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  }
  function trajectoryPlot() {
    const surf = surface(trajectory);
    if (!surf || !path.length) return;
    const {ctx,w,h} = surf;
    const scale = Math.min(w*.52,h*.55);
    function project([x,y,z]) {
      let u,v;
      if (view.value === "xy") {u=x; v=y;}
      else if (view.value === "xz") {u=x; v=z;}
      else if (view.value === "yz") {u=y; v=z;}
      else {
        const depth = x*Math.sin(az) + y*Math.cos(az);
        u = x*Math.cos(az)-y*Math.sin(az);
        v = z*Math.cos(elevation)+depth*Math.sin(elevation);
      }
      return [w*.5+u*scale,h*.48-v*scale];
    }
    function gridPoint(a,b) {
      if(view.value === "xz") return [a,0,b];
      if(view.value === "yz") return [0,a,b];
      return [a,b,-.48];
    }
    for(let i=-6;i<=6;i++) {
      const q=i/10;
      line(ctx,[project(gridPoint(q,-.6)),project(gridPoint(q,.6))],"#d9e4db");
      line(ctx,[project(gridPoint(-.6,q)),project(gridPoint(.6,q))],"#d9e4db");
    }
    const projected=path.map(p=>project(p.map((n,i)=>(n-center[i])/span)));
    line(ctx,projected,"#9cb9aa",2); line(ctx,projected.slice(0,frame+1),"#146449",2.7);
    const point=projected[frame]; ctx.fillStyle="#f8faf7"; ctx.beginPath();
    ctx.arc(...point,5.5,0,Math.PI*2); ctx.fill();ctx.lineWidth=2.5;ctx.strokeStyle="#146449";ctx.stroke();
    const origin=project([0,0,0]);
    ["X","Y","Z"].forEach((label,i)=>{
      const unit=[0,0,0];unit[i]=1;
      const [x,y]=project(unit);
      if(Math.hypot(x-origin[0],y-origin[1])<.01) return;
      const end=[31+(x-origin[0])*20/scale,h-33+(y-origin[1])*20/scale];
      line(ctx,[[31,h-33],end],colors[i],1.6);
      ctx.fillStyle=colors[i];ctx.fillText(label,end[0]-3,end[1]+(end[1]>h-33?11:-3));
    });
    ctx.fillStyle="#55675d";ctx.textAlign="right";
    ctx.fillText(path[frame].map(n=>n.toFixed(3)).join("  ")+" m",w-10,h-10);
    ctx.textAlign="left";
  }
  function signalPlot(){
    const surf = surface(signal);
    if(!surf || !path.length) return;
    const {ctx,w,h} = surf;
    const left=54,right=w-16,top=12,bottom=h-19;
    const x=i=>left+i*(right-left)/Math.max(1,path.length-1);
    const y=n=>bottom-(n-low)*(bottom-top)/(high-low);
    for(let j=0;j<3;j++){
      const value=low+(high-low)*j/2, py=y(value);
      line(ctx,[[left,py],[right,py]],"#e1e7e0");
      ctx.fillStyle="#5e7165";ctx.textAlign="right";ctx.fillText(value.toFixed(2),left-8,py+4);
    }
    colors.forEach((color,k)=>line(ctx,path.map((p,i)=>[x(i),y(p[k])]),color,1.7));
    line(ctx,[[x(frame),top],[x(frame),bottom]],"#334f42",1.2);
    ctx.fillStyle="#5e7165";ctx.fillText(String(path.length-1),right,h-4);
    ctx.textAlign="left";ctx.fillText("0",left,h-4);
  }
  function draw(){trajectoryPlot();signalPlot();}
  function setPath(points) {
    path=points;frame=0;az=-.65;elevation=.52;
    if(points.length){
      const min=[0,1,2].map(k=>Math.min(...points.map(p=>p[k])));
      const max=[0,1,2].map(k=>Math.max(...points.map(p=>p[k])));
      center=min.map((n,i)=>(n+max[i])/2);span=Math.max(.015,...min.map((n,i)=>max[i]-n));
      low=Math.min(...min)-.01;high=Math.max(...max)+.01;
    }
    draw();
  }
  trajectory.onpointerdown=e=>{
    if(view.value!=="3d")return;
    drag=[e.clientX,e.clientY];trajectory.setPointerCapture(e.pointerId);
  };
  trajectory.onpointermove=e=>{
    if(!drag)return;
    az+=(e.clientX-drag[0])*.012;elevation=Math.max(-1.5,Math.min(1.5,elevation+(e.clientY-drag[1])*.01));
    drag=[e.clientX,e.clientY];trajectoryPlot();
  };
  trajectory.onlostpointercapture=()=>{drag=null;};
  function seekSignal(e){
    const area=signal.getBoundingClientRect();
    const ratio=Math.max(0,Math.min(1,(e.clientX-area.left-54)/Math.max(1,area.width-70)));
    if(path.length)onSeek(Math.round(ratio*(path.length-1)));
  }
  signal.onpointerdown=e=>{signal.setPointerCapture(e.pointerId);seekSignal(e);};
  signal.onpointermove=e=>{if(signal.hasPointerCapture(e.pointerId))seekSignal(e);};
  view.onchange=trajectoryPlot;
  const container = document.querySelector(containerSelector);
  if (container) new ResizeObserver(draw).observe(container);
  return {setPath, setFrame(i){if(i!==frame){frame=i;draw();}}, onSeek(fn){onSeek=fn;}, redraw:draw};
}

const plots = createPlots({
  trajectoryId: "traj",
  signalId: "signal",
  viewId: "projection",
  containerSelector: "#inspector-workspace .inspection",
});
