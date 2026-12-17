export const HALF = 1800000;
export const num = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const fmt = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function localParts(t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value]));
  return {day:`${p.year}-${p.month}-${p.day}`, time:`${p.hour}:${p.minute}`};
}
const weekend = day => [0,6].includes(new Date(day+'T12:00:00Z').getUTCDay());
const nonWorking=(day,holidays)=>weekend(day)||holidays.has(day);
const DAY=86400000;
function clockChange(day){
  const midnight=Date.parse(day+'T00:00Z');
  return localParts(midnight).time!==localParts(midnight+DAY).time;
}

// BL01 selects days with readings, not the first ten calendar candidates.
export function eligibleDays(start,events,holidays,available=()=>true){
  const day=localParts(start).day;
  const off=nonWorking(day,holidays);
  const excluded=new Set();
  for(const e of events)for(let t=e.start;t<e.end;t+=HALF)excluded.add(localParts(t).day);
  const days=[];
  const noon=Date.parse(day+'T12:00Z');
  for(let i=1;i<=60&&days.length<(off?4:10);i++){
    const d=new Date(noon-i*DAY).toISOString().slice(0,10);
    if(nonWorking(d,holidays)===off&&!excluded.has(d)&&!clockChange(d)&&available(d))days.push(d);
  }
  return days;
}

export function baseline(event,history,events,holidays){
  if(event.start%HALF||event.end%HALF||event.end<=event.start)throw new Error('Unsupported event times. Half-hour boundaries required.');
  const off=nonWorking(localParts(event.start).day,holidays);
  const readings=new Map(),periods=[];
  for(let t=event.start;t<event.end;t+=HALF)periods.push({start:t,end:t+HALF,time:localParts(t).time});
  for(const row of history){
    if(!Number.isFinite(row.start)||row.start%HALF||row.end-row.start!==HALF)continue;
    const {day,time}=localParts(row.start);
    if(!readings.has(day))readings.set(day,new Map());
    const values=readings.get(day),value=num(row.kwh);
    // Repeated identical intervals can straddle pages. Never pick between conflicting values.
    if(values.has(time)&&values.get(time)===value)continue;
    values.set(time,values.has(time)||value<0?null:value);
  }
  const total=day=>[...readings.get(day).values()].reduce((sum,v)=>sum+v,0);
  const days=eligibleDays(event.start,events,holidays,day=>{
    const values=readings.get(day);
    if(!values)return false;
    // Non-working days are ranked by whole-day volume, not each interval.
    if(off)return values.size===48&&[...values.values()].every(Number.isFinite);
    return periods.every(p=>Number.isFinite(values.get(p.time)));
  });
  const minimum=off?4:5;
  const usable=days.length>=minimum;
  const chosen=off&&usable?[...days].sort((a,b)=>total(a)-total(b)).slice(1,3):days;
  return periods.map(({start,end,time})=>{
    const samples=chosen.map(day=>({day,kwh:readings.get(day).get(time)}));
    const kwh=usable?samples.reduce((sum,s)=>sum+s.kwh,0)/samples.length:null;
    return {start,end,samples,kwh,minimum,days,available:days.length};
  });
}
// Store aggregate kWh at full precision. For non-working days all four dates
// determine eligibility even though only the middle two contribute to the mean.
export function budgetPlan(event,periods,previous,events,holidays,now){
  const {days,minimum}=periods[0];
  const values=periods.map(p=>p.kwh);
  const candidate={days,values,minimum};
  const valid=values.every(Number.isFinite);
  const prior=previous?.values;
  const eligible=Array.isArray(prior)&&prior.length===values.length&&
    prior.every(v=>Number.isFinite(v)&&v>=0)&&previous.minimum===minimum&&
    Array.isArray(previous.days)&&previous.days.length>=minimum&&
    eligibleDays(event.start,events,holidays,d=>previous.days.includes(d)).join()===previous.days.join();
  if(!eligible)return {plan:valid?candidate:null};
  const same=prior.every((v,i)=>v===values[i])&&previous.days.join()===days.join();
  if(same)return {plan:candidate};
  const keep={days:previous.days,minimum,values:prior};
  if(now>=event.start)return {plan:keep,reason:'Session started. Keeping the original budget.'};
  if(days.length<previous.days.length)return {plan:keep,
    reason:`Keeping the ${previous.days.length}-day budget. Latest check found ${days.length} comparable days.`};
  if(days.length>previous.days.length)return {plan:candidate,
    reason:`Budget updated from ${previous.days.length} to ${days.length} comparable days.`};
  // A single different response at the same coverage may be transient.
  const signature=JSON.stringify([days,values]);
  if(previous.pending===signature)return {plan:candidate,
    reason:previous.days.join()===days.join()?'Budget updated after two matching checks.':'Comparable days changed. Budget updated after two matching checks.'};
  return {plan:{...keep,pending:signature},reason:'History changed. Keeping the previous budget until a second check agrees.'};
}

export function applyBudget(periods,plan){
  if(!plan)return periods;
  return periods.map((p,i)=>({start:p.start,end:p.end,kwh:plan.values[i],
    minimum:plan.minimum,available:plan.days.length,days:plan.days}));
}

// Select the period by wall clock, even if the latest reading is still in the previous one.
export function progress(event, slots, telemetry, now, through=now) {
  const total=slots.length && slots.every(x=>x.kwh!==null)?slots.reduce((s,x)=>s+x.kwh,0):null;
  const periods=slots.map(slot=>{
    const rows=telemetry.filter(x=>x.start===slot.start);
    const kwh=rows.length===1?num(rows[0].kwh):null;
    const halfHourly=rows.length===1&&rows[0].halfHourly===true;
    const until=Math.min(halfHourly?slot.end:through,now,slot.end);
    const used=until>slot.start && kwh!==null && kwh>=0?kwh:null;
    return {...slot,used,halfHourly,trace:used===null?[]:rows[0].trace??[0,used],until};
  });
  const at=Math.max(event.start,now);
  const current=periods.find(s=>s.start<=at && at<s.end);
  if(!current)return {periods,total,current:null,used:null,expected:null,budget:null};
  const elapsed=Math.max(0,current.until-current.start);
  const used=at===current.start?0:current.used;
  const expected=current.kwh===null?null:current.kwh*elapsed/HALF;
  const hours=(HALF-elapsed)/3600000;
  const budget=used===null||current.kwh===null?null:Math.max(0,(current.kwh-used)*1000/hours);
  return {periods,total,current,used,expected,budget};
}
// Chart totals span the session. Stop each series at its first unknown period.
export function cumulativeLines(periods){
  const baseline=[{time:periods[0].start,kwh:0}], usage=[{time:periods[0].start,kwh:0}];
  for(const p of periods){
    if(p.kwh===null)break;
    baseline.push({time:p.end,kwh:baseline.at(-1).kwh+p.kwh});
  }
  for(const p of periods){
    if(p.used===null)break;
    const offset=usage.at(-1).kwh;
    for(let i=1;i<p.trace.length;i++){
      usage.push({time:p.start+(p.until-p.start)*i/(p.trace.length-1),kwh:offset+p.trace[i]});
    }
    if(p.until<p.end)break;
  }
  return {baseline,usage};
}

// Project from the last complete energy reading, including any lag since that reading.
export function projectUsage({current,used,budget},watts){
  if(!current||current.used===null||budget===null||!Number.isFinite(watts)||watts<0)return null;
  const extra=watts*(current.end-current.until)/3600000000;
  const delta=used+extra-current.kwh;
  const cut=budget>0&&watts>=budget?Math.floor(watts-budget)+1:0;
  return {watts,extra,delta,cut};
}

// Compare energy at the last complete minute and power against the remaining budget.
export function savingPrompt({used,expected,budget},watts){
  if(used===null||expected===null||budget===null||budget<=0)return null;
  if(used-expected>1e-9)return 'Above pace this half-hour';
  if(watts!==null&&watts>=budget)return 'At risk of missing this half-hour’s target';
  return null;
}

export function normalizeEvents(data) {
  const map=e=>({id:String(e.eventId===undefined?e.id:e.eventId),start:Date.parse(e.startAt),end:Date.parse(e.endAt),type:e.eventType,resultsStatus:e.resultsStatus,reportedSaved:num(e.energyDeltaKwh),reportedBaseline:num(e.baselineConsumptionDeltaKwh),reportedUsage:num(e.consumptionDeltaKwh)??num(e.energyUsedInKwh),rewarded:e.resultsStatus==='FAIL'?0:num(e.energyDeltaKwh),points:num(e.rewardGivenInOctoPoints),pence:num(e.rewardGivenInPence)});
  const valid=e=>Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.end>e.start;
  const participated=(data.account?.joinedEvents||[]).map(map).filter(valid);
  return {participated,joined:participated.filter(e=>e.type==='TURN_DOWN').sort((a,b)=>a.start-b.start)};
}

const resultLabels={
  SUCCESS:'Full', PARTIAL_SUCCESS:'Partial', FAIL:'Unsuccessful',
  MISSING_READINGS:'Missing readings', CALCULATING:'Pending', UPCOMING:'Pending'
};
export function historyRows(events,key,descending){
  const rows=events.map(e=>{
    const waiting=['CALCULATING','UPCOMING','MISSING_READINGS'].includes(e.resultsStatus);
    return {...e, label:resultLabels[e.resultsStatus]??'Unavailable',
      rewarded:waiting?null:e.rewarded,points:waiting?null:e.points,pence:waiting?null:e.pence};
  });
  return rows.sort((a,b)=>{
    // Keep unreported values last in either direction, then use newest first for ties.
    if((a[key]==null)!==(b[key]==null))return a[key]==null?1:-1;
    return (descending?b[key]-a[key]:a[key]-b[key]) || b.start-a.start;
  });
}

export function sessionSummary(past) {
  const counts={SUCCESS:0,PARTIAL_SUCCESS:0,FAIL:0};
  let total=null, classified=0;
  for(const e of past){
    if(Object.hasOwn(counts,e.resultsStatus)){
      counts[e.resultsStatus]++;
      classified++;
    }
    if(Number.isFinite(e.rewarded) && !['CALCULATING','UPCOMING','MISSING_READINGS'].includes(e.resultsStatus)){
      total=(total??0)+e.rewarded;
    }
  }
  return {counts,classified,total};
}

export function confirmed(e){
  return ['SUCCESS','PARTIAL_SUCCESS','FAIL'].includes(e?.resultsStatus);
}

// Preserve the last confirmation through a transient pending or omitted row.
// A new confirmed result always supersedes the previous one.
export function reconcileResults(previous,incoming,now){
  const rows=new Map(incoming.map(e=>[e.id,e]));
  for(const old of previous){
    if(!confirmed(old)||old.end>now)continue;
    const next=rows.get(old.id);
    if(next&&(confirmed(next)||next.start!==old.start||next.end!==old.end))continue;
    rows.set(old.id,{...old,retained:true});
  }
  return [...rows.values()].sort((a,b)=>a.start-b.start);
}

// Keep settled rows in memory while replacing the bookable schedule, including cancellations.
export function updateBookings(previous,bookings,now){
  const past=new Map(previous.filter(e=>e.end<=now).map(e=>[e.id,e]));
  const upcoming=[];
  for(const event of bookings){
    if(event.end>now){
      past.delete(event.id);
      upcoming.push({...event,resultsStatus:'UPCOMING'});
    }else if(!past.has(event.id)){
      past.set(event.id,{...event,resultsStatus:'CALCULATING'});
    }
  }
  return [...past.values(),...upcoming].sort((a,b)=>a.start-b.start);
}

// Only session-level results are available. Group by local start, once per session.
export function outcomeGroups(events, byHour=false) {
  const groups=new Map();
  const weekdays=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  for(const e of events){
    const {day,time}=localParts(e.start);
    const key=byHour?Number(time.slice(0,2)):(new Date(day).getUTCDay()+6)%7;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(e);
  }
  return [...groups].sort(([a],[b])=>a-b).map(([key,rows])=>({
    label:byHour?String(key).padStart(2,'0')+':00':weekdays[key],
    ...sessionSummary(rows)
  })).filter(group=>group.classified);
}

// Descriptive comparisons only. Keep equal rates together and ignore sparse groups.
export function compareOutcomes(groups){
  const eligible=groups.filter(g=>g.classified>=5);
  if(eligible.length<2)return {state:'sparse'};
  const rate=g=>g.counts.SUCCESS/g.classified;
  const rates=eligible.map(rate);
  const high=Math.max(...rates),low=Math.min(...rates);
  if(high-low<.1-1e-10)return {state:'similar',low,high};
  function combine(value){
    const tied=eligible.filter(g=>rate(g)===value);
    const sum=fn=>tied.reduce((total,g)=>total+fn(g),0);
    return {
      labels:tied.map(g=>g.label),rate:value,
      total:sum(g=>g.classified),full:sum(g=>g.counts.SUCCESS),
      partial:sum(g=>g.counts.PARTIAL_SUCCESS),failed:sum(g=>g.counts.FAIL)
    };
  }
  return {state:'mixed',best:combine(high),hardest:combine(low)};
}

export function lastCompleted(events,t){
  return events.reduce((latest,e)=>e.end<=t&&(!latest||e.end>latest.end)?e:latest,null);
}

// A partial minute or an incomplete period cannot establish a finished result.
export function estimateResult(event,slots,data,history=[]){
  if(!slots.length||slots.length*HALF!==event.end-event.start)return null;
  const periods=slots.map((slot,i)=>{
    const recorded=history.filter(r=>r.start===slot.start&&r.end===slot.end);
    const meter=recorded.length===1?num(recorded[0].kwh):null;
    const rows=data.rows.filter(row=>row.start===slot.start);
    const halfHourly=rows.length===1&&rows[0].halfHourly===true;
    const mini=rows.length===1&&(halfHourly||data.through>=slot.end)?num(rows[0].kwh):null;
    const valid=slot.start===event.start+i*HALF&&slot.end===slot.start+HALF;
    const used=valid?[meter,mini].find(v=>v!==null&&v>=0)??null:null;
    const samples=slot.samples??[];
    return {start:slot.start,end:slot.end,used,halfHourly:halfHourly&&used!==null&&(meter===null||meter<0),target:slot.kwh,minuteCount:data.minuteCounts?.get(slot.start),
      available:slot.available??samples.length,required:slot.minimum??samples.length,
      hit:used!==null&&Number.isFinite(slot.kwh)?slot.kwh-used>1e-9:null};
  });
  const hits=periods.filter(p=>p.hit).length;
  const complete=periods.every(p=>p.hit!==null);
  return {periods,hits,complete,status:!complete?null:hits===periods.length?'SUCCESS':hits?'PARTIAL_SUCCESS':'FAIL'};
}

export function durationLabel(ms){
  const minutes=Math.max(0,Math.ceil(ms/60000));
  const hours=Math.floor(minutes/60),remainder=minutes%60;
  if(!hours)return minutes+' min';
  return hours+' hr'+(remainder?' '+remainder+' min':'');
}

// Octopus reports session totals. A later overrun cannot cancel earlier savings.
export function sessionTotals(estimate){
  const periods=estimate?.periods??[];
  const sum=fn=>periods.length&&periods.every(p=>Number.isFinite(fn(p)))?
    periods.reduce((total,p)=>total+fn(p),0):null;
  return {
    baseline:sum(p=>p.target),
    used:sum(p=>p.used),
    saved:estimate?.complete?sum(p=>Math.max(0,p.target-p.used)):null
  };
}
