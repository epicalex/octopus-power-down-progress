export const HALF = 1800000;
export const num = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const fmt = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function localParts(t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value]));
  return {day:`${p.year}-${p.month}-${p.day}`, time:`${p.hour}:${p.minute}`};
}
const weekend = day => [0,6].includes(new Date(day+'T12:00:00Z').getUTCDay());
export function eligibleDays(start, events, holidays) {
  const day = localParts(start).day;
  const isWeekend = weekend(day) || holidays.has(day);
  const needed = isWeekend ? 4 : 10;
  const excluded = new Set();
  for (const e of events) for(let t=e.start;t<e.end;t+=HALF) excluded.add(localParts(t).day);
  const days=[];
  for(let i=1; i<=90 && days.length<needed; i++) {
    const d=new Date(Date.parse(day+'T12:00:00Z')-i*86400000).toISOString().slice(0,10);
    if(!excluded.has(d) && (isWeekend ? weekend(d) : !weekend(d)&&!holidays.has(d))) days.push(d);
  }
  return days;
}
export function baseline(event, history, events, holidays) {
  if(event.start%HALF || event.end%HALF || event.end<=event.start) throw new Error('Unsupported event times. Half-hour boundaries required.');
  const days=eligibleDays(event.start,events,holidays), slots=[];
  for(let t=event.start;t<event.end;t+=HALF) {
    const time=localParts(t).time;
    const samples=days.map(day=>{
      const matches=history.filter(r=>localParts(r.start).day===day && localParts(r.start).time===time && r.end-r.start===HALF && num(r.kwh)!==null && r.kwh>=0);
      // Ambiguous DST slots and duplicate rows are unknown, never double-counted.
      return {day,kwh:matches.length===1?Number(matches[0].kwh):null};
    });
    const complete=samples.every(x=>x.kwh!==null);
    slots.push({start:t,end:t+HALF,samples,kwh:complete?samples.reduce((s,x)=>s+x.kwh,0)/days.length:null});
  }
  return slots;
}
// Select the period by wall clock, even if the latest reading is still in the previous one.
export function progress(event, slots, telemetry, now, through=now) {
  const total=slots.length && slots.every(x=>x.kwh!==null)?slots.reduce((s,x)=>s+x.kwh,0):null;
  const periods=slots.map(slot=>{
    const rows=telemetry.filter(x=>x.start===slot.start);
    const kwh=rows.length===1?num(rows[0].kwh):null;
    const until=Math.min(through,now,slot.end);
    const used=until>slot.start && kwh!==null && kwh>=0?kwh:null;
    return {...slot,used,trace:used===null?[]:rows[0].trace??[0,used],until};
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
  const map=e=>({id:String(e.eventId===undefined?e.id:e.eventId),start:Date.parse(e.startAt),end:Date.parse(e.endAt),type:e.eventType,resultsStatus:e.resultsStatus,rewarded:e.resultsStatus==='FAIL'?0:num(e.energyDeltaKwh),points:num(e.rewardGivenInOctoPoints),pence:num(e.rewardGivenInPence)});
  const valid=e=>Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.end>e.start;
  return {all:(data.events||[]).map(map).filter(valid),joined:((data.account||{}).joinedEvents||[]).map(map).filter(valid).filter(e=>e.type==='TURN_DOWN').sort((a,b)=>a.start-b.start)};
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
    const mini=rows.length===1&&data.through>=slot.end?num(rows[0].kwh):null;
    const valid=slot.start===event.start+i*HALF&&slot.end===slot.start+HALF;
    const used=valid?[meter,mini].find(v=>v!==null&&v>=0)??null:null;
    const samples=slot.samples??[];
    return {start:slot.start,end:slot.end,used,target:slot.kwh,
      available:samples.filter(r=>Number.isFinite(r.kwh)).length,required:samples.length,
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

// Use incomplete history only for guidance. Keep the original slots for the recap.
export function budgetSlots(slots){
  return slots.map(slot=>{
    const readings=slot.samples.filter(s=>Number.isFinite(s.kwh));
    const provisional=slot.kwh===null&&readings.length>=4;
    const kwh=provisional?readings.reduce((sum,s)=>sum+s.kwh,0)/readings.length:slot.kwh;
    return {...slot,kwh,provisional,available:readings.length};
  });
}
