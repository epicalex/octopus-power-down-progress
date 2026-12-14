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
export function progress(event, slots, telemetry, now) {
  const until=Math.max(event.start,Math.min(event.end,now));
  const total=slots.length && slots.every(x=>x.kwh!==null)?slots.reduce((s,x)=>s+x.kwh,0):null;
  let used=0, expected=0, valid=true, expectedValid=true;
  const points=[{time:event.start,used:0,baseline:0}];
  for(const slot of slots) {
    if(slot.start>=until) break;
    const rows=telemetry.filter(x=>x.start===slot.start);
    const kwh=rows.length===1?num(rows[0].kwh):null;
    if(kwh===null || kwh<0) valid=false; else used+=kwh;
    if(slot.kwh===null) expectedValid=false; else expected+=slot.kwh*(Math.min(slot.end,until)-slot.start)/HALF;
    points.push({time:Math.min(slot.end,until),used:valid?used:null,baseline:expectedValid?expected:null});
  }
  const remaining=(event.end-Math.max(now,event.start))/3600000;
  return {total,used:valid?used:null,expected:expectedValid?expected:null,points,
    budget:valid&&total!==null&&remaining>0?Math.max(0,(total-used)*1000/remaining):null};
}
export function normalizeEvents(data) {
  const map=e=>({id:String(e.eventId===undefined?e.id:e.eventId),start:Date.parse(e.startAt),end:Date.parse(e.endAt),type:e.eventType,resultsStatus:e.resultsStatus,rewarded:num(e.energyDeltaKwh),points:num(e.rewardGivenInOctoPoints),pence:num(e.rewardGivenInPence)});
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
