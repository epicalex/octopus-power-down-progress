import {demoHistory} from '../demo.mjs';
import {historyRows,sessionSummary,updateBookings,outcomeGroups,compareOutcomes,lastCompleted,estimateResult,sessionTotals,durationLabel} from '../model.mjs';
import assert from 'assert';
import {HALF,baseline,budgetPlan,applyBudget,eligibleDays,progress,cumulativeLines,projectUsage,savingPrompt,normalizeEvents,reconcileResults,localParts} from '../model.mjs';
import {Octopus,MAIN,BACK,RateLimitError,minuteUsage,diagnosticValue} from '../api.mjs';
let tests=0;
function test(name,fn){fn();tests++;console.log('PASS '+name);}
const start=Date.parse('2026-12-11T17:00:00Z'),event={start,end:start+2*HALF};
const days=eligibleDays(start,[],new Set());
const history=days.flatMap(day=>[0,1].map(i=>({start:Date.parse(day+'T17:00:00Z')+i*HALF,end:Date.parse(day+'T17:00:00Z')+(i+1)*HALF,kwh:i?.4:.6})));
test('weekday baseline uses ten comparable days',()=>assert.equal(days.length,10));
test('event days and bank holidays excluded',()=>{const dates=eligibleDays(start,[{start:Date.parse('2026-12-10T12:00Z'),end:Date.parse('2026-12-10T13:00Z')}],new Set(['2026-12-09']));assert(!dates.includes('2026-12-10'));assert(!dates.includes('2026-12-09'));assert.equal(dates.length,10);});
test('weekend and bank holiday events use four weekend days',()=>{assert.equal(eligibleDays(Date.parse('2026-12-12T17:00Z'),[],new Set()).length,4);const d=eligibleDays(start,[],new Set(['2026-12-11']));assert.equal(d.length,4);assert(d.every(x=>[0,6].includes(new Date(x+'T12:00Z').getUTCDay())));});
const slots=baseline(event,history,[],new Set());
const choose=(rows,old,t=start-1,joined=[])=>budgetPlan(event,baseline(event,rows,joined,new Set()),old,joined,new Set(),t).plan;
const fiveDays=history.slice(0,10).map(row=>({...row,kwh:.8}));
test('improve a five-day estimate but never replace ten eligible days with five',()=>{
  const five=choose(fiveDays);
  const ten=choose(history,five);
  assert.equal(ten.days.length,10);
  assert.deepEqual(choose(fiveDays,ten),ten);
  assert.deepEqual(choose([],ten),ten);
  assert.deepEqual(choose([...history].reverse(),ten),ten);
});
test('a new joined event invalidates a cached comparable day',()=>{
  const plan=choose(history,choose(history),start-1,[history[0]]);
  assert.equal(plan.days.length,9);
  assert(!plan.days.includes(days[0]));
});
test('live progress and recap use unrounded targets from the same plan',()=>{
  const five=choose(fiveDays);
  const plan=choose(history,five,start);
  assert.deepEqual(plan,five);
  const kept=applyBudget(slots,plan);
  assert.deepEqual(kept.map(p=>p.kwh),five.values);
  assert.equal(progress(event,kept,[],start).total,five.values[0]+five.values[1]);
  assert.equal(estimateResult(event,kept,{rows:[],through:start}).periods[0].target,five.values[0]);
});
test('a conflicting check needs a repeat, and a matching original clears the conflict',()=>{
  const old=choose(history);
  const revised=history.map(row=>({...row,kwh:.1}));
  const pending=choose(revised,old);
  assert.deepEqual(pending.values,old.values);
  assert.deepEqual(choose(history,pending),old);
  assert.deepEqual(choose(revised,pending),choose(revised));
});
test('per-slot baseline and budget',()=>{assert(Math.abs(slots[0].kwh-.6)<1e-9);const p=progress(event,slots,[{start,kwh:.1}],start+HALF/2);assert(Math.abs(p.total-1)<1e-9);assert(Math.abs(p.expected-.3)<1e-9);assert.equal(p.used,.1);assert(Math.abs(p.budget-2000)<1e-9);});
test('one incomplete date is skipped across both half-hours',()=>{
  const s=baseline(event,history.slice(1),[],new Set());
  assert.equal(s[0].samples.length,9);
  assert.deepEqual(s[0].samples.map(x=>x.day),days.slice(1));
  assert.deepEqual(s[1].samples.map(x=>x.day),days.slice(1));
  assert(Math.abs(s[0].kwh-.6)<1e-9);
});
test('zero consumption is valid',()=>{const h=history.map(r=>({...r,kwh:0}));assert.equal(baseline(event,h,[],new Set())[0].kwh,0);});
test('earlier savings, overruns and missing data never change the next budget',()=>{
  for(const first of [null,0,.9]){
    const p=progress(event,slots,[{start,kwh:first},{start:start+HALF,kwh:.1}],start+1.5*HALF);
    assert.equal(p.used,.1);
    assert(Math.abs(p.expected-.2)<1e-9);
    assert(Math.abs(p.budget-1200)<1e-9);
    assert.equal(p.periods[0].used,first);
  }
});
test('boundary resets usage and late readings cannot carry over',()=>{
  const rows=[{start,kwh:.55}], boundary=start+HALF;
  const p=progress(event,slots,rows,boundary);
  assert.equal(p.used,0);
  assert(Math.abs(p.budget-800)<1e-9);
  const late=progress(event,slots,rows,boundary+60000,boundary-60000);
  assert.equal(late.used,null);
  assert.equal(late.budget,null);
});
test('null telemetry is unknown',()=>assert.equal(progress(event,slots,[{start,kwh:null}],start+1000).used,null));
test('session lines carry forward totals across boundaries and stop at gaps',()=>{
  const rows=[{start,kwh:.2,trace:[0,.12,.2]},{start:start+HALF,kwh:.1,trace:[0,.1]}];
  const p=progress(event,slots,rows,start+1.5*HALF);
  const lines=cumulativeLines(p.periods);
  assert.deepEqual(lines.usage.map(d=>d.time),[start,start+.5*HALF,start+HALF,start+1.5*HALF]);
  assert(Math.abs(lines.usage.at(-1).kwh-.3)<1e-9);
  assert(Math.abs(lines.baseline.at(-1).kwh-1)<1e-9);
  assert.equal(p.used,.1);
  const gap=progress(event,slots,rows.slice(1),start+1.5*HALF);
  assert.equal(cumulativeLines(gap.periods).usage.length,1);
  assert.equal(gap.used,.1);
});
test('forecast projects the latest watts from the last complete minute to the slot end',()=>{
  const through=start+HALF/2;
  const result=progress(event,slots,[{start,kwh:.4}],through+45000,through);
  const over=projectUsage(result,1200);
  assert(Math.abs(over.extra-.3)<1e-9);
  assert(Math.abs(over.delta-.1)<1e-9);
  const slower=projectUsage(result,300);
  assert(slower.delta<0 && slower.cut===0);
  assert.equal(projectUsage(result,0).extra,0);
});
test('forecast uses only the current half-hour and hides when inputs are unavailable',()=>{
  const rows=[{start,kwh:.341},{start:start+HALF,kwh:.208}];
  const period=[slots[0],{...slots[1],kwh:.42}];
  const p=progress(event,period,rows,start+43*60000);
  const forecast=projectUsage(p,1260);
  assert.equal(forecast.cut,512);
  assert.equal(forecast.delta.toFixed(3),'0.145');
  for(const watts of [null,NaN,-1])assert.equal(projectUsage(p,watts),null);
  for(const t of [start,start+HALF,event.end])assert.equal(projectUsage(progress(event,period,rows,t),1260),null);
  assert.equal(projectUsage(progress(event,period,[],start+60000),1260),null);
});
test('prompt covers recoverable overspend and unsustainable current demand',()=>{
  const state={used:.2,expected:.15,budget:800};
  assert(savingPrompt(state,400));
  assert(savingPrompt({...state,used:.1},900));
  assert.equal(savingPrompt({...state,used:.1},799),null);
  assert.equal(savingPrompt({...state,used:.1},null),null);
});
test('no saving prompt for exhausted or unknown budgets',()=>{
  const state={used:.2,expected:.15,budget:800};
  for(const missing of [{budget:0},{budget:null},{expected:null},{used:null}]){
    assert.equal(savingPrompt({...state,...missing},1200),null);
  }
});
test('ended event has no remaining power budget',()=>assert.equal(progress(event,slots,[{start,kwh:.1},{start:start+HALF,kwh:.2}],event.end).budget,null));
test('over budget clamps remaining watts at zero',()=>assert.equal(progress(event,slots,[{start,kwh:2}],start+1000).budget,0));
test('summer slots match UK local time across DST',()=>{assert.equal(localParts(Date.parse('2026-07-01T16:00Z')).time,'17:00');assert.equal(localParts(start).time,'17:00');});
test('identical repeats keep the budget stable regardless of order',()=>{
  assert.deepEqual(baseline(event,[...history,history[0]].reverse(),[],new Set()),baseline(event,history,[],new Set()));
});
test('conflicting repeats exclude the day',()=>assert.equal(baseline(event,[...history,{...history[0],kwh:1}],[],new Set())[0].available,9));
test('settlement survives a pending or omitted row and accepts a correction',()=>{
  const old={...event,id:'1',resultsStatus:'SUCCESS',points:56};
  for(const rows of [[],[{...old,resultsStatus:'CALCULATING',points:null}]]){
    const retained=reconcileResults([old],rows,event.end);
    assert.deepEqual(retained,[{...old,retained:true}]);
    const correction={...old,resultsStatus:'PARTIAL_SUCCESS',points:24};
    assert.deepEqual(reconcileResults(retained,[correction],event.end),[correction]);
  }
});
const incomplete=new Octopus('sample','sample',async()=>({ok:true,json:async()=>({count:2,results:[],next:null})}));
await assert.rejects(incomplete.history({mpan:'1',serial:'a'},start,event.end),/Incomplete meter history/);
test('non-half-hour event fails explicitly',()=>assert.throws(()=>baseline({...event,start:start+1000},history,[],new Set())));
test('only joined TURN_DOWN events are tracked',()=>{const result=normalizeEvents({events:[],account:{joinedEvents:[{eventId:1,startAt:new Date(start).toISOString(),endAt:new Date(event.end).toISOString(),eventType:'TURN_UP'},{eventId:2,startAt:new Date(start).toISOString(),endAt:new Date(event.end).toISOString(),eventType:'TURN_DOWN'}]}});assert.equal(result.joined.length,1);assert.equal(result.joined[0].id,'2');});
// API tests use injected transport; no customer credentials or network calls.
const calls=[];const replies=[{data:{obtainKrakenToken:{token:'test-token'}}},{data:{account:{electricityAgreements:[{meterPoint:{mpan:'123',direction:'IMPORT',meters:[{serialNumber:'abc',smartImportElectricityMeter:{deviceId:'dev'}}]}}]}}},{data:{savingSessions:{events:[],account:{joinedEvents:[]}}}},{data:{recent:[{readAt:new Date(start).toISOString(),consumptionDelta:'250',demand:'450'}]}}];
const client=new Octopus('fake-key','A-TEST',async(url,options)=>{calls.push({url,options});return{ok:true,json:async()=>replies.shift()};});
const meters=await client.meters();await client.sessions();const telemetry=await client.telemetry(meters[0],start,start+60000);
test('API exchanges key once and uses correct endpoint auth',()=>{assert.equal(calls[0].url,MAIN);assert(!calls[0].options.headers.Authorization);assert.equal(calls[1].options.headers.Authorization,'JWT test-token');assert.equal(calls[2].url,BACK);assert.equal(calls[2].options.headers.Authorization,'test-token');assert.equal(calls.length,4);});
test('telemetry Wh converts to kWh; demand stays watts',()=>{assert.equal(telemetry.rows[0].kwh,.25);assert.equal(Number(telemetry.last.demand),450);});
const queries=[];
const bookings=new Octopus('fake','A-TEST',async(url,options)=>{
  queries.push(JSON.parse(options.body).query);
  return Response.json({data:{savingSessions:{events:[]}}});
});
bookings.token='test';bookings.expires=Infinity;
await bookings.sessions(false);await bookings.sessions(true);
test('booking polls omit settlement fields and manual refresh requests them',()=>{
  assert(queries[0].includes('joinedEvents'));
  assert(!queries[0].includes('events(includeDev'));
  for(const field of ['resultsStatus','baselineConsumptionDeltaKwh','consumptionDeltaKwh','energyUsedInKwh','energyDeltaKwh','rewardGivenInOctoPoints','rewardGivenInPence']){
    assert(!queries[0].includes(field));assert(queries[1].includes(field));
  }
});
test('booking changes preserve past rewards and remove cancelled bookings',()=>{
  const settled={id:'old',start:1,end:2,points:42,resultsStatus:'SUCCESS'};
  const previous=[settled,{id:'cancelled',start:6,end:7}];
  const next=updateBookings(previous,[{id:'old',start:1,end:2,points:null},{id:'new',start:8,end:9}],5);
  assert.deepEqual(next,[settled,{id:'new',start:8,end:9,resultsStatus:'UPCOMING'}]);
  assert.equal(historyRows(next,'start',true)[0].label,'Pending');
});
const idle=new Octopus('fake','A-TEST',async()=>assert.fail('Unexpected idle request'));
const demand=await idle.telemetry(meters[0],null,start);
test('no event means no telemetry request',()=>assert.equal(demand.last,null));
test('active polling uses one field for energy and watts',()=>{
  const query=JSON.parse(calls[3].options.body).query;
  assert.equal(query.match(/smartMeterTelemetry/g).length,1);
  assert(query.includes('ONE_MINUTE')&&query.includes('consumptionDelta')&&query.includes('demand'));
});
test('recap counts valid unique minutes beyond a gap without scoring a partial total',()=>{
  const reads=Array.from({length:60},(_,i)=>({readAt:new Date(start+i*60000).toISOString(),consumptionDelta:0}));
  reads[32].consumptionDelta=null;
  reads[33].consumptionDelta=-1;
  const data=minuteUsage([...reads,reads[35]],start,event.end);
  const result=estimateResult(event,slots,data);
  assert.deepEqual(result.periods.map(p=>p.minuteCount),[30,27]);
  assert.deepEqual(result.periods.map(p=>p.used),[0,null]);
  assert.equal(result.complete,false);
});
test('a fully missing half-hour counts zero only when the Mini responded',()=>{
  const data=minuteUsage([],start,event.end);
  assert.deepEqual(estimateResult(event,slots,data).periods.map(p=>p.minuteCount),[0,0]);
  assert.equal(estimateResult(event,slots,{rows:[],through:start}).periods[1].minuteCount,undefined);
});
test('minute usage handles slot boundaries, partial minutes, late data and gaps',()=>{
  const reads=Array.from({length:34},(_,i)=>({readAt:new Date(start+(i-1)*60000).toISOString(),consumptionDelta:5}));
  const end=start+31.5*60000;
  const usage=minuteUsage(reads,start,end);
  assert.deepEqual(usage.rows.map(r=>r.kwh),[.15,.005]);
  assert.equal(usage.rows[0].trace.length,31);
  assert.deepEqual(usage.rows[1].trace,[0,.005]);
  assert.equal(usage.through,start+31*60000);
  assert.equal(minuteUsage(reads.slice(0,31),start,end).through,start+HALF);
  assert.equal(minuteUsage([...reads,reads[3]],start,end).rows[0].kwh,null);
  reads.splice(3,1);
  assert.equal(minuteUsage(reads,start,end).rows[0].kwh,null);
});
const limited=new Octopus('fake','A-TEST',async()=>Response.json({errors:[{extensions:{errorCode:'KT-CT-1199'}}]}));
await assert.rejects(limited.auth(),RateLimitError);
const blocked=new Octopus('fake','A-TEST',async()=>new Response(null,{status:429,headers:{'Retry-After':'600'}}));
await assert.rejects(blocked.auth(),e=>e instanceof RateLimitError&&e.delay===600000);
test('rate limits recognise retry dates and missing headers',()=>{
  assert(new RateLimitError(new Date(Date.now()+60000).toUTCString()).delay>58000);
  assert.equal(new RateLimitError(null).delay,0);
});
const bad=new Octopus('secret','A-TEST',async()=>({ok:true,json:async()=>({errors:[{message:'secret echoed'}]})}));
try{await bad.auth();assert.fail('should reject');}catch(e){test('GraphQL errors do not leak server-echoed credentials',()=>assert(!e.message.includes('secret')));}
const pagination=new Octopus('secret','A-TEST',async()=>({ok:true,json:async()=>({results:[],next:'https://evil.test/steal'})}));
try{await pagination.history({mpan:'123',serial:'abc'},start,event.end);assert.fail('should reject');}catch(e){test('pagination cannot exfiltrate API keys',()=>assert.equal(e.message,'Unexpected history pagination URL.'));}
client.close();test('disconnect clears credentials and aborts requests',()=>{assert.equal(client.key,'');assert.equal(client.token,null);assert(client.controller.signal.aborted);});
// Browser fetch requires its global receiver. Injecting an arrow function hid this bug.
const nativeFetch=globalThis.fetch;
try {
  let viewerAccounts=[];
  globalThis.fetch=async function(url,options){
    assert.strictEqual(this,globalThis);
    const {query}=JSON.parse(options.body);
    if(query.includes('obtainKrakenToken'))return Response.json({data:{obtainKrakenToken:{token:'test'}}});
    assert.equal(query,'{viewer{accounts{number}}}');
    return Response.json({data:{viewer:{accounts:viewerAccounts}}});
  };
  const auto=new Octopus('fixture');
  await assert.rejects(auto.accounts(),/No Octopus accounts/);
  viewerAccounts=[{number:'A-ONE'},{number:'A-ONE'},null];
  assert.deepEqual(await auto.accounts(),['A-ONE']);
  test('default browser transport and single account selection',()=>assert.equal(auto.account,'A-ONE'));
  viewerAccounts.push({number:'A-TWO'});
  assert.deepEqual(await auto.accounts(),['A-ONE','A-TWO']);
  await assert.rejects(auto.meters(),/Choose an Octopus account/);
  test('multiple accounts require explicit selection before loading meters',()=>assert.strictEqual(auto.account,null));
  auto.close();
} finally {globalThis.fetch=nativeFetch;}
test('joined outcomes preserve zero, pending and unavailable rewards',()=>{
  const joinedEvents=['SUCCESS','CALCULATING','FAIL','MISSING_READINGS',null].map((resultsStatus,i)=>({
    eventId:i,eventType:'TURN_DOWN',startAt:new Date(start).toISOString(),endAt:new Date(event.end).toISOString(),
    resultsStatus,rewardGivenInOctoPoints:[42,0,0,null,null][i],energyDeltaKwh:i===0?0.25:null
  }));
  const rows=historyRows(normalizeEvents({account:{joinedEvents}}).joined,'start',true);
  assert.deepEqual(rows.map(e=>e.rewarded),[.25,null,0,null,null]);
  assert.deepEqual(historyRows(rows,'rewarded',false).map(e=>e.rewarded),[0,.25,null,null,null]);
  assert.equal(sessionSummary([rows[2]]).total,0);
  assert.deepEqual(rows.map(e=>[e.label,e.points]),[['Full',42],['Pending',null],['Unsuccessful',0],['Missing readings',null],['Unavailable',null]]);
});
test('sorts the complete history numerically with missing results last in either direction',()=>{
  const events=[{start:1,points:100,rewarded:0.9},{start:3,points:9,rewarded:10},{start:2,points:0,rewarded:0},{start:4,resultsStatus:'CALCULATING',points:0,rewarded:0}];
  const order=(key,desc)=>historyRows(events,key,desc).map(e=>e.start);
  assert.deepEqual(order('start',true),[4,3,2,1]);
  assert.deepEqual(order('start',false),[1,2,3,4]);
  assert.deepEqual(order('points',true),[1,3,2,4]);
  assert.deepEqual(order('points',false),[2,3,1,4]);
  assert.deepEqual(order('rewarded',true),[3,1,2,4]);
  assert.deepEqual(order('rewarded',false),[2,1,3,4]);
});
test('summary uses unrounded energy and excludes pending and missing results from success rates',()=>{
  const past=['SUCCESS','PARTIAL_SUCCESS','SUCCESS','FAIL','CALCULATING','MISSING_READINGS',null].map((resultsStatus,i)=>({
    resultsStatus,rewarded:[0.3888888888888889,0.18604651162790697,0.3888888888888889,0,1,1,null][i]
  }));
  const summary=sessionSummary(past);
  assert.deepEqual(summary.counts,{SUCCESS:2,PARTIAL_SUCCESS:1,FAIL:1});
  assert.equal(summary.classified,4);
  assert.equal(summary.total.toFixed(3),'0.964');
  assert.equal(sessionSummary(past.slice(4)).total,null);
  assert.equal(sessionSummary([past[3]]).total,0);
  assert.equal(sessionSummary([{resultsStatus:'SUCCESS',rewarded:.0004},{resultsStatus:'SUCCESS',rewarded:.0004}]).total.toFixed(3),'0.001');
});
test('UK start day and hour count settled sessions once across BST and GMT',()=>{
  const past=[
    {start:Date.parse('2026-07-05T23:30Z'),resultsStatus:'SUCCESS'},
    {start:Date.parse('2026-12-07T00:00Z'),resultsStatus:'PARTIAL_SUCCESS'},
    {start:Date.parse('2026-12-06T18:00Z'),resultsStatus:'FAIL'},
    {start:Date.parse('2026-12-08T17:30Z'),resultsStatus:'CALCULATING'},
    {start:Date.parse('2026-12-07T00:30Z'),resultsStatus:'MISSING_READINGS'}
  ];
  assert.deepEqual(outcomeGroups(past).map(g=>[g.label,g.classified]),[['Mon',2],['Sun',1]]);
  const hours=outcomeGroups(past,true);
  assert.deepEqual(hours.map(g=>g.label),['00:00','18:00']);
  assert.deepEqual(hours[0].counts,{SUCCESS:1,PARTIAL_SUCCESS:1,FAIL:0});
});
test('demo covers a year with mixed outcomes for every day and start hour',()=>{
  const past=demoHistory();
  assert.equal(past.length,59);
  assert.equal(sessionSummary(past).classified,58);
  assert(past.at(-1).start-past[0].start>340*86400000);
  for(const byHour of [false,true]){
    const groups=outcomeGroups(past,byHour);
    assert.equal(groups.length,byHour?4:7);
    for(const g of groups)assert(Object.values(g.counts).every(n=>n>0));
  }
});
const group=(label,full,partial,failed)=>({label,classified:full+partial+failed,
  counts:{SUCCESS:full,PARTIAL_SUCCESS:partial,FAIL:failed}});
test('insights rank rates, keep partial results separate and ignore sparse groups',()=>{
  const groups=outcomeGroups(demoHistory(),true);
  const insight=compareOutcomes([...groups,group('07:00',4,0,0),group('08:00',0,0,4)]);
  assert.deepEqual(insight.best.labels,['19:00']);
  assert.deepEqual(insight.hardest.labels,['16:00']);
  assert.equal(insight.best.full,insight.hardest.full);
  assert.equal(insight.hardest.partial,3);
  assert.equal(insight.hardest.failed,7);
});
test('insights handle sparse history, close rates and exact ties',()=>{
  const a=group('Mon',4,0,1), b=group('Tue',8,2,0);
  assert.equal(compareOutcomes([a,group('Wed',0,0,4)]).state,'sparse');
  assert.equal(compareOutcomes([a,b]).state,'similar');
  assert.equal(compareOutcomes([a,group('Sun',15,4,1)]).state,'similar');
  const tied=compareOutcomes([a,b,group('Sat',7,1,2)]);
  assert.deepEqual(tied.best.labels,['Mon','Tue']);
  assert.equal(tied.best.total,15);
  assert.equal(tied.best.full,12);
});
test('recap selects the most recent finished session at the boundary and on return',()=>{
  const earlier={start:start-HALF,end:start},next={start:event.end,end:event.end+HALF};
  assert.equal(lastCompleted([event],event.end-1),null);
  assert.equal(lastCompleted([event,earlier,next],event.end),event);
  assert.equal(lastCompleted([next,event,earlier],event.end+300000),event);
});
test('recap scores each complete half-hour independently',()=>{
  const recap=(a,b,through=event.end)=>estimateResult(event,slots,{through,rows:[{start,kwh:a},{start:start+HALF,kwh:b}]});
  assert.equal(recap(.1,.2).status,'SUCCESS');
  assert.equal(recap(.1,.5).status,'PARTIAL_SUCCESS');
  assert.equal(recap(.6,.4).status,'FAIL');
  const late=recap(.1,.2,event.end-60000);
  assert.equal(late.status,null);
  assert.equal(late.periods[0].hit,true);
  assert.equal(late.periods[1].hit,null);
  assert.equal(recap(.1,null).status,null);
  assert.equal(estimateResult(event,[],{rows:[],through:event.end}),null);
});
test('a missing comparison day keeps the measured usage and sample count',()=>{
  const incomplete=baseline(event,history.slice(12),[],new Set());
  const result=estimateResult(event,incomplete,{through:event.end,rows:[{start,kwh:.253}]});
  assert.equal(result.periods[0].used,.253);
  assert.equal(result.periods[0].target,null);
  assert.equal(result.periods[0].available,4);
  assert.equal(result.periods[0].required,5);
  assert.equal(result.periods[0].hit,null);
  assert.equal(result.status,null);
});
test('published half-hours fill missing minutes but duplicates and wrong lengths do not',()=>{
  const partial={through:event.end-60000,rows:[{start,kwh:.1},{start:start+HALF,kwh:.2}]};
  const last={start:start+HALF,end:event.end,kwh:0};
  assert.equal(estimateResult(event,slots,partial,[last]).status,'SUCCESS');
  assert.equal(estimateResult(event,slots,partial,[last,last]).status,null);
  assert.equal(estimateResult(event,slots,partial,[{...last,end:event.end-60000}]).status,null);
});
test('countdown shows hours and remaining minutes',()=>{
  assert.equal(durationLabel(222*60000),'3 hr 42 min');
  assert.equal(durationLabel(60*60000),'1 hr');
  assert.equal(durationLabel(59*60000),'59 min');
  assert.equal(durationLabel(1000),'1 min');
});
test('excluded events extend the date search instead of reducing the sample count',()=>{
  const excluded=days.slice(0,6).map(day=>{
    const t=Date.parse(day+'T17:00Z');
    return {start:t,end:t+HALF};
  });
  const picked=eligibleDays(start,excluded,new Set());
  assert.equal(picked.length,10);
  assert(picked.every(d=>!days.slice(0,6).includes(d)));
});
test('working days require five valid dates and never use day 61',()=>{
  // October readings at 17:00 BST are one hour earlier in UTC.
  const pair=n=>[0,1].map(i=>{
    const t=start-n*86400000+i*HALF-(n>=48?3600000:0);
    return {start:t,end:t+HALF,kwh:.1};
  });
  const boundary={start:start+3*86400000,end:event.end+3*86400000};
  const recent=[1,2,3,4].flatMap(pair);
  assert.equal(baseline(event,recent,[],new Set())[0].kwh,null);
  assert.equal(baseline(event,recent.concat(pair(60)),[],new Set())[0].available,5);
  assert.equal(baseline(boundary,recent.concat(pair(58)),[],new Set())[0].kwh,null);
});
test('older valid days replace gaps before the ten-day cap',()=>{
  const older=history.slice(0,2).map(r=>({...r,start:r.start-21*86400000,end:r.end-21*86400000,kwh:1}));
  const filled=baseline(event,history.slice(1).concat(older),[],new Set());
  assert.equal(filled[0].available,10);
  assert(Math.abs(filled[0].kwh-.64)<1e-9);
});
test('non-working days rank whole-day totals and use both middle days for every slot',()=>{
  const start=Date.parse('2026-12-12T17:00Z');
  const dates=eligibleDays(start,[],new Set());
  const rows=dates.flatMap((day,i)=>Array.from({length:48},(_,j)=>{
    const t=Date.parse(day+'T00:00Z')+j*HALF;
    return {start:t,end:t+HALF,kwh:j===34?[4,0,1,2][i]:i};
  }));
  const s=baseline({start,end:start+2*HALF},rows,[],new Set());
  assert.deepEqual(s.map(p=>p.kwh),[.5,1.5]);
  assert.equal(baseline({start,end:start+2*HALF},rows.slice(1),[],new Set())[0].kwh,null);
  assert(!eligibleDays(Date.parse('2026-10-31T17:00Z'),[],new Set()).includes('2026-10-25'));
});
test('only joined sessions exclude days, including joined Power Ups',()=>{
  const item=(i,type)=>({eventId:i,eventType:type,startAt:days[i]+'T17:00Z',endAt:days[i]+'T18:00Z'});
  const {participated}=normalizeEvents({events:[item(0,'TURN_DOWN')],account:{joinedEvents:[item(1,'TURN_UP')]}});
  const picked=eligibleDays(start,participated,new Set());
  assert(picked.includes(days[0])&&!picked.includes(days[1]));
});

test('comparison counts only positive half-hour savings and requires complete data',()=>{
  const periods=[{target:.5,used:.25},{target:.25,used:.5}];
  assert.deepEqual(sessionTotals({periods,complete:true}),{baseline:.75,used:.75,saved:.25});
  periods[1].used=null;
  assert.deepEqual(sessionTotals({periods,complete:false}),{baseline:.75,used:null,saved:null});
});
test('reported totals distinguish zero from missing data',()=>{
  const item={eventType:'TURN_DOWN',startAt:new Date(start).toISOString(),endAt:new Date(event.end).toISOString(),
    resultsStatus:'FAIL',baselineConsumptionDeltaKwh:.45,consumptionDeltaKwh:0,energyUsedInKwh:.2};
  const [a,b]=normalizeEvents({account:{joinedEvents:[item,{...item,consumptionDeltaKwh:null,energyDeltaKwh:0}]}}).joined;
  assert.deepEqual([a.reportedBaseline,a.reportedUsage,a.reportedSaved,b.reportedUsage,b.reportedSaved],[.45,0,null,.2,0]);
});
test('Diagnostics distinguish zero, duplicate and conflicting readings',()=>{
  const row={start,end:start+HALF,kwh:0};
  assert.equal(diagnosticValue('meter',[row],start),'0.000 kWh');
  assert.equal(diagnosticValue('meter',[row,row],start),'2 records · 0.000 kWh, 0.000 kWh');
  assert.equal(diagnosticValue('meter',[row,{...row,kwh:.2}],start),'2 records · 0.000 kWh, 0.200 kWh');
  assert.equal(diagnosticValue('half',[{readAt:new Date(start).toISOString(),consumptionDelta:123}],start),'0.123 kWh');
});
test('Diagnostics count usable minutes and identify gaps',()=>{
  const rows=Array.from({length:30},(_,i)=>({readAt:new Date(start+i*60000).toISOString(),consumptionDelta:5}));
  const check=r=>diagnosticValue('minutes',r,start,t=>new Date(t).toISOString().slice(11,16));
  assert.equal(check(rows),'30/30 · 0.150 kWh');
  assert.equal(check(rows.slice(0,29)),'29/30 · Missing 17:29');
  assert.equal(check([...rows,rows[14]]),'29/30 · Duplicate 17:14');
  assert.equal(check(rows.filter((_,i)=>i!==7)),'29/30 · Missing 17:07');
});
const miniRows=Array.from({length:60},(_,i)=>({readAt:new Date(start+i*60000).toISOString(),consumptionDelta:4}));
const gapped=()=>minuteUsage(miniRows.filter((_,i)=>i!==57),start,event.end);
const bucket={readAt:miniRows[30].readAt,consumptionDelta:'116'};
let bucketRequests=0;
const miniClient=new Octopus('sample','sample');
miniClient.graphql=async query=>{
  bucketRequests++;
  assert.ok(query.includes('HALF_HOURLY')&&query.includes(bucket.readAt)&&query.includes(new Date(event.end).toISOString()));
  return {buckets:[bucket]};
};
const recovered=gapped();
await miniClient.fillHalfHours(meters[0],recovered,event.end);
test('A half-hour replaces incomplete minutes without adding them or changing the count',()=>{
  const result=estimateResult(event,slots,recovered);
  assert.deepEqual(result.periods.map(p=>[p.used,p.halfHourly,p.minuteCount]),[[.12,false,30],[.116,true,29]]);
  const meter={start:start+HALF,end:event.end,kwh:.134};
  const preferred=estimateResult(event,slots,recovered,[meter]).periods[1];
  assert.equal(preferred.used,.134);
  assert.equal(preferred.halfHourly,false);
});
const cached=gapped();
await miniClient.fillHalfHours(meters[0],cached,event.end,recovered);
await miniClient.fillHalfHours(meters[0],gapped(),event.end-60000);
await miniClient.fillHalfHours(meters[0],gapped(),event.end,null,[{start:start+HALF,used:0}]);
const allMinutes=minuteUsage(miniRows,start,event.end);
await miniClient.fillHalfHours(meters[0],allMinutes,event.end,recovered);
test('No extra requests for active, published, cached or complete periods',()=>{
  assert.equal(bucketRequests,1);
  assert.equal(estimateResult(event,slots,cached).periods[1].used,.116);
  assert.equal(estimateResult(event,slots,allMinutes).periods[1].used,.12);
});
for(const [name,buckets] of [['duplicate',[bucket,bucket]],['negative',[{...bucket,consumptionDelta:-1}]],['null',[{...bucket,consumptionDelta:null}]],['wrong time',[{...bucket,readAt:miniRows[29].readAt}]]]){
  miniClient.graphql=async()=>({buckets});
  const data=gapped();
  await miniClient.fillHalfHours(meters[0],data,event.end);
  test('Reject '+name+' Mini total',()=>assert.equal(estimateResult(event,slots,data).periods[1].used,null));
}
miniClient.graphql=async()=>({buckets:[{readAt:miniRows[0].readAt,consumptionDelta:0}]});
const trailingGap=minuteUsage(miniRows.slice(0,29),start,start+HALF);
await miniClient.fillHalfHours(meters[0],trailingGap,start+HALF);
test('A zero bucket completes a live tile without inventing minute readings',()=>{
  const result=progress(event,slots,trailingGap.rows,start+HALF,trailingGap.through);
  assert.equal(result.periods[0].until,start+HALF);
  assert.equal(result.periods[0].used,0);
  assert.deepEqual(result.periods[0].trace,[0,0]);
  assert.equal(result.periods[1].used,null);
});
console.log(`${tests} checks passed`);
