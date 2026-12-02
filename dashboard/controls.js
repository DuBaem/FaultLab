/* Run controls are served only by the local Flask app. */
(() => {
  const form = el("lab-form"), saved = el("saved-runs");
  let busy = true, connected = false, selected = null, reports = {};
  let handledJob = null, selectionVersion = 0, posting = false;
  const panels=[...document.querySelectorAll("[data-page]")];
  const links=[...document.querySelectorAll(".sections a")];
  function navigate(focus=false){
    const requested=location.hash.slice(1);
    const name=links.some(a=>a.hash==="#"+requested)?requested:"home";
    for(const panel of panels)panel.hidden=panel.dataset.page!==name;
    el("viewer").hidden=name!=="results";
    for(const link of links){
      if(link.hash==="#"+name)link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    }
    if(focus){
      const page=name==="results"?el("viewer"):panels.find(p=>p.dataset.page===name);
      const heading=page.querySelector("h1");heading.tabIndex=-1;heading.focus({preventScroll:true});
      window.scrollTo(0,0);
    }
  }
  window.addEventListener("hashchange",()=>navigate(true));
  function preview(){
    const fields=form.elements, fault=fields.fault.value, start=fields.start.valueAsNumber, duration=fields.duration.valueAsNumber;
    for(const id of ["run-preview","schedule-plan"]){
      const host=el(id);host.replaceChildren();
      if(!fields.start.validity.valid || !fields.duration.validity.valid){
        host.append(node("p","Enter a valid start time and duration in Run."));continue;
      }
      host.append(node("p",faultNames[fault]+" on the local demo server."));
      const track=node("div",null,"schedule-track");track.setAttribute("aria-hidden","true");
      const before=node("span"), active=node("span",null,"fault-piece");
      before.style.flex=String(start);active.style.flex=String(duration);track.append(before,active);host.append(track);
      host.append(node("p","Start at "+fmt(start,3)+" s · Active for "+fmt(duration,3)+" s · Cleanup due at "+fmt(start+duration,3)+" s","track-caption"));
      if(id==="schedule-plan")table(host,["Step","Planned offset"],[["Start workload","0 s"],["Apply fault",unit(start," s",3)],["Begin cleanup",unit(start+duration," s",3)]]);
    }
  }
  function actual(data){
    const host=el("schedule-actual");host.replaceChildren();
    const reading=el("bench-reading");reading.replaceChildren();
    if(data){
      const stats=requestStats(data["observations.json"]?.observations??[]);
      reading.append(node("p",data["summary.json"].run_id,"run-id"));
      reading.append(node("p",stats.count?stats.count+" requests · "+stats.failures+" failed · "+unit(stats.median," ms",1)+" median":"No request measurements available."));
    }else reading.append(node("p","Measurements appear here after you open or complete a saved run.","sub"));
    if(!data){host.append(node("p","Open a saved experiment to see when its fault actually began.","sub"));return;}
    const s=data["summary.json"];host.append(node("p",s.run_id,"sub"));
    if(!s.actions.length){host.append(node("p","This run has no completed action."));return;}
    table(host,["Action","Planned","Confirmed","Timing error","Cleanup finished"],s.actions.map(a=>[
      faultNames[a.fault_type]??a.fault_type,unit(a.planned_start_seconds," s",3),unit(a.observed_start_seconds," s",3),
      unit(a.start_drift_seconds," s",3),unit(a.observed_end_seconds," s",3)]));
  }
  const exports=node("details",null,"evidence");
  el("viewer").append(exports);
  function evidence(){
    exports.replaceChildren(node("summary","Saved files and reports"));exports.hidden=!selected;
    if(!selected)return;
    const files={...selected};
    for(const [name,data] of Object.entries(reports))files[name+".json"]=data;
    for(const [name,data] of Object.entries(files)){
      const button=node("button",name+" ↓");
      button.onclick=()=>{
        if(name==="events.jsonl"){
          const url=URL.createObjectURL(new Blob([data.map(row=>JSON.stringify(row)).join("\n")+"\n"],{type:"application/x-ndjson"}));
          const link=node("a");link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
        }else downloadJSON(name,data);
      };exports.append(button);
    }
    if(selected["measurement_timing.json"]){
      const timing=selected["measurement_timing.json"];
      exports.append(node("p","Experiment through save: "+unit(timing.experiment_seconds," s",3)+". Observations and workload written in "+unit(timing.observations_and_config_save_ms," ms",3)+".","sub"));
    }
  }
  function faultFields() {
    for (const [id, fault] of [["delay-field","latency"],["loss-field","packet_loss"]]) {
      const field = el(id);
      field.hidden = form.elements.fault.value !== fault;
      field.querySelector("input").disabled = field.hidden;
    }
    preview();
  }
  function buttons() {
    for (const id of ["run-live","reset-live","saved-runs","trial-count"]) el(id).disabled = busy || !connected || posting;
    el("replay-live").disabled = busy || posting || !connected || !selected || selected["summary.json"].status !== "passed";
    el("view-run").hidden = !selected;
    el("view-comparison").hidden = !reports.comparison;
    el("view-trials").hidden = !reports.aggregate;
  }
  // Local imports and the built-in example are read-only, even after viewing a saved run.
  function clearSelection() {
    selectionVersion++; selected=null; reports={}; saved.value="";
    actual(null);evidence();el("replay-note").textContent="Choose a completed run to reuse its fault and workload settings.";buttons();
  }
  for(const id of ["run-picker","report-picker"]) el(id).addEventListener("change",clearSelection);
  el("example-button").addEventListener("click",clearSelection);
  async function api(path,body) {
    const options = body === undefined ? {} : {method:"POST",headers:{"Content-Type":"application/json","X-FaultLab":"dashboard"},body:JSON.stringify(body)};
    const response=await fetch("/api/"+path,options);
    if(!response.ok){
      const failure=await response.json().catch(()=>({}));
      throw Error(failure.error || "FaultLab could not complete the request ("+response.status+").");
    }
    return response.json();
  }
  function warn(error) {el("workspace-error").textContent=error.message;}
  async function loadRun(id) {
    const version=++selectionVersion;
    const [data,comparisons]=await Promise.all([api("runs/"+id),api("runs/"+id+"/comparisons")]);
    if(version!==selectionVersion)return;
    showRun(data); selected=data; reports=comparisons; saved.value=id; actual(data);evidence();buttons();
    el("replay-note").textContent=(data["replay_metadata.json"]?"Selected replay: ":"Selected run: ")+id+
      (reports.comparison?". The saved comparison is ready to review.":". Choose the number of replays, then click Replay This Run.");
  }
  const updateJournal=setupJournal(async id=>{
    try{if(id)await loadRun(id);else el("example-button").click();location.hash="results";}
    catch(error){warn(error);}
  },warn);
  async function refreshList(){
    const data=await api("journal"), previous=saved.value;
    saved.replaceChildren(new Option("Choose a run",""));
    for(const entry of data.entries)saved.add(new Option(stamp.format(new Date(entry.started))+" · "+(faultNames[entry.fault]??entry.fault)+(entry.replay_of?" · Replay":"")+" · "+entry.run_id.slice(-8),entry.run_id));
    saved.value=previous;
    const latest=data.entries[0]?.run_id;
    if(latest && selectionVersion===0)await loadRun(latest);
    await updateJournal(data,id=>selected?.["summary.json"].run_id===id?selected:api("runs/"+id));
  }
  async function submit(path,body){
    if(posting || busy || !connected)return;
    posting=true; buttons(); el("workspace-error").textContent="";
    try{await api(path,body);busy=true;}catch(error){warn(error);}
    finally{posting=false;buttons();}
  }
  async function poll(){
    try {
      const state=await api("status"); connected=true; busy=state.busy;
      document.querySelector(".signal").className="signal "+(busy?"working":"online");
      el("lab-status").textContent=state.message;
      el("progress-history").hidden=!state.history.length;
      el("progress-list").replaceChildren(...state.history.map(message=>node("li",message)));
      if(handledJob===null)handledJob=busy?state.job-1:state.job;
      if(!busy && state.job!==handledJob){
        await refreshList();
        if(state.run_id){await loadRun(state.run_id);location.hash="results";}
        if(state.error)warn(Error(state.error));
        handledJob=state.job;
      }
    }catch(error){connected=false;document.querySelector(".signal").className="signal";el("lab-status").textContent="Waiting for the local dashboard service to reconnect.";}
    finally{buttons();window.setTimeout(poll,busy?350:1000);}
  }
  form.elements.fault.onchange=faultFields;
  form.addEventListener("input",preview);
  form.onsubmit=event=>{
    event.preventDefault();
    const settings=Object.fromEntries(new FormData(form));
    for(const key of Object.keys(settings))if(key!=="fault")settings[key]=Number(settings[key]);
    submit("runs",settings);
  };
  el("replay-live").onclick=()=>{
    const input=el("trial-count");
    if(selected && input.reportValidity())submit("replay",{run_id:selected["summary.json"].run_id,trials:input.valueAsNumber});
  };
  el("reset-live").onclick=()=>submit("reset",{});
  saved.onchange=()=>{const id=saved.value;clearSelection();if(id)loadRun(id).catch(warn);};
  el("view-run").onclick=()=>{showRun(selected);location.hash="results";};
  el("view-comparison").onclick=()=>{showReport(reports.comparison);location.hash="results";};
  el("view-trials").onclick=()=>{showReport(reports.aggregate);location.hash="results";};
  el("check-health").onclick=async()=>{
    const button=el("check-health");button.disabled=true;
    try{const check=await api("health-check");el("health-result").textContent=check.healthy?"Server responded healthy in "+check.elapsed_ms+" ms.":"The server did not return a healthy response.";}
    catch(error){el("health-result").textContent=error.message;}finally{button.disabled=false;}
  };
  const defaults=el("defaults-form"), key="faultlab.workload-defaults";
  const fields=["requests","interval","timeout"];
  function applyDefaults(values){
    for(const field of fields){
      if(!Number.isFinite(values?.[field]))continue;
      const input=defaults.elements[field], prior=input.value;
      input.value=values[field];
      if(input.validity.valid)form.elements[field].value=input.value;
      else input.value=prior;
    }
  }
  try{applyDefaults(JSON.parse(localStorage.getItem(key)));}catch{/* Browser storage may be unavailable. */}
  defaults.onsubmit=event=>{
    event.preventDefault();
    const values=Object.fromEntries(fields.map(f=>[f,defaults.elements[f].valueAsNumber]));
    try{localStorage.setItem(key,JSON.stringify(values));applyDefaults(values);preview();el("defaults-status").textContent="Defaults saved.";}
    catch{el("defaults-status").textContent="Browser storage is unavailable.";}
  };
  navigate();actual(null);evidence();buttons();faultFields();
  refreshList().catch(warn).finally(poll);
})();
