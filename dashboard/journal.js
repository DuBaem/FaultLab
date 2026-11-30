
"use strict";
const faultNames = {latency:"Network latency",packet_loss:"Packet loss",disconnect:"Network disconnect",process_failure:"Process failure"};
const stamp = new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
function downloadJSON(name, data) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)+"\n"],{type:"application/json"}));
  const link=node("a");link.href=url;link.download=name;link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function localDate(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
function monday(date) {
  const first=new Date(date.getFullYear(), date.getMonth(), date.getDate());
  first.setDate(first.getDate()-(first.getDay()+6)%7);return first;
}
function addDays(date, days) {
  const next=new Date(date);next.setDate(next.getDate()+days);return next;
}
function ledger(host, rows, openRun) {
  host.replaceChildren();
  if(!rows.length){host.append(node("p","No saved dashboard experiments in this period.","sub"));return;}
  const wrapper=node("div",null,"scroll"),grid=node("table",null,"ledger"),head=grid.createTHead().insertRow();
  for(const label of ["Experiment","Started","Type","Fault confirmed","HTTP failures","Cleanup"]){
    const th=node("th",label);th.scope="col";head.append(th);
  }
  const body=grid.createTBody();
  for(const entry of rows){
    const tr=body.insertRow(), button=node("button",faultNames[entry.fault]??entry.fault);
    button.title=entry.run_id;button.onclick=()=>openRun(entry.run_id);tr.insertCell().append(button);
    const values=[stamp.format(new Date(entry.started)),entry.replay_of?"Replay":"Original",
      entry.confirmed==null?"Unknown":String(entry.confirmed),entry.requests==null?"Unmeasured":entry.failures+" / "+entry.requests,
      entry.cleanup?"Verified":"Unverified"];
    for(const value of values)tr.insertCell().textContent=value;
  }
  wrapper.append(grid);host.append(wrapper);
}
function setupJournal(openRun, warn) {
  let entries=[], unreadable=[], chosenWeek=false, featured=null, report={};
  const dateField=el("week-date"), fallback=JSON.parse(el("example").textContent);
  function feature(data, id){
    const run=validateRun(data), stats=requestStats(run.observations);
    const action=run.scenario?.actions?.[0], name=faultNames[action?.type]??"Experiment";
    el("feature-origin").textContent=id?"Latest saved experiment":"Built-in Docker example";
    el("feature-title").textContent=name;
    el("feature-detail").textContent=stamp.format(new Date(run.summary.started_at))+" · "+(run.replay?"Replay":"Original run");
    const values=el("feature-values");values.replaceChildren();
    for(const [label,value] of [["Requests",run.readingsMissing?"—":stats.count],["Failures",run.readingsMissing?"—":stats.failures],["Median",unit(stats.median," ms",1)]]){
      const pair=node("div");pair.append(node("dt",label),node("dd",value));values.append(pair);
    }
    const host=el("feature-trace");host.replaceChildren();timeline(host,run);
    el("feature-open").onclick=()=>openRun(id);
  }
  function renderWeek(){
    const value=dateField.value;
    if(!value)return;
    const first=monday(new Date(value+"T12:00:00")), end=addDays(first,7);
    dateField.value=localDate(first);
    const rows=entries.filter(r=>new Date(r.started)>=first && new Date(r.started)<end);
    const measured=rows.filter(r=>r.requests!=null), confirmed=rows.filter(r=>r.confirmed!=null);
    const timeoutRuns=measured.filter(row=>row.timeouts!=null);
    const sum=(items,key)=>items.reduce((a,r)=>a+r[key],0);
    const total={runs:rows.length,replays:rows.filter(r=>r.replay_of).length,measured_runs:measured.length,
      runs_with_event_logs:confirmed.length,confirmed_faults:sum(confirmed,"confirmed"),
      http_requests:sum(measured,"requests"),http_failures:sum(measured,"failures"),
      runs_with_timeout_counts:timeoutRuns.length,timeouts:sum(timeoutRuns,"timeouts")};
    const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
    report={week_start:localDate(first),week_end:localDate(addDays(end,-1)),time_zone:tz,totals:total,runs:rows,unreadable_folders:unreadable};
    const human=new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",year:"numeric"});
    el("week-label").textContent=human.format(first)+" – "+human.format(addDays(end,-1));
    el("week-zone").textContent="Monday through Sunday · "+tz;
    const host=el("weekly-content");host.replaceChildren();
    cards(host,[["Saved runs",total.runs],["Controller-confirmed faults",total.confirmed_faults],["HTTP requests",total.http_requests],["HTTP failures",total.http_failures],["Timeouts",total.timeouts]]);
    if(measured.length<rows.length || confirmed.length<rows.length){
      host.append(node("p","Request totals cover "+measured.length+" measured runs. Fault counts cover "+confirmed.length+" event logs.","sub"));
    }
    if(timeoutRuns.length<measured.length)host.append(node("p","Timeout totals cover "+timeoutRuns.length+" runs with a recorded timeout outcome.","sub"));
    if(unreadable.length)host.append(node("p","Unreadable folders excluded: "+unreadable.join(", "),"warning"));
    const list=node("div");host.append(list);ledger(list,rows,openRun);
    const timed=rows.filter(r=>r.timing);
    if(timed.length){
      const durations=section(host,"Measurement times");
      table(durations,["Run ID","Experiment through save","Save observations and workload"],
        timed.map(r=>[r.run_id,unit(r.timing.experiment_seconds," s",3),unit(r.timing.observations_and_config_save_ms," ms",3)]));
    }
  }
  dateField.value=localDate(monday(new Date()));
  dateField.onchange=()=>{chosenWeek=true;renderWeek();};
  for(const [id,delta] of [["prev-week",-7],["next-week",7]]){
    el(id).onclick=()=>{chosenWeek=true;dateField.value=localDate(addDays(new Date(dateField.value+"T12:00:00"),delta));renderWeek();};
  }
  el("download-week").onclick=()=>downloadJSON("FaultLab-week-"+report.week_start+".json",report);
  feature(fallback,null);renderWeek();
  return async (data, fetchRun)=>{
    entries=data.entries;unreadable=data.unreadable;
    ledger(el("recent-log"),entries.slice(0,6),openRun);
    if(entries.length && !chosenWeek){dateField.value=localDate(monday(new Date(entries[0].started)));chosenWeek=true;}
    renderWeek();
    const id=entries[0]?.run_id??null;
    if(id!==featured){
      featured=id;
      try{const result=id?await fetchRun(id):fallback;if(featured===id)feature(result,id);}
      catch(error){if(featured===id){featured=null;feature(fallback,null);warn(error);}}
    }
  };
}
