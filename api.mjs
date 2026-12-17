import {num,HALF} from './model.mjs';
export const MAIN='https://api.octopus.energy/v1/graphql/';
export const BACK='https://api.backend.octopus.energy/v1/graphql/';
export const q=JSON.stringify;
export class RateLimitError extends Error {
  constructor(retryAfter){
    super('Too many requests. Please wait before retrying.');
    this.name='RateLimitError';
    const seconds=Number(retryAfter);
    const delay=Number.isFinite(seconds)?seconds*1000:Date.parse(retryAfter)-Date.now();
    this.delay=delay>0?delay:0;
  }
}

export class Octopus {
  constructor(key,account,transport=(...args)=>globalThis.fetch(...args)) { this.key=key;this.account=account;this.fetch=transport;this.token=null;this.expires=0;this.controller=new AbortController(); }
  close(){this.controller.abort();this.key='';this.token=null;this.account=null;}
  async request(url,options={}) {
    const controller=new AbortController();
    const abort=()=>controller.abort();this.controller.signal.addEventListener('abort',abort);
    if(this.controller.signal.aborted) controller.abort();
    const timer=setTimeout(abort,20000);
    try {
      const r=await this.fetch(url,{...options,signal:controller.signal,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'}).catch(error=>{
        if(error instanceof TypeError) throw new Error('Could not reach '+new URL(url).hostname+'. Check your connection or browser settings.');
        throw error;
      });
      if(r.status===429)throw new RateLimitError(r.headers?.get('Retry-After'));
      if(!r.ok) throw new Error(r.status===401||r.status===403?'Access denied. Check your API key.':`Octopus request failed (${r.status}).`);
      return await r.json();
    } catch(e) {
      if(e.name==='AbortError') throw new Error('Request stopped or timed out.');
      if(e instanceof TypeError) throw new Error('Browser request failed. Reload and retry.');
      if(e instanceof SyntaxError) throw new Error('Unexpected response from '+new URL(url).hostname+'.');
      throw e;
    } finally {clearTimeout(timer);this.controller.signal.removeEventListener('abort',abort);}
  }
  async raw(url,query,authorization) {
    const headers={'Content-Type':'application/json'};
    if(authorization) headers.Authorization=authorization;
    const result=await this.request(url,{method:'POST',headers,body:JSON.stringify({query})});
    if(result.errors && result.errors.length) {
      // Never surface server messages: they can echo credential-bearing input.
      const codes=result.errors.map(e=>e.extensions&&e.extensions.errorCode).filter(Boolean);
      if(codes.includes('KT-CT-1199')||result.errors.some(e=>/too many requests|rate.limit|throttled/i.test(e.message||''))){
        throw new RateLimitError();
      }
      if(query.includes('obtainKrakenToken')) throw new Error('Octopus rejected authentication. Check your API key.');
      const err=new Error(codes.includes('BC_DEVICE_NOT_YET_LIVE')?'Home Mini is not live yet. Check setup in the Octopus app.':'Octopus rejected the request. Check access, account details, or API availability.');
      throw err;
    }
    if(!result.data) throw new Error('Octopus returned no data.');
    return result.data;
  }
  async auth() {
    if(this.token&&Date.now()<this.expires) return;
    const d=await this.raw(MAIN,`mutation { obtainKrakenToken(input: {APIKey:${q(this.key)}}) { token } }`);
    if(!d.obtainKrakenToken?.token) throw new Error('Octopus returned no access token.');
    this.token=d.obtainKrakenToken.token;
    // Renew conservatively before the usual one-hour expiry; no token persisted.
    let expiry=Date.now()+45*60000;
    try{const p=JSON.parse(atob(this.token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));if(p.exp) expiry=Math.min(expiry,p.exp*1000-60000);}catch(_){}
    this.expires=expiry;
  }
  async graphql(query,backend=false){await this.auth();return this.raw(backend?BACK:MAIN,query,backend?this.token:`JWT ${this.token}`);}
  async accounts(){
    const {viewer}=await this.graphql('{viewer{accounts{number}}}');
    const numbers=[...new Set((viewer?.accounts || []).map(a=>a?.number?.trim()).filter(Boolean))];
    if(!numbers.length) throw new Error('No Octopus accounts found for this key.');
    this.account=numbers.length===1 ? numbers[0] : null;
    return numbers;
  }
  async meters(){
    if(!this.account) throw new Error('Choose an Octopus account.');
    const d=await this.graphql(`{account(accountNumber:${q(this.account)}){electricityAgreements(active:true){meterPoint{mpan direction meters(includeInactive:false){serialNumber smartImportElectricityMeter{deviceId}}}}}}`);
    if(!d.account) throw new Error('Octopus account unavailable.');
    const result=[];
    for(const a of d.account.electricityAgreements||[]) {
      const p=a.meterPoint;if(p.direction!=='IMPORT') continue;
      for(const m of p.meters||[]) if(!result.some(x=>x.mpan===p.mpan&&x.serial===m.serialNumber)) result.push({mpan:p.mpan,serial:m.serialNumber,device:m.smartImportElectricityMeter&&m.smartImportElectricityMeter.deviceId});
    } return result;
  }
  async sessions(includeResults=true){
    // joinedEvents has no date filter. Only request settlement data on demand.
    const results=includeResults?'resultsStatus baselineConsumptionDeltaKwh consumptionDeltaKwh energyUsedInKwh energyDeltaKwh rewardGivenInOctoPoints rewardGivenInPence':'';
    const d=await this.graphql(`{savingSessions{
      account(accountNumber:${q(this.account)}){
        hasJoinedCampaign
        joinedEvents{eventId startAt endAt eventType ${results}}
      }
    }}`,true);
    if(!d.savingSessions)throw new Error('Saving Sessions unavailable.');
    return d.savingSessions;
  }
  async telemetry(meter,start,end){
    if(start==null||start>end)return {rows:[],last:null};
    const from=Math.min(start,end-5*60000);
    const d=await this.graphql(`{recent:smartMeterTelemetry(deviceId:${q(meter.device)},grouping:ONE_MINUTE,start:${q(new Date(from).toISOString())},end:${q(new Date(end).toISOString())}){readAt demand consumptionDelta}}`);
    if(!Array.isArray(d.recent))throw new Error('Home Mini readings unavailable.');
    const recent=d.recent.filter(r=>Date.parse(r.readAt)<=end).sort((a,b)=>Date.parse(a.readAt)-Date.parse(b.readAt));
    const last=recent.filter(r=>num(r.demand)!==null).at(-1)??null;
    const usage=minuteUsage(recent,start,end);
    return {...usage,last,fetchedAt:Date.now()};
  }
  // Replace a gapped period as a whole. Never add a bucket to partial minutes.
  async fillHalfHours(meter,data,end,previous=null,published=[]){
    const missing=[];
    for(const [start,count] of data.minuteCounts){
      if(start+HALF>end||count===30||published.some(p=>p.start===start&&p.used!==null))continue;
      const cached=previous?.rows.find(r=>r.start===start&&r.halfHourly);
      if(cached)replace(cached);
      else missing.push(start);
    }
    function replace(row){
      data.rows=data.rows.filter(r=>r.start!==row.start);
      data.rows.push(row);
    }
    if(!missing.length)return;
    const from=new Date(missing[0]).toISOString(),to=new Date(missing.at(-1)+HALF).toISOString();
    const {buckets}=await this.graphql(`{buckets:smartMeterTelemetry(deviceId:${q(meter.device)},grouping:HALF_HOURLY,start:${q(from)},end:${q(to)}){readAt consumptionDelta}}`);
    if(!Array.isArray(buckets))throw new Error('Home Mini half-hours unavailable.');
    for(const start of missing){
      const matches=buckets.filter(r=>Date.parse(r?.readAt)===start);
      const wh=matches.length===1?num(matches[0].consumptionDelta):null;
      if(wh!==null&&wh>=0)replace({start,kwh:wh/1000,halfHourly:true});
    }
  }
  async diagnosticTelemetry(meter,start,end,group){
    if(!['ONE_MINUTE','HALF_HOURLY'].includes(group))throw new Error('Unknown grouping.');
    const field=until=>`smartMeterTelemetry(deviceId:${q(meter.device)},grouping:${group},start:${q(new Date(start).toISOString())},end:${q(new Date(until).toISOString())}){readAt consumptionDelta}`;
    return this.graphql(`{original:${field(end)} extended:${field(end+HALF)}}`);
  }
  async history(meter,start,end){
    const root=`https://api.octopus.energy/v1/electricity-meter-points/${encodeURIComponent(meter.mpan)}/meters/${encodeURIComponent(meter.serial)}/consumption/`;
    let url=root+'?'+new URLSearchParams({period_from:new Date(start).toISOString(),period_to:new Date(end).toISOString(),page_size:'3500',order_by:'period'}), rows=[], expected=null;
    for(let page=0;url&&page<10;page++) {
      // Do not forward the API key to untrusted pagination URLs.
      const u=new URL(url);if(u.origin!=='https://api.octopus.energy'||u.pathname!==new URL(root).pathname) throw new Error('Unexpected history pagination URL.');
      const d=await this.request(url,{headers:{Authorization:'Basic '+btoa(this.key+':')}});
      if(!Array.isArray(d.results)) throw new Error('Usage history unavailable.');
      if(Number.isInteger(d.count)){
        expected??=d.count;
        if(expected!==d.count)throw new Error('Meter history changed during loading. Refresh to retry.');
      }
      rows.push(...d.results.map(r=>({start:Date.parse(r.interval_start),end:Date.parse(r.interval_end),kwh:num(r.consumption)})));url=d.next;
    }
    if(url) throw new Error('Usage history exceeds the supported range.');
    if(expected!==null&&rows.length!==expected)throw new Error('Incomplete meter history. Refresh to retry.');
    return rows;
  }
}

// readAt marks the start of a minute. Exclude partial minutes and never
// infer zero consumption from a gap. The next poll can backfill late data.
export function minuteUsage(readings,start,end){
  const minute=60000, values=new Map(), rows=[];
  for(const r of readings){
    const t=Date.parse(r.readAt);
    if(t<start||t+minute>end||!Number.isFinite(t))continue;
    values.set(t,values.has(t)?null:num(r.consumptionDelta));
  }
  // Count every usable minute, including those after a gap and empty trailing slots.
  // Keep this separate from the continuous trace used by the live chart.
  const minuteCounts=new Map();
  for(let slot=start;slot<end;slot+=HALF){
    let count=0;
    for(let t=slot;t<Math.min(slot+HALF,end);t+=minute){
      const value=values.get(t);
      if(Number.isFinite(value)&&value>=0)count++;
    }
    minuteCounts.set(slot,count);
  }
  let through=Math.floor(end/minute)*minute;
  while(through>start&&values.get(through-minute)==null)through-=minute;
  for(let slot=start;slot<through;slot+=HALF){
    let wh=0;
    const trace=[0];
    for(let t=slot;t<Math.min(slot+HALF,through);t+=minute){
      const v=values.get(t);
      if(v==null||v<0){wh=null;break;}
      wh+=v;
      trace.push(wh/1000);
    }
    rows.push({start:slot,kwh:wh===null?null:wh/1000,trace:wh===null?[]:trace});
  }
  return {rows,through,minuteCounts};
}

// Diagnostics use the same timestamps and validity rules as minuteUsage.
// Keep duplicate and invalid records visible instead of picking a winner.
export function diagnosticValue(source,rows,start,formatTime){
  if(!Array.isArray(rows))return rows||'Unavailable';
  rows=rows.filter(Boolean);
  const end=start+HALF;
  const energy=v=>v.toFixed(3)+' kWh';
  if(source==='minutes'){
    const values=new Map();
    for(const row of rows){
      const t=Date.parse(row.readAt);
      if(t>=start&&t<end){
        if(!values.has(t))values.set(t,[]);
        values.get(t).push(num(row.consumptionDelta));
      }
    }
    const issues=[];
    const usage=minuteUsage(rows,start,end);
    const count=usage.minuteCounts.get(start);
    if(!values.size)return '0/30 · No records';
    for(let t=start;t<end;t+=60000){
      const v=values.get(t);
      if(!v)issues.push('Missing '+formatTime(t));
      else if(v.length>1)issues.push('Duplicate '+formatTime(t));
      else if(v[0]===null||v[0]<0)issues.push('Invalid '+formatTime(t));
    }
    const detail=issues.length?issues.slice(0,3).join(', ')+(issues.length>3?' …':''):energy(usage.rows[0].kwh);
    return count+'/30 · '+detail;
  }
  const rest=source==='meter';
  const matches=rows.filter(r=>(rest?r.start:Date.parse(r.readAt))===start);
  if(!matches.length)return 'No record';
  const values=matches.map(r=>{
    if(rest&&r.end!==end)return Number.isFinite(r.end)?'Ends '+formatTime(r.end):'Invalid end';
    const v=num(rest?r.kwh:r.consumptionDelta);
    return v===null||v<0?'Invalid':energy(rest?v:v/1000);
  });
  if(values.length===1)return values[0];
  return values.length+' records · '+values.join(', ');
}
