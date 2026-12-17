import {demoHistory} from './demo.mjs?v=29';
import {Octopus,RateLimitError,minuteUsage,diagnosticValue} from './api.mjs?v=38';
import {HALF,baseline,budgetPlan,applyBudget,progress,cumulativeLines,projectUsage,savingPrompt,normalizeEvents,confirmed,reconcileResults,num,historyRows,sessionSummary,updateBookings,outcomeGroups,compareOutcomes,lastCompleted,estimateResult,sessionTotals,durationLabel} from './model.mjs?v=38';
const $=id=>document.getElementById(id);
const time=t=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit'}).format(new Date(t));
const date=t=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',weekday:'short',day:'numeric',month:'short'}).format(new Date(t));
let client=null,generation=0,busy=false,timer,failures=0,sessionTime=0,live=null,slots=[],events=[],participated=[],meters=[],selected=null,historyCache=null,holidays=null,demo=false,demoNow=0;
const now=()=>demo?demoNow:Date.now();
const message=s=>{$('status').textContent=s;};
function option(select,value,text){const o=document.createElement('option');o.value=value;o.textContent=text;select.append(o);}
const storageName='octopus-power-down-progress:connection';
const pollMs=60000;
function isActive(t){
  return !!selected && selected.start<=t && t<selected.end;
}
const cooldownKey=storageName+':telemetry-retry';
let retryAt=0,limitedCount=0,lastPoll=0,lastDevice=null,lastSessionCheck=0,baselineFetched=0;
function cooldown(){
  try{return Math.max(retryAt,Number(localStorage.getItem(cooldownKey))||0);}
  catch{return retryAt;}
}
function pauseTelemetry(error){
  const delay=Math.max(error.delay,Math.min(60,5*2**limitedCount)*60000);
  limitedCount++;
  retryAt=Date.now()+delay;
  try{localStorage.setItem(cooldownKey,String(retryAt));}catch{}
}
let saved=false, expanded=false, sessionsFailed=false, enrolled=false;
// Only the last summary of each kind survives a reload in a remembered tab.
const summaryKey=storageName+':tab';
let summaries={};
function saveSummary(kind,value){
  summaries[kind]=value;
  if(saved)try{sessionStorage.setItem(summaryKey,JSON.stringify(summaries));}catch{}
}
function sameSession(a,b){
  return a?.id===b.id&&a.start===b.start&&a.end===b.end;
}
function scope(e){
  const m=meter();
  return {id:e.id,start:e.start,end:e.end,meter:[m.mpan,m.serial,$('region').value].join('/')};
}
function matchingSummary(kind,e){
  const item=kind==='budget'?summaries.budgets?.find(b=>sameSession(b,e)&&b.meter===scope(e).meter):summaries[kind];
  return sameSession(item,e)&&item.meter===scope(e).meter?item:null;
}
function forget(){
  try{sessionStorage.removeItem(summaryKey);}catch{}
  try{localStorage.removeItem(storageName);}
  catch {if(saved){$('storage-note').textContent=$('connect-status').textContent='Could not remove key. Clear browser site data.';return false;}}
  saved=false;$('forget').hidden=true;
  return true;
}
function disconnect(){
  if(!demo&&!forget())return;
  reset();
}
const connectLabel=$('connect-button').textContent;
function placeholderRows(container,count){
  const rows=Array.from({length:count},()=>{
    const row=document.createElement('i');
    row.className='placeholder loading-row';
    row.setAttribute('aria-hidden','true');
    return row;
  });
  container.replaceChildren(...rows);
}
function setLoading(initial,baseline=false){
  const loading=initial||baseline;
  if($('dashboard').getAttribute('aria-busy')!==String(loading))$('dashboard').setAttribute('aria-busy',String(loading));
  $('loading-banner').hidden=!initial;
  $('loading-history').hidden=!loading;
  $('loading-panel').hidden=!loading;
  $('event-banner').hidden=initial;
  $('session-details').hidden=loading;
  $('disconnect').disabled=initial&&!meters.length;
  const label=initial?'Loading Power Downs…':baseline?'Loading your budget…':'';
  if($('loading-status').textContent!==label)$('loading-status').textContent=label;
}
function reset(){
  setLoading(false);
  summaries={};
  $('budget-change').hidden=true;
  recap=null;
  $('recap').hidden=true;
  $('recap-rows').replaceChildren();
  $('recap-title').textContent=$('recap-date').textContent=$('recap-note').textContent='';
  $('finish-demo').hidden=true;
  $('session-details').open=false;
  $('plan-periods').replaceChildren();
  $('baseline-note').textContent='';
  byHour=false;
  sortKey='start';descending=true;lastSessionCheck=0;lastDevice=null;lastPoll=0;baselineFetched=0;
  expanded=false;sessionsFailed=false;enrolled=false;
  $('results').replaceChildren();$('past').hidden=true;$('storage-note').textContent='';
  $('forget').hidden=!saved;$('refresh').disabled=false;
  $('meter-label').hidden=$('meter-help').hidden=$('event-label').hidden=true;
  generation++;if(client)client.close();client=null;clearTimeout(timer);busy=false;failures=0;sessionTime=0;live=null;slots=[];events=[];participated=[];meters=[];selected=null;historyCache=null;holidays=null;demo=false;
  $('key').value='';$('account').replaceChildren();
  $('picker').hidden=true;$('account').disabled=true;$('key-entry').hidden=false;
  $('key').disabled=false;$('connect-status').textContent='';$('connect-button').textContent=connectLabel;
  closeHelp();
  clearAudit();
  clearDiagnostics();
  $('diagnostics').open=false;
  $('diagnostic-session').replaceChildren();
  $('audit').open=false;
  $('audit-session').replaceChildren();
  $('patterns').open=false;
  $('insights').replaceChildren();
  $('pattern-rows').replaceChildren();
  $('pattern-total').replaceChildren();
  $('success-key').hidden=true;
  ['meter','event','breakdown','chart','saved-total','success-title','success-bar','share-SUCCESS','share-PARTIAL_SUCCESS','share-FAIL'].forEach(id=>$(id).replaceChildren());['budget','baseline-watts','watts','total'].forEach(id=>metric(id,null,''));['event-time','budget-until','comparison','data-state','chart-caption','countdown'].forEach(id=>$(id).textContent='');$('setup').hidden=false;$('dashboard').hidden=true;$('connect-button').disabled=false;message('');
}
function showDashboard(){
  $('setup').hidden=true;$('dashboard').hidden=false;
  $('mode').textContent=demo?'DEMO · SAMPLE DATA':'YOUR METER';
  $('disconnect').textContent=demo?'Exit demo':saved?'Disconnect & forget':'Disconnect';
  $('meter-label').hidden=$('meter-help').hidden=meters.length<=1;
  render();
}
const help=$('partial-help'),toggle=$('partial-toggle'),tip=$('partial-tip');
function showHelp(open){
  tip.hidden=!open;
  toggle.setAttribute('aria-expanded',String(open));
}
let pinned=false;
function closeHelp(){pinned=false;showHelp(false)}
help.onpointerenter=e=>{if(e.pointerType==='mouse')showHelp(true)};
help.onpointerleave=()=>{if(!pinned&&!tip.contains(document.activeElement))closeHelp()};
toggle.onclick=()=>{pinned=!pinned;showHelp(pinned)};
help.onfocusout=e=>{if(!help.contains(e.relatedTarget))closeHelp()};
document.addEventListener('pointerdown',e=>{if(!help.contains(e.target))closeHelp()});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!tip.hidden){
    if(tip.contains(document.activeElement))toggle.focus();
    closeHelp();
  }
});
let byHour=false;
function renderInsights(groups,overall){
  const root=$('insights');
  root.replaceChildren();
  const result=compareOutcomes(groups);
  const kind=byHour?'start hours':'days of the week';
  const percent=new Intl.NumberFormat('en-GB',{style:'percent',maximumFractionDigits:1});
  const pct=value=>percent.format(value);
  if(result.state==='sparse'){
    root.textContent=`Too early to compare. We need two different ${kind} with at least 5 confirmed sessions each.`;
    return;
  }
  if(result.state==='similar'){
    root.textContent=result.low===result.high
      ?`Your full success rate was ${pct(result.low)} across all qualifying ${kind}.`
      :`Little difference between ${kind}. Your full success rate ranged from ${pct(result.low)} to ${pct(result.high)}.`;
    return;
  }
  const names={Mon:'Mondays',Tue:'Tuesdays',Wed:'Wednesdays',Thu:'Thursdays',Fri:'Fridays',Sat:'Saturdays',Sun:'Sundays'};
  const list=new Intl.ListFormat('en-GB');
  const label=group=>list.format(group.labels.map(key=>byHour?key+'–'+key.slice(0,2)+':59':names[key]));
  const {best,hardest}=result;
  for(const g of [best,hardest]){
    const card=document.createElement('section');
    const caption=document.createElement('span'),title=document.createElement('h3'),copy=document.createElement('p');
    const strong=g===best;
    card.className=strong?'strongest':'toughest';
    caption.textContent=strong?'Highest full success rate':'Lowest full success rate';
    title.textContent=label(g)+(byHour?' starts':'');
    copy.textContent=`Full success in ${g.full} of ${g.total} sessions (${pct(g.rate)}).`;
    if(strong)copy.textContent+=` Your overall rate was ${pct(overall.counts.SUCCESS/overall.classified)}.`;
    else copy.textContent+=` ${g.partial} partial, ${g.failed} unsuccessful.`;
    card.append(caption,title,copy);
    root.append(card);
  }
  const tip=document.createElement('p');
  const when=byHour?label(hardest)+' starts':'sessions on '+label(hardest);
  tip.textContent=hardest.partial>hardest.failed
    ?`For ${when}, check your budget again at each half-hour. Earlier savings don’t carry over.`
    :`For ${when}, try delaying the dishwasher or washing machine until the session ends.`;
  root.append(tip);
}
function renderPatterns(){
  const past=events.filter(e=>e.end<=now());
  const groups=outcomeGroups(past,byHour);
  const overall={label:'All',...sessionSummary(past)};
  renderInsights(groups,overall);
  $('by-hour').setAttribute('aria-pressed',String(byHour));
  $('by-day').setAttribute('aria-pressed',String(!byHour));
  $('pattern-group').textContent=byHour?'Hour':'Day';
  $('pattern-note').textContent=byHour?'All sessions by UK start hour':'All sessions by UK start day';
  const body=$('pattern-rows');
  body.replaceChildren();
  const percent=new Intl.NumberFormat('en-GB',{style:'percent',maximumFractionDigits:1});
  const footer=$('pattern-total');
  footer.replaceChildren();
  for(const group of [...groups,overall]){
    const {label,classified,counts}=group;
    const row=(group===overall?footer:body).insertRow();
    const heading=document.createElement('th');
    heading.scope='row';
    heading.textContent=label;
    row.append(heading);
    row.insertCell().textContent=classified;
    for(const state of ['SUCCESS','PARTIAL_SUCCESS','FAIL']){
      const cell=row.insertCell();
      cell.className=state;
      cell.textContent=percent.format(counts[state]/classified);
    }
  }
}
$('patterns').ontoggle=()=>{if($('patterns').open)renderPatterns()};
$('by-day').onclick=()=>{byHour=false;renderPatterns()};
$('by-hour').onclick=()=>{byHour=true;renderPatterns()};
function renderSummary(past){
  const {counts,classified,total}=sessionSummary(past);
  $('saved-total').textContent=total===null?'—':total.toFixed(3)+' kWh';
  const bar=$('success-bar'),legend=$('success-key');
  bar.replaceChildren();legend.hidden=!classified;
  $('patterns').hidden=!classified;
  if($('patterns').open)renderPatterns();
  bar.toggleAttribute('hidden',!classified);
  $('success-title').textContent=classified?'Session success':'No confirmed outcomes yet';
  if(!classified)return;
  let offset=0;
  const percent=new Intl.NumberFormat('en-GB',{style:'percent',maximumFractionDigits:1});
  for(const state of ['SUCCESS','PARTIAL_SUCCESS','FAIL']){
    const share=counts[state]/classified;
    const segment=document.createElementNS('http://www.w3.org/2000/svg','rect');
    segment.setAttribute('x',offset);
    segment.setAttribute('width',share*100);
    segment.setAttribute('height',1);
    segment.setAttribute('class',state);
    bar.append(segment);
    offset+=share*100;
    $('share-'+state).textContent=percent.format(share);
  }
}
let sortKey='start',descending=true;
const sortButtons=document.querySelectorAll('#history button[data-sort]');
for(const button of sortButtons){
  button.onclick=()=>{
    descending=sortKey===button.dataset.sort?!descending:true;
    sortKey=button.dataset.sort;
    historyList();
  };
}
function historyList(){
  const past=events.filter(e=>e.end<=now()).reverse();
  $('past').hidden=!past.length;
  renderSummary(past);
  $('more').hidden=past.length<=5;
  $('more').textContent=expanded?'Show fewer':'Show all ('+past.length+')';
  for(const button of sortButtons){
    const th=button.closest('th');
    if(button.dataset.sort===sortKey)th.setAttribute('aria-sort',descending?'descending':'ascending');
    else th.removeAttribute('aria-sort');
  }
  const rows=historyRows(past,sortKey,descending);
  $('results').replaceChildren();
  for(const e of rows.slice(0,expanded?rows.length:5)){
    const row=$('results').insertRow();
    const when=row.insertCell(),result=row.insertCell(),energy=row.insertCell(),points=row.insertCell();
    when.textContent=new Date(e.start).toLocaleDateString('en-GB',{timeZone:'Europe/London',day:'numeric',month:'short',year:'numeric'});
    const period=document.createElement('small');
    period.textContent=time(e.start)+'–'+time(e.end);
    when.append(period);
    const badge=document.createElement('span');
    badge.className='outcome '+(e.resultsStatus||'');
    badge.textContent=e.label;
    result.className='result-column';
    result.append(badge);
    const compact=badge.cloneNode(true);
    compact.classList.add('compact');
    when.append(compact);
    energy.textContent=e.rewarded==null?'—':e.rewarded.toFixed(3);
    points.textContent=e.points==null?'—':e.points.toLocaleString('en-GB');
    if(e.points==null&&e.pence!=null){
      const cash=document.createElement('small');
      cash.textContent='£'+(e.pence/100).toFixed(2);
      points.append(cash);
    }
  }
}
$('more').onclick=()=>{expanded=!expanded;historyList();};
// Comparisons are requested explicitly and stay in memory only.
let auditRequest=0;
function clearAudit(){
  auditRequest++;
  $('compare').disabled=false;
  $('audit-output').hidden=true;
  $('audit-loading').replaceChildren();
  $('audit-rows').replaceChildren();
  $('audit-status').textContent=$('audit-source').textContent='';
}
function sessionOptions(select,past,clear){
  const previous=select.value;
  select.replaceChildren();
  for(const e of past){
    const day=new Date(e.start).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/London'});
    option(select,e.id,day+' · '+time(e.start)+'–'+time(e.end));
  }
  if(past.some(e=>e.id===previous))select.value=previous;
  if(previous!==select.value)clear();
}
function auditOptions(){
  const past=events.filter(e=>e.end<=now()).reverse();
  const settled=past.filter(e=>confirmed(e)&&(!demo||e.demoPeriods));
  $('audit').hidden=!settled.length;
  sessionOptions($('audit-session'),settled,clearAudit);
  $('diagnostics').hidden=demo||!past.length;
  sessionOptions($('diagnostic-session'),demo?[]:past,clearDiagnostics);
}

let diagnosticRequest=0;
function clearDiagnostics(){
  diagnosticRequest++;
  $('diagnose').disabled=false;
  $('diagnostic-status').textContent='';
  $('diagnostic-output').replaceChildren();
}
$('diagnostic-session').onchange=clearDiagnostics;
$('diagnose').onclick=async()=>{
  const e=events.find(item=>item.id===$('diagnostic-session').value);
  const c=client,m=meter();
  if(!e||!c||!m||demo||e.end>now())return;
  clearDiagnostics();
  const request=diagnosticRequest;
  const status=$('diagnostic-status'),output=$('diagnostic-output');
  $('diagnose').disabled=true;
  status.textContent='Checking readings…';
  let limited=false;
  async function read(fn){
    if(request!==diagnosticRequest||limited)return 'Skipped';
    try{return await fn();}
    catch(error){
      if(error instanceof RateLimitError){limited=true;return 'Rate limited';}
      return 'Request failed';
    }
  }
  try{
    const original=await read(()=>c.history(m,e.start,e.end));
    const extended=await read(()=>c.history(m,e.start,e.end+HALF));
    const sources=[['Meter','meter',{original,extended}]];
    for(const [label,key,group] of [['Mini · 30 min','half','HALF_HOURLY'],['Mini · 1 min','minutes','ONE_MINUTE']]){
      const data=!m.device?'No device':cooldown()>now()?'On cooldown':
        await read(()=>c.diagnosticTelemetry(m,e.start,e.end,group));
      sources.push([label,key,typeof data==='string'?{original:data,extended:data}:data]);
    }
    if(request!==diagnosticRequest)return;
    for(let start=e.start;start<=e.end;start+=HALF){
      const table=document.createElement('table');
      table.createCaption().textContent=time(start)+'–'+time(start+HALF)+(start===e.end?' · After session':'');
      const head=table.createTHead().insertRow();
      for(const label of ['Source','To '+time(e.end),'To '+time(e.end+HALF)]){
        const th=document.createElement('th');th.scope='col';th.textContent=label;head.append(th);
      }
      const body=table.createTBody();
      for(const [label,key,data] of sources){
        const row=body.insertRow(),th=document.createElement('th');
        th.scope='row';th.textContent=label;row.append(th);
        for(const window of ['original','extended']){
          const value=diagnosticValue(key,data[window],start,time);
          const outside=start===e.end&&window==='original';
          row.insertCell().textContent=outside&&['No record','0/30 · No records'].includes(value)?'Outside query':value;
        }
      }
      output.append(table);
    }
    status.textContent=limited?'Rate limited. Try again later.':'UK time · Mini readings grouped by timestamp.';
  }finally{
    if(request===diagnosticRequest)$('diagnose').disabled=false;
  }
};
$('audit-session').onchange=clearAudit;
$('compare').onclick=async()=>{
  const e=events.find(item=>item.id===$('audit-session').value);
  if(!e||!confirmed(e))return;
  clearAudit();
  const request=auditRequest;
  $('compare').disabled=true;
  $('audit-status').textContent='Comparing session totals…';
  const original=demo?null:matchingSummary('estimate',e);
  let totals=original?.totals;
  let source=original?'First estimate in this tab · '+date(original.at)+' '+time(original.at)+'.':'';
  const baseline=e.reportedBaseline,used=e.reportedUsage;
  try{
    if(demo){
      totals=sessionTotals({complete:true,periods:e.demoPeriods});
      source='Example comparison · Fictional data.';
    }else if(!totals){
      placeholderRows($('audit-loading'),3);
      const result=await fetchBaseline(client,meter(),e,generation,true);
      if(request!==auditRequest||!result)return;
      totals=sessionTotals(estimateResult(e,result.slots,{rows:[],through:e.start},result.history));
      source='Recalculated from current meter history. The original estimate may differ.';
    }
    const format=value=>Number.isFinite(value)?value.toFixed(3):'—';
    // Compare the displayed values so the explanation agrees with the table.
    const differences=[];
    const wh=value=>Math.round(Number(format(value))*1000);
    for(const [label,ours,theirs] of [['Baseline',totals.baseline,baseline],['Used',totals.used,used],['Saved',totals.saved,e.reportedSaved]]){
      const row=$('audit-rows').insertRow();
      const heading=document.createElement('th');
      heading.scope='row';
      heading.textContent=label;
      row.append(heading);
      const diff=Number.isFinite(ours)&&Number.isFinite(theirs)?(wh(ours)-wh(theirs))/1000:null;
      differences.push(diff);
      for(const text of [format(ours),format(theirs)])row.insertCell().textContent=text;
    }
    const [baseDiff,useDiff,saveDiff]=differences;
    const summary=saveDiff===null?'Savings comparison unavailable.':saveDiff===0?'Savings match to 3 decimal places.':
      `We estimated ${format(Math.abs(saveDiff))} kWh ${saveDiff>0?'more':'less'} saved than Octopus.`;
    const detail=baseDiff===null||useDiff===null?'Some totals are unavailable.':
      baseDiff===0&&useDiff===0?'Baseline and usage match to 3 decimal places.':
      baseDiff===0?'Baseline matches. Usage differs.':useDiff===0?'Usage matches. Baseline differs.':'Both baseline and usage differ.';
    $('audit-status').textContent=summary+' '+detail+(e.retained?' Showing the last confirmed result.':'');
    $('audit-source').textContent=source+' Tracker uses import only.';
    $('audit-output').hidden=false;
  }catch{
    if(request===auditRequest)$('audit-status').textContent='Couldn’t load meter history. Try again later.';
  }finally{
    if(request===auditRequest){
      $('audit-loading').replaceChildren();
      $('compare').disabled=false;
    }
  }
};

let recap=null;
const recapWindow=24*60*60000;
function recentSession(){
  const t=now();
  return events.some(e=>e.start<=t&&t<e.end)?null:lastCompleted(events,t);
}
function drawRecap(){
  const e=recentSession();
  $('recap').hidden=!e;
  if(!e)return;
  const info=recap?.id===e.id?recap:null;
  const estimate=info?.estimate;
  const title=$('recap-title'),note=$('recap-note'),rows=$('recap-rows');
  $('recap-date').textContent=new Date(e.start).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/London'})+' · '+time(e.start)+'–'+time(e.end);
  rows.replaceChildren();
  title.className='';
  if(confirmed(e)){
    title.className=e.resultsStatus;
    title.textContent={SUCCESS:'Full success',PARTIAL_SUCCESS:'Partial success',FAIL:'Unsuccessful'}[e.resultsStatus];
    note.textContent=[e.retained?'Last confirmed by Octopus · No fresh result':'Confirmed by Octopus',e.rewarded!=null?e.rewarded.toFixed(3)+' kWh saved':null,
      e.points!=null?e.points.toLocaleString('en-GB')+' Octopoints':null].filter(Boolean).join(' · ');
    return;
  }
  title.textContent='Result pending';
  note.textContent=info?.message||(e.resultsStatus==='MISSING_READINGS'?
    'Octopus reported missing readings. Tap Refresh to check again.':
    'Tap Refresh to check for an Octopus result.');
  if(!estimate)return;
  if(estimate.complete){
    title.className=estimate.status;
    title.textContent=estimate.hits===0?'Target missed':estimate.hits===estimate.periods.length?
      'Target met':`Target met in ${estimate.hits} of ${estimate.periods.length} half‑hours`;
    if(!demo&&!matchingSummary('estimate',e)){
      saveSummary('estimate',{...scope(e),totals:sessionTotals(estimate),at:now()});
    }
    title.textContent='Tracker estimate · '+title.textContent;
    note.textContent=sessionTotals(estimate).saved.toFixed(3)+' kWh estimated savings · '+
      (e.resultsStatus==='MISSING_READINGS'?'Octopus reported missing readings.':'Octopus result pending.');
  }
  for(const p of estimate.periods){
    const row=document.createElement('div'),outcome=document.createElement('strong');
    row.append(time(p.start)+'–'+time(p.end));
    outcome.className=p.hit===null?'':p.hit?'SUCCESS':'FAIL';
    const usage=p.used!==null?p.used.toFixed(3)+' kWh used':
      p.minuteCount==null?'Usage unavailable':`${p.minuteCount} of 30 Home Mini readings`;
    const target=p.target===null?'Baseline unavailable':`Baseline: ${p.target.toFixed(3)} kWh`;
    outcome.textContent=p.hit===null?usage+' · '+target:
      Math.abs(p.target-p.used)<1e-9?'At baseline':Math.abs(p.target-p.used).toFixed(3)+' kWh '+(p.hit?'below':'above')+' baseline';
    if(p.halfHourly)outcome.append(' · Half-hourly Mini');
    row.append(outcome);
    rows.append(row);
  }
}
function nextRecapCheck(e,state){
  if(!e||state?.id!==e.id||confirmed(e)||state.attempts>=3||state.estimate?.complete||
    state.next>=e.end+recapWindow||now()>=e.end+recapWindow)return Infinity;
  return state.next;
}
async function updateRecap(c,m,g,force){
  const e=recentSession(),t=now();
  if(!e||confirmed(e)||!m||t-e.end>=recapWindow||document.hidden)return;
  if(recap?.id!==e.id)recap={id:e.id,attempts:0,next:0};
  const state=recap;
  const recheckFallback=force&&state.estimate?.periods.some(p=>p.halfHourly);
  if(state.estimate?.complete&&!recheckFallback)return;
  if(!force&&t<nextRecapCheck(e,state))return;
  state.attempts++;
  state.next=Infinity;
  state.message='Checking meter readings…';
  drawRecap();
  if(!state.estimate)placeholderRows($('recap-rows'),Math.ceil((e.end-e.start)/HALF));
  const errors=[];
  retryAt=cooldown();
  const recordError=(error,source)=>{
    if(error instanceof RateLimitError){
      pauseTelemetry(error);
      errors.push('Octopus rate limit.');
    }else errors.push(source+' unavailable.');
  };
  try{
    if(!state.slots?.length||force||state.slots.some(p=>p.kwh===null)){
      const result=await fetchBaseline(c,m,e,g,true);
      if(g!==generation||!result)return;
      state.slots=result.slots;
      state.history=result.history;
    }else{
      // The baseline is known. Only refresh the session's published half-hours.
      state.history=await c.history(m,e.start,e.end);
      if(g!==generation)return;
    }
  }catch(error){
    if(g!==generation)return;
    recordError(error,'Meter history');
  }
  const slots=state.slots?.length?state.slots:Array.from({length:(e.end-e.start)/HALF},
    (_,i)=>({start:e.start+i*HALF,end:e.start+(i+1)*HALF,kwh:null}));
  const estimate=data=>estimateResult(e,slots,data,state.history);
  const published=estimate({rows:[],through:e.start});
  if(published?.periods.some(p=>p.used===null)&&m.device&&Date.now()>=retryAt&&!document.hidden){
    try{
      const data=await c.telemetry(m,e.start,e.end);
      if(g!==generation)return;
      const previous=state.mini;
      state.mini=data;
      if(!document.hidden)await c.fillHalfHours(m,data,e.end,previous,published.periods);
      if(g!==generation)return;
    }catch(error){
      if(g!==generation)return;
      recordError(error,'Home Mini');
    }
  }
  state.estimate=state.mini?estimate(state.mini):published;
  const missingUsage=state.estimate?.periods.some(p=>p.used===null);
  if(missingUsage||errors.length){
    state.next=Math.max(retryAt,Date.now()+pollMs*state.attempts);
  }
  state.message=errors.length?errors.join(' '):missingUsage?
    'Incomplete session readings.':'Incomplete history for the baseline.';
  const next=nextRecapCheck(e,state);
  state.message+=Number.isFinite(next)?
    ` Next check at ${time(next)} UK time while this tab is visible.`:
    ' No automatic retries. Tap Refresh to check again.';
  drawRecap();
}

function populateEvents(){
  if(selected&&selected.end<=now()&&slots.length&&recap?.id!==selected.id){
    recap={id:selected.id,slots,attempts:0,next:0};
  }
  const old=selected?.id,t=now(),visible=events.filter(e=>e.end>t);
  $('event').replaceChildren();
  $('event-label').hidden=visible.length<=1;
  visible.forEach(e=>option($('event'),e.id,date(e.start)+' · '+time(e.start)+'–'+time(e.end)));
  selected=visible.find(e=>e.start<=t)||visible.find(e=>e.id===old)||visible[0]||null;
  if(selected)$('event').value=selected.id;
  if(selected?.id!==old){$('budget-change').hidden=true;slots=[];historyCache=null;live=null;message('');}
  historyList();
  auditOptions();
  drawRecap();
}
function meter(){return meters[Number($('meter').value)];}
function svgWriter(svg){
  return (name,attrs,text)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',name);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
    if(text!==undefined)el.textContent=text;
    svg.append(el);
  };
}
function drawSession(result,forecast){
  const active=isActive(now());
  $('used-key').hidden=!active||!result.periods.some(p=>p.used!==null);
  $('graph').hidden=!active&&result.total===null;
  if($('graph').hidden){$('chart').replaceChildren();return;}
  const note=$('forecast-note');
  note.textContent='';
  $('forecast-key').hidden=true;
  const svg=$('chart'),width=svg.clientWidth;
  // Use the same gutters for the axis and the half-hour strip below it.
  const gutters=getComputedStyle($('plan-periods'));
  const left=parseFloat(gutters.marginLeft),right=width-parseFloat(gutters.marginRight);
  svg.replaceChildren();
  svg.setAttribute('viewBox',`0 0 ${width} 260`);
  const add=svgWriter(svg);
  if(!selected||!slots.length){add('text',{x:width/2,y:130,'text-anchor':'middle'},'No event data yet');return;}
  const {periods,current}=result;
  const lines=cumulativeLines(periods);
  const last=lines.usage.at(-1);
  // Only project from an unbroken session total. The power budget is still per period.
  const projected=forecast&&last.time===current.until?last.kwh+forecast.extra:null;
  const peak=Math.max(.1,lines.baseline.at(-1).kwh,last.kwh,projected??0);
  const unit=10**Math.floor(Math.log10(peak/4));
  const tick=Math.ceil(peak*1.05/(4*unit))*unit;
  const max=tick*4;

  svg.setAttribute('aria-label','Session usage in kWh. Estimated baseline: '+lines.baseline.map(p=>time(p.time)+' '+p.kwh.toFixed(3)).join(', '));
  const step=(right-left)/periods.length,y=v=>212-v/max*185;
  const tickEvery=Math.ceil(60/step);
  for(let i=0;i<=4;i++){
    const value=max*i/4;
    add('line',{x1:left,x2:right,y1:y(value),y2:y(value),stroke:'#343d5c'});
    add('text',{x:left-8,y:y(value)+4,'text-anchor':'end'},value.toFixed(tick>=.1?1:2));
  }
  periods.forEach((p,i)=>{
    const x=left+i*step;
    if(active&&p===current)add('rect',{x,y:27,width:step,height:185,fill:'#96f7d1',opacity:.055});
    if(i)add('line',{x1:x,x2:x,y1:20,y2:219,stroke:'#8190b3','stroke-width':1.5});
    if(!i || (i%tickEvery===0 && right-x>=60)){
      add('text',{x,y:244,'text-anchor':i?'middle':'start'},time(p.start));
    }
  });
  const x=t=>left+step*(t-selected.start)/HALF;
  function plot(series,stroke){
    if(series.length<2)return;
    const points=series.map(p=>`${x(p.time)},${y(p.kwh)}`).join(' ');
    add('polyline',{points,fill:'none',stroke,'stroke-width':3,'stroke-linejoin':'round'});
  }
  plot(lines.baseline,'#ff758a');
  for(const p of lines.baseline){
    add('circle',{cx:x(p.time),cy:y(p.kwh),r:4,fill:'#ff758a'});
  }
  if(active)plot(lines.usage,'#96f7d1');
  if(projected!==null){
    $('forecast-key').hidden=false;
    const end=x(current.end);
    add('line',{'data-forecast':'',x1:x(last.time),x2:end,y1:y(last.kwh),y2:y(projected),stroke:'#ffce7a','stroke-width':3,'stroke-dasharray':'6 5'});
    add('circle',{cx:end,cy:y(projected),r:5,fill:'#1a2038',stroke:'#ffce7a','stroke-width':2.5});
  }
  if(lines.usage.length>1)add('circle',{cx:x(last.time),cy:y(last.kwh),r:5,fill:'#96f7d1'});
  if(periods.some(p=>p.until>p.start&&p.used===null)){
    note.textContent='Missing readings · Usage stops at the first gap.';
  }
  add('text',{x:right,y:244,'text-anchor':'end'},time(selected.end));
}
function metric(id,value,unit,digits=0){const el=$(id);el.replaceChildren();el.append(value===null?'—':(digits?Number(value).toFixed(digits):value.toLocaleString('en-GB'))+' ');if(value!==null){const small=document.createElement('small');small.textContent=unit;el.append(small);}}
function tileStatus(period,t,forecast,exhausted){
  if(t<period.start)return ['Upcoming',''];
  if(period.kwh===null)return ['Baseline unavailable',''];
  if(t<period.end){
    if(exhausted)return ['Limit reached','risk'];
    if(!forecast)return ['In progress',''];
    return forecast.cut?['Above pace','risk']:['On track','met'];
  }
  // A partial first half-hour can still have a valid total while the final minute is late.
  if(period.until<period.end||!Number.isFinite(period.used)){
    const count=live?.minuteCounts?.get(period.start);
    return [count==null?'Awaiting readings':`${count} of 30 readings`,''];
  }
  const delta=period.kwh-period.used;
  if(Math.abs(delta)<1e-9)return ['At baseline',''];
  const amount=Math.abs(delta).toFixed(3);
  const value=amount==='0.000'?'<0.001':amount;
  return delta>0?[`${value} kWh below baseline`,'met']:[`${value} kWh above baseline`,'missed'];
}
function renderPlan(periods,t,forecast,exhausted){
  const rows=$('plan-periods');
  const active=isActive(t);
  const statuses=periods.map(p=>{
    if(!active)return null;
    const [text,tone]=tileStatus(p,t,forecast,exhausted);
    return [p.halfHourly?text+' · Half-hourly Mini':text,tone];
  });
  const key=periods.map((p,i)=>[p.start,p.kwh,p.available,statuses[i]].join(':')).join('|');
  if(key&&rows.childElementCount&&rows.dataset.plan===key)return;
  const previousStart=rows.querySelector('[aria-current]')?.dataset.start;
  rows.dataset.plan=key;
  rows.replaceChildren();
  const note=$('plan-note');
  if(!periods.length){
    note.textContent=busy?'Checking your usual usage…':'Budget unavailable. Tap Refresh to retry.';
    return;
  }
  note.textContent=periods.some(p=>p.kwh>0)?'Keep your average power below each limit.':periods.some(p=>p.kwh===null)?'Too little history to estimate. Delay high-power tasks until the session ends.':'No import to reduce in these periods.';
  if(periods[0].kwh!==null)note.textContent=active?'':
    note.textContent+' Based on '+(periods[0].available??periods[0].samples.length)+' comparable days.';
  for(const [i,p] of periods.entries()){
    const item=document.createElement('div'),label=document.createElement('span');
    const amount=document.createElement('strong');
    label.className='period-time';
    label.textContent=time(p.start)+'–'+time(p.end);
    amount.textContent=p.kwh===null?'Unavailable':Math.ceil(p.kwh*2000-1e-9).toLocaleString('en-GB')+' W';
    if(active&&p.start<=t&&t<p.end){
      item.setAttribute('aria-current','time');
      item.dataset.start=p.start;
    }
    item.append(label,amount);
    item.setAttribute('role','group');
    item.setAttribute('aria-label',label.textContent+' estimated baseline');
    if(active){
      const status=document.createElement('small');
      const [text,tone]=statuses[i];
      status.textContent=text;
      status.className=tone;
      item.append(status);
    }
    rows.append(item);
  }
  // Follow the clock once per period without fighting manual scrolling.
  const current=rows.querySelector('[aria-current]');
  const viewport=rows.closest('.timeline-scroll');
  if(current&&current.dataset.start!==previousStart){
    const tile=current.getBoundingClientRect(),box=viewport.getBoundingClientRect();
    if(tile.left<box.left||tile.right>box.right)viewport.scrollLeft+=(tile.left+tile.right-box.left-box.right)/2;
  }else if(!current)viewport.scrollLeft=0;
}
function renderPower(watts,budget,end){
  const paired=watts!==null&&watts>=0&&budget>0;
  const budgetOnly=watts===null&&budget!==null;
  $('power-label').textContent=budgetOnly?'Power budget':'Current power';
  $('budget-pair').hidden=!paired;
  if(paired)$('watts').textContent=watts.toLocaleString('en-GB');
  else metric('watts',budgetOnly?budget:watts,'W');
  metric('budget',paired?budget:null,'W');
  $('budget-until').textContent=budget===null?'Budget unavailable':
    budget===0?'No budget left':(paired?'Budget until ':'Until ')+time(end);
}
function renderProjection(result,forecast){
  // The graph accumulates across the session. Savings reset every half-hour.
  $('projection').hidden=!forecast;
  if(!forecast)return;
  const amount=Math.abs(forecast.delta).toFixed(3);
  const title=amount==='0.000'?'Projected to finish at baseline':
    forecast.delta<0?`Projected saving ${amount} kWh`:`Projected ${amount} kWh over baseline`;
  $('projection-title').textContent=title;
  $('projection-detail').textContent=`${(result.used+forecast.extra).toFixed(3)} kWh projected this half-hour against an estimated baseline of ${result.current.kwh.toFixed(3)} kWh.`;
}
function readingStatus(t,fresh,readingFresh){
  const el=$('data-state');
  const delayed=live&&(!fresh||!readingFresh||t-live.through>=180000);
  const limited=retryAt>t;
  let label='Waiting for Home Mini';
  if(demo)label='Demo · Sample readings';
  else if(limited)label='Updates paused · Retry at '+time(retryAt);
  else if(delayed)label=live.last?'Readings delayed · Last reading '+time(Date.parse(live.last.readAt)):'No recent Home Mini reading';
  else if(live)label='Live · Updated '+time(live.fetchedAt);
  el.className='small '+(demo?'':limited||delayed?'delayed':live?'fresh':'');
  if(el.textContent!==label)el.textContent=label;
}
function render(){
  if($('dashboard').hidden)return;
  const t=now(),fresh=live&&t-live.fetchedAt<150000;
  const active=isActive(t);
  if(active)$('recap').hidden=true;
  $('current-power').hidden=$('data-state').hidden=!active;
  if(!active)live=null;
  const last=live&&live.last,readingFresh=fresh&&last&&t-Date.parse(last.readAt)<180000;
  if(active)readingStatus(t,fresh,readingFresh);
  $('breakdown').replaceChildren();
  const initial=!demo&&!sessionTime&&!sessionsFailed;
  const loadingBudget=!!selected&&!slots.length&&busy;
  setLoading(initial,loadingBudget);
  $('dashboard').classList.toggle('idle',!initial&&!selected);
  $('refresh').hidden=initial;
  $('dashboard').classList.toggle('upcoming',!!selected&&selected.start>t);
  $('idle').hidden=initial||!!selected;
  $('live-heading').hidden=$('decision').hidden=!active;
  $('live-panel').hidden=!selected||loadingBudget;
  if(initial)return;
  if(!active)$('saving-prompt').hidden=true;
  if(!selected){
    $('idle-title').textContent=sessionsFailed?'Sessions unavailable':!sessionTime?'Checking sessions…':!enrolled?'Join Saving Sessions':'No Power Down booked';
    $('idle-copy').textContent=sessionsFailed?'Refresh to try again.':!sessionTime?'':!enrolled?'Sign up with Octopus to take part.':'Join a session with Octopus. It will appear here automatically.';
    return;
  }
  const state=t<selected.start?'Upcoming':t<selected.end?'In progress':'Ended';
  $('event-state').textContent=state;$('event-time').textContent=`${date(selected.start)} · ${time(selected.start)}–${time(selected.end)}`;
  $('countdown').textContent=state==='Upcoming'?'Starts in '+durationLabel(selected.start-t):
    active?durationLabel(selected.end-t)+' left':'';
  if(loadingBudget)return;
  const through=live?.through??t;
  const result=progress(selected,slots,live?live.rows:[],t,through);
  const period=result.current;
  const canUse=period&&(t<=period.start||(fresh&&through>period.start&&t-through<180000&&result.used!==null));
  const ready=active&&canUse&&fresh&&retryAt<=t;
  const watts=readingFresh&&period&&Date.parse(last.readAt)>=period.start?num(last.demand):null;
  const forecast=ready?projectUsage(result,watts):null;
  renderProjection(result,forecast);
  metric('baseline-watts',Number.isFinite(period?.kwh)?Math.ceil(period.kwh*2000-1e-9):null,'W');
  const prompt=ready&&(!forecast||forecast.cut)?savingPrompt(result,watts):null;
  const exhausted=active&&canUse&&result.budget===0;
  renderPlan(result.periods,t,forecast,exhausted);
  const warn=!!prompt||!!exhausted;
  $('live-panel').classList.toggle('warn',warn);
  $('saving-prompt').hidden=!prompt;
  $('budget-period').textContent=period?time(period.start)+'–'+time(period.end):'';
  let headline='Waiting for readings', guidance='The target resets every half-hour.';
  if(exhausted){
    headline='No budget left this half-hour';
    guidance=period.end<selected.end?'A new target starts at '+time(period.end)+'.':'This is the last half-hour.';
  }else if(canUse&&result.budget!==null){
    headline=forecast?.cut?'Cut power by '+forecast.cut.toLocaleString('en-GB')+' W':
      forecast?'On track to save':prompt?'Above pace':'Power budget';
    guidance='Average below '+Math.ceil(result.budget).toLocaleString('en-GB')+' W until '+time(period.end)+'.';
  }else if(period&&period.kwh===null){
    headline='Target unavailable';
    guidance='Delay high-power tasks until the session ends.';
  }
  if($('comparison').textContent!==headline)$('comparison').textContent=headline;
  renderPower(watts,canUse&&result.budget!==null?Math.ceil(result.budget):null,period?.end);
  if(forecast&&!forecast.cut&&!exhausted){
    const margin=Math.ceil(result.budget)-watts;
    guidance=`You’re ${margin.toLocaleString('en-GB')} W below your remaining budget.`;
  }
  $('saving-target').textContent=guidance;
  metric('total',result.total,'kWh',3);
  for(const s of result.periods){const tr=document.createElement('tr');const used=s.used;for(const text of [`${time(s.start)}–${time(s.end)}`,s.kwh===null?'Missing':s.kwh.toFixed(3)+' kWh',s.start>=t?'—':used===null?'Missing':used.toFixed(3)+' kWh']){const td=document.createElement('td');td.textContent=text;tr.append(td);} $('breakdown').append(tr);}
  $('chart-caption').textContent=!slots.length?(busy?'Checking baseline…':'Baseline unavailable.'):
    slots.some(s=>s.kwh===null)?'Not enough comparable days for a budget.':
    slots[0].minimum===4?'Baseline uses the middle two of four non-working days.':
    `Estimated baseline · ${slots[0].available??slots[0].samples.length} comparable days${active&&!fresh?' · Usage may be stale':''}`;
  const dates=slots[0]?.days;
  $('baseline-note').textContent=dates?.length&&slots[0].kwh!==null?
    'Comparable days · '+dates.map(day=>date(Date.parse(day+'T12:00Z'))).join(', '):
    'Based on similar days in the last 60 days. Octopus confirms the result.';
  drawSession(result,forecast);
}
async function loadBaseline(c,m,e,g,force){
  const cacheKey=`${m.mpan}/${m.serial}/${e.id}`;
  if(historyCache===cacheKey&&Date.now()-baselineFetched<1800000&&!force)return;
  const data=await fetchBaseline(c,m,e,g);
  if(!data||g!==generation)return;
  const {plan,reason}=budgetPlan(e,data,matchingSummary('budget',e),participated,holidays,now());
  const notice=$('budget-change');
  notice.textContent=reason||'';
  notice.hidden=!reason;
  if(plan){
    const current={...scope(e),...plan};
    const others=(summaries.budgets||[]).filter(b=>b.end>now()-recapWindow&&
      !(sameSession(b,current)&&b.meter===current.meter));
    saveSummary('budgets',[current,...others].slice(0,12));
  }
  slots=applyBudget(data,plan);
  historyCache=cacheKey;baselineFetched=Date.now();
}
async function fetchBaseline(c,m,e,g,includeSession=false){
  if(!holidays){const data=await c.request('https://www.gov.uk/bank-holidays.json');if(g!==generation)return;const region=data[$('region').value];if(!region)throw new Error('Bank holidays unavailable. Baseline withheld.');holidays=new Set(region.events.map(e=>e.date));}
  const history=await c.history(m,e.start-61*86400000,includeSession?e.end:e.start);
  if(g!==generation)return;
  let periods=baseline(e,history,participated,holidays);
  if(includeSession){
    const prior=matchingSummary('budget',e);
    if(prior?.values){
      const {plan}=budgetPlan(e,periods,prior,participated,holidays,now());
      periods=applyBudget(periods,plan);
    }
  }
  return includeSession?{slots:periods,history:history.filter(r=>r.start>=e.start&&r.end<=e.end)}:periods;
}
async function refresh(force=false){
  if(demo){render();return;}if(!client||!meters.length||busy||document.hidden||$('dashboard').hidden)return;
  busy=true;render();$('refresh').disabled=true;$('meter').disabled=true;$('event').disabled=true;const g=generation,c=client;let errors=[];
  try{
    if(Date.now()-lastSessionCheck>=(force||sessionsFailed?60000:15*60000)){
      lastSessionCheck=Date.now();
      try{
        const full=force||!sessionTime;
        const raw=await c.sessions(full);
        if(g!==generation)return;
        const normalized=normalizeEvents(raw);
        sessionTime=Date.now();
        if(full){
          const previous=events.length?events:summaries.confirmed?[summaries.confirmed]:[];
          events=reconcileResults(previous,normalized.joined,sessionTime);
          const latest=lastCompleted(events.filter(confirmed),sessionTime);
          if(latest)saveSummary('confirmed',latest);
          clearAudit();
        }else events=updateBookings(events,normalized.joined,sessionTime);
        participated=[...normalized.participated.filter(e=>e.type!=='TURN_DOWN'),...events];
        sessionsFailed=false;
        enrolled=!!raw.account?.hasJoinedCampaign;
        populateEvents();render();
      }
      catch(e){if(g!==generation)return;sessionsFailed=true;errors.push('Events: '+e.message);}
    }
    if(document.hidden)return;
    const m=meter();
    const t=Date.now();
    if(isActive(t)&&m?.device){
      retryAt=cooldown();
      const needsStart=lastPoll<selected.start;
      if(t>=retryAt && (lastDevice!==m.device||t-lastPoll>=pollMs||needsStart)){
        lastPoll=t;lastDevice=m.device;
        try{
          const data=await c.telemetry(m,selected.start,t);
          if(g!==generation)return;
          const previous=live;
          live=data;
          if(!document.hidden)await c.fillHalfHours(m,data,t,previous);
          if(g!==generation)return;
          limitedCount=0;retryAt=0;
        }catch(e){
          if(g!==generation)return;
          if(e instanceof RateLimitError)pauseTelemetry(e);
          else errors.push('Home Mini: '+e.message);
        }
      }
    }else if(isActive(t))errors.push('No compatible smart import device found. Live tracking requires a Home Mini.');
    if(selected&&m&&!document.hidden){try{await loadBaseline(c,m,selected,g,force);}catch(e){errors.push('Baseline: '+e.message);}}
    if(g!==generation)return;
    render();
    await updateRecap(c,m,g,force);
    if(g!==generation)return;
    message(errors.join(' '));failures=errors.length?Math.min(failures+1,5):0;
  }finally{
    if(g===generation){busy=false;render();$('refresh').disabled=false;$('meter').disabled=false;$('event').disabled=false;clearTimeout(timer);
      const t=Date.now();
      const nextPoll=isActive(t)&&meter()?.device?Math.max(retryAt,lastPoll+pollMs):Infinity;
      const nextStart=selected&&selected.start>t?selected.start:Infinity;
      const nextRecap=nextRecapCheck(recentSession(),recap);
      const normalDelay=Math.min(Math.max(1000,nextPoll-t),Math.max(1000,lastSessionCheck+900000-t));
      const delay=failures&&(!live||live.fetchedAt<lastPoll)?Math.min(900000,pollMs*2**failures):normalDelay;
      if(!document.hidden)timer=setTimeout(refresh,Math.max(1000,Math.min(delay,nextStart-t,nextRecap-t)));}
  }
}
$('forget').onclick=disconnect;
$('cancel').addEventListener('click',()=>{disconnect();$('key').focus();});
$('connect').addEventListener('submit',async e=>{
  e.preventDefault();
  const button=$('connect-button'), status=$('connect-status'), picker=$('account');
  if(button.disabled)return;
  if(!client){
    const key=$('key').value.trim();
    if(!key){status.textContent='Enter your API key.';return;}
    if(!$('remember').checked&&!forget())return;
    reset();
    client=new Octopus(key);
  }
  const g=generation,c=client;
  button.disabled=true;$('key').disabled=true;
  showDashboard();
  try{
    if($('picker').hidden){
      status.textContent='Finding accounts…';
      const accounts=await c.accounts();
      if(g!==generation)return;
      if($('remember').checked){
        try{
          localStorage.setItem(storageName,JSON.stringify({key:c.key,region:$('region').value}));
          saved=true;
        }catch{
          $('storage-note').textContent='Could not save key. Keep this page open.';
        }
      }
      $('forget').hidden=true;
      if(accounts.length>1){
        option(picker,'','Choose an account');
        for(const number of accounts)option(picker,number,number);
        $('key-entry').hidden=true;$('picker').hidden=false;
        button.textContent='Continue';status.textContent='';
        $('dashboard').hidden=true;$('setup').hidden=false;setLoading(false);
        picker.disabled=false;picker.focus();return;
      }
    }else{
      c.account=picker.value;
      picker.disabled=true;
    }
    status.textContent='Finding meters…';
    const result=await c.meters();
    if(g!==generation)return;
    if(!result.length)throw new Error('No active import meter on this account.');
    summaries={account:c.account};
    if(saved)try{
      const cached=JSON.parse(sessionStorage.getItem(summaryKey));
      if(cached?.account===c.account)summaries=cached;
    }catch{}
    meters=result;
    meters.forEach((m,i)=>option($('meter'),i, m.serial+' · '+m.mpan));
    status.textContent='';showDashboard();await refresh();
  }catch(err){
    if(g!==generation)return;
    if($('picker').hidden)reset();
    else {
      $('dashboard').hidden=true;$('setup').hidden=false;setLoading(false);
      picker.disabled=false;
    }
    status.textContent=err.message;
  }finally{
    if(g===generation)button.disabled=false;
  }
});
$('disconnect').addEventListener('click',disconnect);
$('refresh').addEventListener('click',()=>{if(!busy)refresh(true);});
function changed(){$('budget-change').hidden=true;if(busy){message('Wait for the current refresh, then change selection.');return;}slots=[];live=null;historyCache=null;render();refresh();}
$('meter').addEventListener('change',()=>{clearDiagnostics();clearAudit();recap=null;drawRecap();changed()});
$('event').addEventListener('change',()=>{selected=events.find(e=>e.id===$('event').value)||null;changed();});
// Selectors are disabled while fetching to avoid mixing readings across meters/events.
setInterval(()=>{
  if($('dashboard').hidden)return;
  if(!demo)$('refresh').disabled=busy||(now()-lastSessionCheck<60000 && (!isActive(now())||now()-lastPoll<pollMs||retryAt>now()));
  if(!busy&&!document.hidden&&selected&&selected.end<=now()){
    populateEvents();refresh();
  }
  render();
},1000);
document.addEventListener('visibilitychange',()=>{
  clearTimeout(timer);
  if(document.hidden||$('dashboard').hidden)return;
  if(selected&&selected.end<=now())populateEvents();
  render();refresh();
});
window.addEventListener('pagehide',reset);
$('finish-demo').onclick=()=>{
  if(!demo)return;
  if(!selected)return showLiveDemo();
  $('finish-demo').textContent='Back to live demo';
  demoNow=selected.end+5*60000;
  sessionTime=demoNow;enrolled=true;
  const rows=[live.rows[0],{start:selected.start+HALF,kwh:.52}];
  recap={id:selected.id,estimate:estimateResult(selected,slots,{rows,through:selected.end})};
  selected.resultsStatus='CALCULATING';
  populateEvents();
  render();
};
$('demo').addEventListener('click',()=>{
  reset();
  demo=true;
  $('finish-demo').hidden=false;
  showLiveDemo();
});
function showLiveDemo(){
  recap=null;
  $('finish-demo').textContent='Preview session end';
  demoNow=Date.parse('2026-12-11T17:43:00Z');
  selected={id:'demo',start:Date.parse('2026-12-11T17:00:00Z'),end:Date.parse('2026-12-11T18:00:00Z'),type:'TURN_DOWN'};
  events=demoHistory().concat(selected);
  participated=events;meters=[{serial:'Sample meter',mpan:'Demo',device:'demo'}];
  $('meter').replaceChildren();option($('meter'),0,'Sample meter');populateEvents();
  slots=[{start:selected.start,end:selected.start+HALF,kwh:.64,samples:Array.from({length:10},()=>({kwh:.64}))},{start:selected.start+HALF,end:selected.end,kwh:.42,samples:Array.from({length:10},()=>({kwh:.42}))}];
  const readings=Array.from({length:43},(_,i)=>({
    readAt:new Date(selected.start+i*60000).toISOString(),
    consumptionDelta:i<8?6:i<17?21:i<35?8:i<40?21:36
  }));
  live={...minuteUsage(readings,selected.start,demoNow),last:{readAt:new Date(demoNow-30000).toISOString(),demand:2160},fetchedAt:demoNow};
  showDashboard();
}

function restore(){
  if(client||demo)return;
  try{
    const connection=JSON.parse(localStorage.getItem(storageName));
    if(!connection?.key||typeof connection.key!=='string')return;
    saved=true;$('forget').hidden=false;$('remember').checked=true;
    if(['scotland','england-and-wales'].includes(connection.region))$('region').value=connection.region;
    $('key').disabled=true;client=new Octopus(connection.key);
    $('connect').requestSubmit();
  }catch{ reset();$('remember').checked=false;$('connect-status').textContent='Storage unavailable. Enter your key to connect.'; }
}
window.addEventListener('pageshow',e=>{if(e.persisted)restore();});
restore();
