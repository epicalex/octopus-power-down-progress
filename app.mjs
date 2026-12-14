import {Octopus,RateLimitError} from './api.mjs?v=9';
import {HALF,baseline,progress,normalizeEvents,num,historyRows,sessionSummary,updateBookings} from './model.mjs?v=9';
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
  $('success-key').hidden=true;
  ['meter','event','breakdown','chart','saved-total','success-title','success-bar','share-SUCCESS','share-PARTIAL_SUCCESS','share-FAIL'].forEach(id=>$(id).replaceChildren());['budget','watts','used','total'].forEach(id=>metric(id,null,''));['event-time','reading-time','comparison','data-state','chart-caption','countdown'].forEach(id=>$(id).textContent='');$('setup').hidden=false;$('dashboard').hidden=true;$('connect-button').disabled=false;message('');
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
function renderSummary(past){
  const {counts,classified,total}=sessionSummary(past);
  $('saved-total').textContent=total===null?'—':total.toFixed(3)+' kWh';
  const bar=$('success-bar'),legend=$('success-key');
  bar.replaceChildren();legend.hidden=!classified;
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
function drawChart(result){
  const svg=$('chart');svg.replaceChildren();const width=Math.max(280,svg.clientWidth);svg.setAttribute('viewBox',`0 0 ${width} 260`);const right=width-12;
  const add=(name,attrs,text)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',name);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);if(text!==undefined)el.textContent=text;svg.append(el);return el;};
  if(!selected||!slots.length){add('text',{x:width/2,y:130,'text-anchor':'middle'},'No event data yet');return;}
  const future=[{time:selected.start,baseline:0}];let total=0,valid=true;
  slots.forEach(s=>{if(s.kwh===null)valid=false;else total+=s.kwh;future.push({time:s.end,baseline:valid?total:null});});
  const max=Math.max(.1,...future.map(p=>p.baseline||0),...result.points.map(p=>p.used||0))*1.15;
  const x=t=>52+((t-selected.start)/(selected.end-selected.start))*(right-52),y=v=>212-v/max*185;
  for(let i=0;i<=4;i++){const value=max*i/4;add('line',{x1:52,x2:right,y1:y(value),y2:y(value),stroke:'#343d5c'});add('text',{x:42,y:y(value)+4,'text-anchor':'end'},value.toFixed(2));}
  const line=(points,key,color,dash)=>{
    let segment=[];const flush=()=>{if(segment.length>1)add('polyline',{points:segment.join(' '),fill:'none',stroke:color,'stroke-width':3,...(dash?{'stroke-dasharray':'7 6'}:{})});segment=[];};
    for(const p of points){if(p[key]===null){flush();continue;}segment.push(`${x(p.time)},${y(p[key])}`);}flush();
  };
  line(future,'baseline','#ff87b5',true);line(result.points,'used','#96f7d1',false);
  add('text',{x:52,y:244},time(selected.start));add('text',{x:right,y:244,'text-anchor':'end'},time(selected.end));
  const last=result.points[result.points.length-1];if(last&&last.used!==null)add('circle',{cx:x(last.time),cy:y(last.used),r:5,fill:'#96f7d1'});
}
function metric(id,value,unit,digits=0){const el=$(id);el.replaceChildren();el.append(value===null?'—':Number(value).toFixed(digits)+' ');if(value!==null){const small=document.createElement('small');small.textContent=unit;el.append(small);}}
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
  if(!selected){
    $('idle-title').textContent=sessionsFailed?'Sessions unavailable':!sessionTime?'Checking sessions…':!enrolled?'Join Saving Sessions':'No Power Down booked';
    $('idle-copy').textContent=sessionsFailed?'Refresh to try again.':!sessionTime?'':!enrolled?'Sign up with Octopus to take part.':'Join a session with Octopus. It will appear here automatically.';
    return;
  }
  const state=t<selected.start?'Upcoming':t<selected.end?'In progress':'Ended';
  $('event-state').textContent=state;$('event-time').textContent=`${date(selected.start)} · ${time(selected.start)}–${time(selected.end)}`;
  $('countdown').textContent=state==='Ended'?'':`${Math.ceil(((state==='Upcoming'?selected.start:selected.end)-t)/60000)} min ${state==='Upcoming'?'to start':'left'}`;
  const through=live?.through??t;
  const result=progress(selected,slots,live?live.rows:[],through);
  const canUse=t<=selected.start||(fresh&&through>selected.start&&t-through<180000);
  if(live?.through!=null&&t>selected.start&&retryAt<=t){
    $('data-state').textContent+=canUse?' · Usage to '+time(through):' · Waiting for usage';
  }
  metric('budget',slots.length&&canUse?result.budget:null,'W');metric('used',slots.length&&canUse?result.used:null,'kWh',3);metric('total',result.total,'kWh',3);
  $('comparison').textContent=result.used!==null&&result.expected!==null&&canUse&&slots.length?`${Math.abs(result.expected-result.used).toFixed(3)} kWh ${result.used<=result.expected?'below':'above'} baseline so far`:'Incomplete data. Comparison unavailable.';
  for(const s of slots){const tr=document.createElement('tr');const rows=live?live.rows.filter(r=>r.start===s.start):[];const used=rows.length===1?rows[0].kwh:null;for(const text of [`${time(s.start)}–${time(s.end)}`,s.kwh===null?'Missing':s.kwh.toFixed(3)+' kWh',s.start>=t?'—':used===null?'Missing':used.toFixed(3)+' kWh',`${s.samples.filter(x=>x.kwh!==null).length}/${s.samples.length}`]){const td=document.createElement('td');td.textContent=text;tr.append(td);} $('breakdown').append(tr);}
  $('chart-caption').textContent=slots.some(s=>s.kwh===null)?'Baseline incomplete. Missing periods are not estimated.':`Estimated baseline · ${slots.length?slots[0].samples.length:0} comparable days${fresh?'':' · Usage may be stale'}`;
  drawChart(result);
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
  reset();demo=true;demoNow=Date.parse('2026-12-11T17:23:00Z');
  selected={id:'demo',start:Date.parse('2026-12-11T17:00:00Z'),end:Date.parse('2026-12-11T18:00:00Z'),type:'TURN_DOWN'};events=['FAIL','SUCCESS','PARTIAL_SUCCESS','SUCCESS'].map((resultsStatus,i)=>({
    id:'past'+i,start:selected.start-(4-i)*86400000,end:selected.end-(4-i)*86400000,
    resultsStatus,rewarded:[0,0.173913,0.1860465,0.3888889][i],points:[0,16,24,56][i]
  })).concat(selected);allEvents=events;meters=[{serial:'Sample meter',mpan:'Demo',device:'demo'}];
  $('meter').replaceChildren();option($('meter'),0,'Sample meter');populateEvents();
  slots=[{start:selected.start,end:selected.start+HALF,kwh:.48,samples:Array.from({length:10},()=>({kwh:.48}))},{start:selected.start+HALF,end:selected.end,kwh:.42,samples:Array.from({length:10},()=>({kwh:.42}))}];
  live={rows:[{start:selected.start,kwh:.142}],last:{readAt:new Date(demoNow-30000).toISOString(),demand:370},fetchedAt:demoNow};showDashboard();render();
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
