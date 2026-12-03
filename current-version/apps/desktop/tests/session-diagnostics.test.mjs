import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SessionDiagnostics } from '../dist-electron/session-diagnostics.js';
import { buildTrace, sortedTrace, visibleTrace } from '../src/components/trace-model.ts';

const time=1_800_000_000_000;
const input=(type,at,props={})=>({conversationId:'private-session',runId:'run-a',turnId:'turn-a',messageId:'message-a',at,seq:0,type,...props});
const rows=[{ role:'user', messageId:'message-a', runId:'run-a', turnId:'turn-a', at:time-20, text:'Friendly message\npassword="do-not-expose"' },
  {role:'tool', tool:'read', toolCallId:'call-a', messageId:'message-a', turnId:'turn-a', runId:'run-a', at:time, text:'[sensitive]', detail:{args:{offset:3,path:'private-file'},ok:true,result:{text:'[sensitive]'}}}];

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'citrus-trace-'));
  const diag=new SessionDiagnostics(dir);
  t.after(()=>{diag.flush();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,diag};
}

test('persisted diagnostics preserve out-of-order observations, unknown time, and relative-only exports',t=>{
  const {dir,diag}=fixture(t);
  diag.record(input('run_start',time));
  diag.record(input('message_start',time-20,{detail:{role:'user'},text:'do-not-expose'}));
  diag.record(input('tool_start',time+40,{tool:'read',toolCallId:'call-a',detail:{path:'private-file'}}));
  diag.record(input('tool_end',time+60,{tool:'read',toolCallId:'call-a',detail:{ok:false,interrupted:true},timingUnknown:true}));
  diag.flush();
  const log=new SessionDiagnostics(dir).read('private-session',()=>rows,null,{coordinates:true});
  assert.equal(log.originMs,time);
  assert.deepEqual(log.events.map(x=>x.offsetMs),[0,-20,40,null]);
  assert.deepEqual(sortedTrace(log.events).map(x=>x.sequence),[2,1,3,4]);
  assert.equal(log.events.at(-1).status,'aborted');
  const safe=JSON.stringify(diag.read('private-session',()=>rows,null));
  for (const forbidden of ['originMs','observedAtMs','private-session','do-not-expose','private-file']) assert.ok(!safe.includes(forbidden),forbidden);
  const detail=diag.detail('private-session',()=>rows,2);
  assert.equal(detail.text,'Friendly message\npassword=[REDACTED]');
  assert.deepEqual(diag.detail('private-session',()=>rows,3),{data:{arguments:{offset:3,redacted:true}}});
  assert.equal(diag.detail('private-session',()=>rows,999),null);
});

test('legacy diagnostics load, and unmeasured history does not invent assistant or tool times',t=>{
  const {dir,diag}=fixture(t);
  diag.record(input('run_start',time));diag.flush();
  const file=path.join(dir,fs.readdirSync(dir).find(name=>name.endsWith('.json')));
  const doc=JSON.parse(fs.readFileSync(file));
  doc.version=1;
  fs.writeFileSync(file,JSON.stringify(doc));
  assert.equal(new SessionDiagnostics(dir).read('private-session',()=>[],null).events[0].timing,'legacy');
  const data=diag.read('historical',()=>[
    ...rows,{ ...rows[0],role:'assistant',contentIndex:1,text:'existing assistant text' },
    {...rows[1],detail:{diagnosticAt:time+50,diagnosticEndAt:time+100,durationMs:50,ok:true}},
  ],null,{coordinates:true});
  assert.deepEqual(data.events.map(row=>[row.type,row.offsetMs]),[['user_observed',0],['tool_observed',null],['assistant_observed',null],['tool_start',70],['tool_end',120]]);
});

test('timeline pairs actual overlaps and only uses observed duration for an inferred tool start',()=>{
  const item=(sequence,type,lane,offsetMs,props={})=>({sequence,type,lane,offsetMs,...props});
  const events=[ item(1,'thinking_start','thinking',0,{message:'m',block:0}),
    item(2,'tool_start','tool',15,{call:'a'}),item(3,'tool_start','tool',20,{call:'b'}),
    item(4,'thinking_end','thinking',25,{message:'m',block:0}),
    item(5,'tool_end','tool',40,{call:'b'}),item(6,'tool_end','tool',50,{call:'a',durationMs:35}),
    item(7,'tool_end','tool',60,{call:'c',durationMs:7}),item(8,'tool_observed','tool',null),
    item(9,'tool_start','tool',65,{call:'d',turn:'t'}),item(10,'turn_end','turn',70,{turn:'t'}),
    item(11,'text_start','assistant',80,{message:'m2',block:0}),
    item(12,'tool_start','tool',85,{call:'legacy',timing:'legacy'}),item(13,'tool_end','tool',90,{call:'legacy',timing:'legacy'}),
  ];
  const graph=buildTrace(events,100,true);
  assert.deepEqual(graph.range,{start:0,end:100});
  assert.deepEqual(graph.marks.map(x=>[x.timing,x.start,x.end]),[
    ['interval',0,25],['interval',15,50],['interval',20,40],['inferred',53,60],['incomplete',65,undefined],
    ['point',70,undefined],['open',80,100],['point',85,undefined],['point',90,undefined],
  ]);
  const tools=visibleTrace(graph.marks,graph.range,300).get('tool');
  assert.equal(tools.slots[0].row,0);
  assert.equal(tools.slots[1].row,1);
  assert.ok(!graph.marks.some(x=>x.members.includes(8)));
  assert.equal(buildTrace(events,100,false).marks.find(x=>x.event.sequence===11).end,undefined);
});

// Uses the real Pi transport, event subscription, and history projection against a deterministic local fixture.
test('native Pi emits measured, ordered reasoning, tool and text intervals', {timeout:15000}, async t=>{
  const {dir}=fixture(t);
  const savedFetch=globalThis.fetch;
  const savedData=process.env.CITRUS_DATA_DIR;
  const savedAgentDir=process.env.PI_CODING_AGENT_DIR;
  process.env.CITRUS_DATA_DIR=dir;
  const {Paths,SettingsStore}=await import('../dist-electron/config.js');
  const {PiKernel}=await import('../dist-electron/pi/kernel.js');
  const paths=new Paths();
  const settings=new SettingsStore(paths.settingsFile);
  const diag=new SessionDiagnostics(path.join(dir,'trace'));
  const received=[];
  const wait=()=>new Promise(resolve=>setTimeout(resolve,12));
  const client={base:'https://fixture.invalid',jwt:'fixture',async request(method,route){
    if(method==='GET')return {default_tier:'fixture-default',models:[{model_id:'fixture-default',context_window:8192,max_output_tokens:512,capabilities:[]}]};
    assert.equal(route,'/web/v1/browse');await wait();
    return {url:'https://example.com/',title:'Fixture',markdown:'fixture data'};
  }};
  globalThis.fetch=async(_url,init)=>{
    const {model,messages}=JSON.parse(init.body);
    const encode=new TextEncoder();
    const packet=(delta,finish_reason=null)=>({id:'fixture',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]});
    const second=messages.some(x=>x.role==='tool');
    const body=second?[packet({role:'assistant',reasoning_content:'Check fixture'}),packet({content:'Answer'}),packet({},'stop')]
      :[packet({role:'assistant',reasoning_content:'Read fixture'}),packet({tool_calls:[{index:0,id:'browse-call',type:'function',function:{name:'web_browse',arguments:JSON.stringify({url:'https://example.com/'})}}]}),packet({},'tool_calls')];
    return new Response(new ReadableStream({async start(controller){
      for(const data of body){controller.enqueue(encode.encode(`data: ${JSON.stringify(data)}\n\n`));await wait();}
      controller.enqueue(encode.encode('data: [DONE]\n\n'));controller.close();
    }}),{headers:{'Content-Type':'text/event-stream'}});
  };
  const kernel=new PiKernel(paths,settings,client,e=>{received.push(e);diag.record(e);});
  try {
    const c=await kernel.create('Native timeline fixture');
    await kernel.prompt(c.id,'使用公网网页阅读读取 https://example.com/');
    for(let i=0;i<250&&!received.some(x=>x.type==='done');i++)await wait();
    assert.ok(received.some(x=>x.type==='done'),'native session settled');
    const data=diag.read(c.id,()=>kernel.history(c.id),null,{coordinates:true});
    const spans=buildTrace(data.events,undefined,false).marks.filter(mark=>mark.timing==='interval');
    assert.deepEqual(spans.map(x=>x.lane),['thinking','tool','thinking','assistant']);
    assert.ok(spans.every(x=>x.end>=x.start));
    assert.ok(spans[0].end<=spans[1].start && spans[1].end<=spans[2].start && spans[2].start<=spans[3].start, JSON.stringify(spans.map(({lane,start,end})=>({lane,start,end}))));
    assert.equal(diag.detail(c.id,()=>kernel.history(c.id),spans[0].event.sequence),null);
    assert.equal(diag.detail(c.id,()=>kernel.history(c.id),spans[3].event.sequence)?.text,'Answer');
  } finally {
    kernel.disposeAll();diag.flush();globalThis.fetch=savedFetch;
    if(savedData===undefined)delete process.env.CITRUS_DATA_DIR;else process.env.CITRUS_DATA_DIR=savedData;
    if(savedAgentDir===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=savedAgentDir;
  }
});
