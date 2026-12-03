import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Paths, SettingsStore } from '../dist-electron/config.js';
import { PiKernel } from '../dist-electron/pi/kernel.js';
import { createTurnInput } from '../dist-electron/pi/turn-input.js';

const until = async predicate => {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for agent event');
};

function stream(model, includeText, release, toolCall) {
  const packet = (delta, finish_reason = null) => ({ id:'fixture', object:'chat.completion.chunk', created:1, model, choices:[{index:0,delta,finish_reason}] });
  return new Response(new ReadableStream({ async start(controller) {
    if (release) await release;
    const parts = toolCall ? [packet({role:'assistant',tool_calls:[toolCall]}), packet({},'tool_calls')]
      : [packet({role:'assistant',content:includeText}), packet({},'stop')];
    parts.push({ ...packet({}), choices: [], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } });
    controller.enqueue(new TextEncoder().encode(parts.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n'));
    controller.close();
  }}), {headers:{'Content-Type':'text/event-stream'}});
}

test('native follow-up queue keeps same-text attachments separate in live events and reopened history', {timeout:15000}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'citrus-native-queue-'));
  const env = { CITRUS_DATA_DIR:process.env.CITRUS_DATA_DIR, PI_CODING_AGENT_DIR:process.env.PI_CODING_AGENT_DIR };
  process.env.CITRUS_DATA_DIR = root;
  const originalFetch = globalThis.fetch;
  let finishFirst;
  const firstGate = new Promise(resolve => { finishFirst = resolve; });
  let requestCount = 0;
  let defaultTier = 'fixture-default';
  const observedModels = [];
  const paths = new Paths();
  const settings = new SettingsStore(paths.settingsFile);
  const client = { base:'https://fixture.invalid', jwt:'fixture-not-a-secret', async request(method, route) {
    assert.equal(method,'GET'); assert.equal(route,'/model/v1/catalog');
    return { default_tier:defaultTier, models:['fixture-default','fixture-next'].map(model_id=>({model_id,display_name:'Fixture',context_window:8192,max_output_tokens:200,capabilities:[]})) };
  }};
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(url.toString()).hostname,'fixture.invalid');
    observedModels.push(JSON.parse(init.body).model);
    requestCount++;
    return stream(observedModels.at(-1),`Answer ${requestCount}`, requestCount === 1 ? firstGate : undefined);
  };
  const events = [];
  const kernel = new PiKernel(paths,settings,client,e=>events.push(e));
  let reopened;
  try {
    const conversation = await kernel.create('Queue fixture');
    const submit = id => createTurnInput(conversation.cwd,{text:'相同正文',files:[{id,name:`${id}.xlsx`,relative:`inputs/${id}.xlsx`,kind:'attachment',bytes:42}],preferences:{...settings.read(),autoWeb:false}});
    await kernel.prompt(conversation.id,submit('first'));
    await until(() => requestCount===1);
    await kernel.prompt(conversation.id,submit('second'));
    assert.equal(requestCount,1);
    assert.ok(events.some(e=>e.type==='queue' && e.detail.followUp.length===1));
    finishFirst();
    await until(() => events.some(e=>e.type==='done') && requestCount===2);
    const live = events.filter(e=>e.type==='message_start' && e.detail.role==='user');
    assert.deepEqual(live.map(e=>[e.text,e.detail.files[0].id]),[['相同正文','first'],['相同正文','second']]);
    assert.notEqual(live[0].messageId,live[1].messageId);
    assert.deepEqual(observedModels,['fixture-default','fixture-default']);
    const completed = events.filter(e=>e.type==='message_end' && e.detail.role==='assistant');
    assert.equal(completed.length,2);
    for (const [index, message] of completed.entries()) {
      const sample = events.find(e=>e.type==='usage' && e.messageId===message.messageId);
      assert.ok(sample && events.indexOf(sample)>events.indexOf(message));
      assert.equal(sample.detail.requestCount,index+1);
      assert.equal(sample.detail.requests.at(-1).total,50);
      assert.equal(sample.detail.contextWindow,8192);
    }
    kernel.disposeAll();
    reopened = new PiKernel(paths,settings,client,()=>{});
    await reopened.open(conversation.id);
    const history = reopened.history(conversation.id).filter(row=>row.role==='user');
    assert.deepEqual(history.map(row=>[row.text,row.detail.files[0].id,row.messageId]),live.map(e=>[e.text,e.detail.files[0].id,e.messageId]));
    defaultTier = 'fixture-next';
    await reopened.prompt(conversation.id,submit('third'));
    await until(() => reopened.history(conversation.id).some(row=>row.role==='assistant' && row.text==='Answer 3'));
    assert.equal(observedModels.at(-1),'fixture-next');

    const toolEvents = [];
    let resumeTool;
    const blocked = new Promise(resolve => { resumeTool = resolve; });
    client.request = async (method, route) => {
      if (method === 'GET' && route === '/model/v1/catalog') return { default_tier:defaultTier, models:[{model_id:defaultTier,context_window:8192,max_output_tokens:200,capabilities:[]}] };
      assert.equal(method,'POST'); assert.equal(route,'/web/v1/browse');
      await blocked;
      return { url:'https://example.com/',title:'Fixture article',markdown:'Read-only public excerpt' };
    };
    globalThis.fetch = async (_url, init) => {
      const { model, messages } = JSON.parse(init.body);
      if (messages.some(message=>message.role==='tool')) return stream(model,'Final answer');
      return stream(model,undefined,undefined,{index:0,id:'fixture-tool-1',type:'function',function:{name:'web_browse',arguments:JSON.stringify({url:'https://example.com/'})}});
    };
    const toolKernel = new PiKernel(paths,settings,client,e=>toolEvents.push(e));
    try {
      const task = await toolKernel.create('Tool fixture');
      await toolKernel.prompt(task.id,createTurnInput(task.cwd,{text:'打开 https://example.com/ 并总结',files:[],preferences:{...settings.read(),autoWeb:true}}));
      await until(() => toolEvents.some(e=>e.type==='tool_start' && e.tool==='web_browse'));
      const beforeToolEnd = toolEvents.filter(e=>e.type==='usage' && e.messageId);
      assert.equal(beforeToolEnd.length,1);
      assert.equal(beforeToolEnd[0].detail.requestCount,1);
      assert.ok(!toolEvents.some(e=>e.type==='tool_end' || e.type==='done'));
      resumeTool();
      await until(() => toolEvents.some(e=>e.type==='done'));
      const publications = toolEvents.filter(e=>e.type==='usage' && e.messageId);
      assert.deepEqual(publications.map(e=>e.detail.requestCount),[1,2]);
      assert.equal(toolEvents.filter(e=>e.type==='message_start' && e.detail.role==='user').length,1);
      assert.ok(toolEvents.some(e=>e.type==='tool_end' && e.detail.ok));
    } finally { resumeTool(); toolKernel.disposeAll(); }

    const stopped = [];
    let waiting = 0;
    globalThis.fetch = async (_url, init) => {
      ++waiting;
      if (waiting>1) return stream(defaultTier,'Unexpected subsequent request');
      return new Response(new ReadableStream({start(controller) {
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), {once:true});
      }}), {headers:{'Content-Type':'text/event-stream'}});
    };
    const stopKernel = new PiKernel(paths,settings,client,e=>stopped.push(e));
    try {
      const task = await stopKernel.create();
      const ids = ['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003'];
      const submit = (n) => createTurnInput(task.cwd,{text:'请整理本轮资料',displayText:'请整理本轮资料',submissionId:ids[n],files:[],preferences:settings.read()});
      await stopKernel.prompt(task.id,submit(0));
      await until(()=>waiting===1);
      await stopKernel.prompt(task.id,submit(1),'steer');
      await stopKernel.prompt(task.id,submit(2),'followUp');
      const queue=stopped.filter(e=>e.type==='queue').at(-1);
      assert.deepEqual(queue.detail,{steering:[ids[1]],followUp:[ids[2]]});
      await stopKernel.abort(task.id);
      const accepted=stopped.filter(e=>e.type==='message_start' && e.detail.role==='user');
      assert.deepEqual(accepted.map(e=>e.detail.submissionId),[ids[0]]);
      assert.equal(waiting,1);
      assert.ok(stopped.some(e=>e.type==='done' && e.detail.aborted));
      assert.equal(stopKernel.list().find(row=>row.id===task.id).title,'整理本轮资料');
      const after=stopped.filter(e=>e.type==='queue').at(-1);
      assert.deepEqual(after.detail,{steering:[ids[1]],followUp:[ids[2]]});
    } finally { stopKernel.disposeAll(); }

  } finally {
    finishFirst();
    kernel.disposeAll(); reopened?.disposeAll();
    globalThis.fetch = originalFetch;
    for (const [key,value] of Object.entries(env)) { if (value===undefined) delete process.env[key]; else process.env[key]=value; }
    fs.rmSync(root,{recursive:true,force:true});
  }
});
