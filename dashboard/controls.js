/* Run controls are served only by the local Flask app. */
(() => {
  const form = el("lab-form"), saved = el("saved-runs");
  let busy = true, connected = false, selected = null, reports = {};
  let handledJob = 0, selectionVersion = 0, posting = false;
  function faultFields() {
    for (const [id, fault] of [["delay-field","latency"],["loss-field","packet_loss"]]) {
      const field = el(id);
      field.hidden = form.elements.fault.value !== fault;
      field.querySelector("input").disabled = field.hidden;
    }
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
    selectionVersion++; selected=null; reports={}; saved.value=""; buttons();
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
  function warn(error) {el("error").textContent=error.message;}
  async function loadRun(id) {
    const version=++selectionVersion;
    const [data,comparisons]=await Promise.all([api("runs/"+id),api("runs/"+id+"/comparisons")]);
    if(version!==selectionVersion)return;
    showRun(data); selected=data; reports=comparisons; saved.value=id; buttons();
  }
  async function refreshList(){
    const ids=await api("runs"), previous=saved.value;
    saved.replaceChildren(new Option("Choose a run",""));
    for(const id of ids)saved.add(new Option(id,id));
    saved.value=previous; return ids;
  }
  async function submit(path,body){
    if(posting || busy || !connected)return;
    posting=true; buttons(); el("error").textContent="";
    try{await api(path,body);busy=true;}catch(error){warn(error);}
    finally{posting=false;buttons();}
  }
  async function poll(){
    try {
      const state=await api("status"); connected=true; busy=state.busy;
      el("lab-status").textContent=state.message;
      el("progress-history").hidden=!state.history.length;
      el("progress-list").replaceChildren(...state.history.map(message=>node("li",message)));
      if(!busy && state.job!==handledJob){
        await refreshList();
        if(state.run_id)await loadRun(state.run_id);
        if(state.error)warn(Error(state.error));
        handledJob=state.job;
      }
    }catch(error){connected=false;el("lab-status").textContent="Waiting for the local dashboard service to reconnect.";}
    finally{buttons();window.setTimeout(poll,busy?350:1000);}
  }
  form.elements.fault.onchange=faultFields;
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
  el("view-run").onclick=()=>showRun(selected);
  el("view-comparison").onclick=()=>showReport(reports.comparison);
  el("view-trials").onclick=()=>showReport(reports.aggregate);
  buttons();faultFields();
  refreshList().catch(warn).finally(poll);
})();
