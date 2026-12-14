import {Octopus,RateLimitError,minuteUsage} from './api.mjs?v=14';
import {HALF,baseline,progress,cumulativeLines,projectUsage,savingPrompt,normalizeEvents,num,historyRows,sessionSummary,updateBookings,outcomeGroups} from './model.mjs?v=16';
const $=id=>document.getElementById(id);
const time=t=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit'}).format(new Date(t));
const date=t=>new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',weekday:'short',day:'numeric',month:'short'}).format(new Date(t));
let client=null,generation=0,busy=false,timer,failures=0,sessionTime=0,live=null,slots=[],events=[],allEvents=[],meters=[],selected=null,historyCache=null,holidays=null,demo=false,demoNow=0;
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
function forget(){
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
function reset(){
  $('session-details').open=false;
  byHour=false;
  sortKey='start';descending=true;lastSessionCheck=0;lastDevice=null;lastPoll=0;baselineFetched=0;
  expanded=false;sessionsFailed=false;enrolled=false;
  $('results').replaceChildren();$('past').hidden=true;$('storage-note').textContent='';
  $('forget').hidden=!saved;$('refresh').disabled=false;
  $('meter-label').hidden=$('meter-help').hidden=$('event-label').hidden=true;
  generation++;if(client)client.close();client=null;clearTimeout(timer);busy=false;failures=0;sessionTime=0;live=null;slots=[];events=[];allEvents=[];meters=[];selected=null;historyCache=null;holidays=null;demo=false;
  $('key').value='';$('account').replaceChildren();
  $('picker').hidden=true;$('account').disabled=true;$('key-entry').hidden=false;
  $('key').disabled=false;$('connect-status').textContent='';$('connect-button').textContent=connectLabel;
  closeHelp();
  $('patterns').open=false;
  $('pattern-rows').replaceChildren();
  $('pattern-total').replaceChildren();
  $('success-key').hidden=true;
  ['meter','event','breakdown','chart','session-chart','saved-total','success-title','success-bar','share-SUCCESS','share-PARTIAL_SUCCESS','share-FAIL'].forEach(id=>$(id).replaceChildren());['budget','watts','total'].forEach(id=>metric(id,null,''));['event-time','reading-time','comparison','data-state','chart-caption','countdown'].forEach(id=>$(id).textContent='');$('setup').hidden=false;$('dashboard').hidden=true;$('connect-button').disabled=false;message('');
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
function renderPatterns(){
  const past=events.filter(e=>e.end<=now());
  const groups=outcomeGroups(past,byHour);
  const overall={label:'All',...sessionSummary(past)};
  $('by-hour').setAttribute('aria-pressed',String(byHour));
  $('by-day').setAttribute('aria-pressed',String(!byHour));
  $('pattern-group').textContent=byHour?'Hour':'Day';
  $('pattern-note').textContent=byHour?'UK start time · 17:00 includes starts from 17:00 to 17:59.':'Grouped by start day in UK time.';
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
function populateEvents(){
  const old=selected?.id,t=now(),visible=events.filter(e=>e.end>t);
  $('event').replaceChildren();
  $('event-label').hidden=visible.length<=1;
  visible.forEach(e=>option($('event'),e.id,date(e.start)+' · '+time(e.start)+'–'+time(e.end)));
  selected=visible.find(e=>e.start<=t)||visible.find(e=>e.id===old)||visible[0]||null;
  if(selected)$('event').value=selected.id;
  if(selected?.id!==old){slots=[];historyCache=null;live=null;message('');}
  historyList();
}
function meter(){return meters[Number($('meter').value)];}
function drawPeriod(period,forecast){
  const svg=$('chart'),note=$('forecast-note');
  svg.replaceChildren();
  note.textContent='';
  $('period-plot').hidden=!period||period.used===null||!isActive(now());
  if($('period-plot').hidden)return;
  const width=Math.max(220,svg.clientWidth),left=6,right=width-6,bottom=184;
  svg.setAttribute('viewBox',`0 0 ${width} 214`);
  const add=svgWriter(svg);
  const projected=forecast?period.used+forecast.extra:null;
  svg.setAttribute('aria-label',[
    'Usage from '+time(period.start)+' to '+time(period.end),
    period.kwh!==null?'Estimated target '+period.kwh.toFixed(3)+' kWh':'Target unavailable',
    projected!==null?'Projected '+projected.toFixed(3)+' kWh':'Projection unavailable'
  ].join('. '));
  const scale=Math.max(.01,period.kwh??0,period.used,projected??0);
  const y=kwh=>bottom-140*kwh/scale;
  const end=left+(right-left)*(period.until-period.start)/HALF;
  const points=period.trace.map((v,i)=>`${left+(end-left)*i/(period.trace.length-1)},${y(v)}`).join(' ');
  const energy=v=>v.toFixed(3)+' kWh';
  add('line',{x1:left,x2:right,y1:bottom,y2:bottom,stroke:'#515c7c'});
  add('polygon',{points:points+` ${end},${bottom}`,fill:'#96f7d1',opacity:.08});
  if(period.kwh!==null){
    const level=y(period.kwh);
    add('line',{'data-target':'',x1:left,x2:right,y1:level,y2:level,stroke:'#c2b5ff','stroke-width':2,'stroke-dasharray':'3 4'});
    add('text',{x:left,y:level-9,class:'target label'},'Target '+energy(period.kwh));
  }
  add('polyline',{points,fill:'none',stroke:'#96f7d1','stroke-width':3,'stroke-linejoin':'round'});
  if(forecast){
    const colour=forecast.delta>=0?'#ffce7a':'#96f7d1';
    add('line',{'data-forecast':'',x1:end,x2:right,y1:y(period.used),y2:y(projected),stroke:colour,'stroke-width':3,'stroke-dasharray':'6 5'});
    add('circle',{cx:right,cy:y(projected),r:5,fill:'#1a2038',stroke:colour,'stroke-width':2.5});
    const nearTarget=Math.abs(y(period.kwh)-y(projected))<22 && width<310;
    add('text',{x:right,y:y(projected)-(nearTarget?29:10),'text-anchor':'end',class:'label projected'},'Projected '+energy(projected));
  }
  add('circle',{cx:end,cy:y(period.used),r:5,fill:'#96f7d1'});
  add('text',{x:left,y:207},time(period.start));
  add('text',{x:right,y:207,'text-anchor':'end'},time(period.end));
  if(end-left>54&&right-end>54)add('text',{x:end,y:207,'text-anchor':'middle'},time(period.until));
  note.textContent=energy(period.used)+' used by '+time(period.until)+'.';
  if(forecast)note.textContent+=' Dashed line assumes '+forecast.watts.toLocaleString('en-GB')+' W.';
}
function svgWriter(svg){
  return (name,attrs,text)=>{
    const el=document.createElementNS('http://www.w3.org/2000/svg',name);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
    if(text!==undefined)el.textContent=text;
    svg.append(el);
  };
}
$('session-details').ontoggle=()=>{if($('session-details').open)render()};
function drawSession(result){
  if(!$('session-details').open)return;
  const svg=$('session-chart'),width=Math.max(220,svg.clientWidth),right=width-12;
  svg.replaceChildren();
  svg.setAttribute('viewBox',`0 0 ${width} 260`);
  const add=svgWriter(svg);
  if(!selected||!slots.length){add('text',{x:width/2,y:130,'text-anchor':'middle'},'No event data yet');return;}
  const {periods,current}=result;
  const lines=cumulativeLines(periods);
  const last=lines.usage.at(-1);
  const max=Math.ceil(Math.max(.1,lines.baseline.at(-1).kwh,last.kwh)*1.05*25)/25;
  const left=44,step=(right-left)/periods.length,y=v=>212-v/max*185;
  const tickEvery=Math.ceil(60/step);
  for(let i=0;i<=4;i++){
    const value=max*i/4;
    add('line',{x1:left,x2:right,y1:y(value),y2:y(value),stroke:'#343d5c'});
    add('text',{x:left-8,y:y(value)+4,'text-anchor':'end'},value.toFixed(2));
  }
  periods.forEach((p,i)=>{
    const x=left+i*step;
    if(p===current)add('rect',{x,y:27,width:step,height:185,fill:'#96f7d1',opacity:.055});
    if(i)add('line',{x1:x,x2:x,y1:20,y2:219,stroke:'#8190b3','stroke-width':1.5});
    if(!i || (i%tickEvery===0 && right-x>=60)){
      add('text',{x,y:244,'text-anchor':i?'middle':'start'},time(p.start));
    }
  });
  const x=t=>left+step*(t-selected.start)/HALF;
  function plot(series,stroke,dashed=false){
    if(series.length<2)return;
    const points=series.map(p=>`${x(p.time)},${y(p.kwh)}`).join(' ');
    add('polyline',{points,fill:'none',stroke,'stroke-width':3,'stroke-linejoin':'round',
      ...(dashed?{'stroke-dasharray':'7 6'}:{})});
    const last=series.at(-1);
    if(!dashed)add('circle',{cx:x(last.time),cy:y(last.kwh),r:5,fill:stroke});
  }
  plot(lines.baseline,'#ff87b5',true);
  plot(lines.usage,'#96f7d1');
  if(periods.some(p=>p.until>p.start&&p.used===null)){
    $('chart-caption').textContent='Missing readings · Usage stops at the first gap.';
  }
  add('text',{x:right,y:244,'text-anchor':'end'},time(selected.end));
}
function metric(id,value,unit,digits=0){const el=$(id);el.replaceChildren();el.append(value===null?'—':(digits?Number(value).toFixed(digits):value.toLocaleString('en-GB'))+' ');if(value!==null){const small=document.createElement('small');small.textContent=unit;el.append(small);}}
function render(){
  if($('dashboard').hidden)return;
  const t=now(),fresh=live&&t-live.fetchedAt<150000;
  const active=isActive(t);
  $('current-power').hidden=$('data-state').hidden=!active;
  if(!active)live=null;
  const last=live&&live.last,readingFresh=fresh&&last&&t-Date.parse(last.readAt)<180000;
  metric('watts',readingFresh?num(last.demand):null,'W');
  $('reading-time').textContent=readingFresh?`Reading ${time(Date.parse(last.readAt))}`:'No recent Home Mini reading';
  $('data-state').textContent=demo?'Demo data. No Octopus connection.':live?`Fetched ${time(live.fetchedAt)} · Updates every minute${fresh?'':' · Data stale'}`:'Waiting for telemetry';
  if(!demo&&retryAt>t)$('data-state').textContent='Home Mini rate limit · Retry at '+time(retryAt)+(fresh?'':' · No fresh data');
  $('breakdown').replaceChildren();
  $('dashboard').classList.toggle('idle',!selected);
  $('dashboard').classList.toggle('upcoming',!!selected&&selected.start>t);
  $('idle').hidden=!!selected;
  if(!active)$('saving-prompt').hidden=true;
  if(!selected){
    $('idle-title').textContent=sessionsFailed?'Sessions unavailable':!sessionTime?'Checking sessions…':!enrolled?'Join Saving Sessions':'No Power Down booked';
    $('idle-copy').textContent=sessionsFailed?'Refresh to try again.':!sessionTime?'':!enrolled?'Sign up with Octopus to take part.':'Join a session with Octopus. It will appear here automatically.';
    return;
  }
  const state=t<selected.start?'Upcoming':t<selected.end?'In progress':'Ended';
  $('event-state').textContent=state;$('event-time').textContent=`${date(selected.start)} · ${time(selected.start)}–${time(selected.end)}`;
  $('countdown').textContent=state==='Ended'?'':`${Math.ceil(((state==='Upcoming'?selected.start:selected.end)-t)/60000)} min ${state==='Upcoming'?'to start':'left'}`;
  const through=live?.through??t;
  const result=progress(selected,slots,live?live.rows:[],t,through);
  const period=result.current;
  const canUse=period&&(t<=period.start||(fresh&&through>period.start&&t-through<180000&&result.used!==null));
  const ready=active&&canUse&&fresh&&retryAt<=t;
  const watts=readingFresh&&period&&Date.parse(last.readAt)>=period.start?num(last.demand):null;
  const forecast=ready?projectUsage(result,watts):null;
  const prompt=ready&&(!forecast||forecast.cut)?savingPrompt(result,watts):null;
  const exhausted=active&&canUse&&result.budget===0;
  const warn=!!prompt||!!exhausted;
  $('live-panel').classList.toggle('warn',warn);
  $('saving-prompt').hidden=!prompt;
  $('period-label').textContent=active?'THIS HALF-HOUR':'FIRST HALF-HOUR';
  $('budget-period').textContent=period?time(period.start)+'–'+time(period.end):'';
  let headline='Waiting for readings', guidance='The target resets every half-hour.';
  if(!active)headline='Before you start';
  else if(exhausted){
    headline='No budget left this half-hour';
    guidance=period.end<selected.end?'A new target starts at '+time(period.end)+'.':'This is the last half-hour.';
  }else if(canUse&&result.budget!==null){
    headline=forecast?.cut?'Cut power by '+forecast.cut.toLocaleString('en-GB')+' W':
      forecast?'On track to save':prompt?'Above pace':'Power budget';
    guidance='Average below '+Math.ceil(result.budget).toLocaleString('en-GB')+' W until '+time(period.end)+'.';
  }else if(period&&period.kwh===null){
    headline='Target unavailable';
    guidance='Not enough comparable readings for this half-hour.';
  }
  if($('comparison').textContent!==headline)$('comparison').textContent=headline;
  $('budget-until').textContent=period?'Until '+time(period.end):'Average power';
  $('saving-target').textContent=guidance;
  if(live?.through!=null&&t>selected.start&&retryAt<=t){
    $('data-state').textContent+=canUse?' · Usage to '+time(through):' · Waiting for usage';
  }
  metric('budget',canUse&&result.budget!==null?Math.ceil(result.budget):null,'W');metric('total',result.total,'kWh',3);
  for(const s of result.periods){const tr=document.createElement('tr');const used=s.used;for(const text of [`${time(s.start)}–${time(s.end)}`,s.kwh===null?'Missing':s.kwh.toFixed(3)+' kWh',s.start>=t?'—':used===null?'Missing':used.toFixed(3)+' kWh',`${s.samples.filter(x=>x.kwh!==null).length}/${s.samples.length}`]){const td=document.createElement('td');td.textContent=text;tr.append(td);} $('breakdown').append(tr);}
  $('chart-caption').textContent=!slots.length?'Waiting for baseline.':slots.some(s=>s.kwh===null)?'Baseline incomplete. Missing periods are not estimated.':`Estimated baseline · ${slots.length?slots[0].samples.length:0} comparable days${fresh?'':' · Usage may be stale'}`;
  drawPeriod(period,forecast);
  drawSession(result);
}
async function loadBaseline(c,m,e,g){
  const cacheKey=`${m.mpan}/${m.serial}/${e.id}`;
  if(historyCache===cacheKey&&Date.now()-baselineFetched<1800000)return;
  if(!holidays){const data=await c.request('https://www.gov.uk/bank-holidays.json');if(g!==generation)return;const region=data[$('region').value];if(!region)throw new Error('Bank holidays unavailable. Baseline withheld.');holidays=new Set(region.events.map(e=>e.date));}
  const history=await c.history(m,e.start-91*86400000,e.start);
  if(g!==generation)return;
  slots=baseline(e,history,allEvents,holidays);historyCache=cacheKey;baselineFetched=Date.now();
}
async function refresh(force=false){
  if(demo){render();return;}if(!client||busy||document.hidden||$('dashboard').hidden)return;
  busy=true;$('refresh').disabled=true;$('meter').disabled=true;$('event').disabled=true;const g=generation,c=client;let errors=[];
  try{
    if(Date.now()-lastSessionCheck>=(force||sessionsFailed?60000:15*60000)){
      lastSessionCheck=Date.now();
      try{
        const full=force||!sessionTime;
        const raw=await c.sessions(full);
        if(g!==generation)return;
        const normalized=normalizeEvents(raw);
        sessionTime=Date.now();
        events=full?normalized.joined:updateBookings(events,normalized.joined,sessionTime);
        allEvents=[...normalized.all,...events];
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
          live=data;limitedCount=0;retryAt=0;
        }catch(e){
          if(g!==generation)return;
          if(e instanceof RateLimitError)pauseTelemetry(e);
          else errors.push('Home Mini: '+e.message);
        }
      }
    }else if(isActive(t))errors.push('No compatible smart import device found. Live tracking requires a Home Mini.');
    if(selected&&m&&!document.hidden){try{await loadBaseline(c,m,selected,g);}catch(e){errors.push('Baseline: '+e.message);}}
    if(g!==generation)return;
    message(errors.join(' '));failures=errors.length?Math.min(failures+1,5):0;render();
  }finally{
    if(g===generation){busy=false;$('refresh').disabled=false;$('meter').disabled=false;$('event').disabled=false;clearTimeout(timer);
      const t=Date.now();
      const nextPoll=isActive(t)&&meter()?.device?Math.max(retryAt,lastPoll+pollMs):Infinity;
      const nextStart=selected&&selected.start>t?selected.start:Infinity;
      const normalDelay=Math.min(Math.max(1000,nextPoll-t),Math.max(1000,lastSessionCheck+900000-t));
      const delay=failures&&(!live||live.fetchedAt<lastPoll)?Math.min(900000,pollMs*2**failures):normalDelay;
      if(!document.hidden)timer=setTimeout(refresh,Math.max(1000,Math.min(delay,nextStart-t)));}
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
    meters=result;
    meters.forEach((m,i)=>option($('meter'),i, m.serial+' · '+m.mpan));
    status.textContent='';showDashboard();await refresh();
  }catch(err){
    if(g!==generation)return;
    if($('picker').hidden)reset();
    else picker.disabled=false;
    status.textContent=err.message;
  }finally{
    if(g===generation)button.disabled=false;
  }
});
$('disconnect').addEventListener('click',disconnect);
$('refresh').addEventListener('click',()=>{if(!busy)refresh(true);});
function changed(){if(busy){message('Wait for the current refresh, then change selection.');return;}slots=[];live=null;historyCache=null;render();refresh();}
$('meter').addEventListener('change',changed);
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
$('demo').addEventListener('click',()=>{
  reset();demo=true;demoNow=Date.parse('2026-12-11T17:43:00Z');
  selected={id:'demo',start:Date.parse('2026-12-11T17:00:00Z'),end:Date.parse('2026-12-11T18:00:00Z'),type:'TURN_DOWN'};events=['FAIL','SUCCESS','PARTIAL_SUCCESS','SUCCESS'].map((resultsStatus,i)=>({
    id:'past'+i,start:selected.start-(4-i)*86400000+i*HALF,end:selected.end-(4-i)*86400000+i*HALF,
    resultsStatus,rewarded:[0,0.173913,0.1860465,0.3888889][i],points:[0,16,24,56][i]
  })).concat(selected);allEvents=events;meters=[{serial:'Sample meter',mpan:'Demo',device:'demo'}];
  $('meter').replaceChildren();option($('meter'),0,'Sample meter');populateEvents();
  slots=[{start:selected.start,end:selected.start+HALF,kwh:.48,samples:Array.from({length:10},()=>({kwh:.48}))},{start:selected.start+HALF,end:selected.end,kwh:.42,samples:Array.from({length:10},()=>({kwh:.42}))}];
  const readings=Array.from({length:43},(_,i)=>({
    readAt:new Date(selected.start+i*60000).toISOString(),
    consumptionDelta:i<8?6:i<17?21:i<35?8:i<40?21:36
  }));
  live={...minuteUsage(readings,selected.start,demoNow),last:{readAt:new Date(demoNow-30000).toISOString(),demand:2160},fetchedAt:demoNow};showDashboard();render();
});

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
