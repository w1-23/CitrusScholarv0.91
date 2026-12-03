import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextItems, contextMetrics, contextObserver, requestPage, requestSamples } from '../dist-electron/pi/context-metrics.js';

const row = (id, usage, stopReason = 'stop') => ({ type:'message', id, message:{ role:'assistant', stopReason, usage, content:[{type:'text',text:'not projected'}] } });
const token = (input, output, cacheRead=0, cacheWrite=0) => ({ input,output,cacheRead,cacheWrite,totalTokens:input+output+cacheRead+cacheWrite });

test('sample history includes only successful native responses with reported usage', () => {
  const branch = [row('a',token(10,20,80,5)),row('b',token(100,5),'toolUse'),row('c',token(99,0),'aborted'),row('d',token(0,0)),row('e',undefined),row('f',token(80,15),'error')];
  const data = requestSamples(branch);
  assert.deepEqual(data.requests,[{id:'a',number:1,input:10,output:20,cacheRead:80,cacheWrite:5,total:115},{id:'b',number:2,input:100,output:5,cacheRead:0,cacheWrite:0,total:105}]);
  assert.equal(data.requestCount,2);
  assert.doesNotMatch(JSON.stringify(data),/not projected/);
});

test('preserves Pi estimated usage independently of native request history and after compaction', () => {
  const branch = Array.from({length:80},(_,i)=>row(String(i),token(i+1,5)));
  let usage = { tokens:3118, contextWindow:1_000_000, percent:.3118 };
  const session = { getContextUsage:()=>usage, sessionManager:{getBranch:()=>branch} };
  const first = contextMetrics(session);
  assert.equal(first.tokens,3118);
  assert.equal(first.requestCount,80);
  assert.equal(first.requests.length,64);
  assert.equal(first.requests[0].number,17);
  usage = { tokens:null, contextWindow:1_000_000, percent:null };
  assert.equal(contextMetrics(session).tokens,null);
  assert.equal(contextMetrics(session).requests.at(-1).number,80);
});

test('paginates complete actual request history using exclusive ordinal cursors', () => {
  const branch = Array.from({length:145},(_,i)=>row(String(i),token(i+1,5)));
  const last = requestPage(branch), middle = requestPage(branch,last.nextBefore), first = requestPage(branch,middle.nextBefore);
  assert.deepEqual([...first.requests,...middle.requests,...last.requests].map(item=>item.number),Array.from({length:145},(_,i)=>i+1));
  assert.equal(first.nextBefore,null);
  assert.equal(middle.requestCount,145);
  assert.equal(requestPage(branch,1).requests.length,0);
});

test('projects verified input roles and round associations without copying source text', () => {
  const user = timestamp => ({role:'user',timestamp,content:[{type:'text',text:'private prompt'},{type:'image',data:'private image',mimeType:'image/png'}]});
  const tool = timestamp => ({role:'toolResult',toolName:'read',toolCallId:String(timestamp),timestamp,content:[{type:'text',text:'private tool result'}]});
  const branch = [{type:'message',message:user(1)},{type:'message',message:user(4)}];
  const messages = [{role:'system',timestamp:0,content:'private system',sections:{skills:'private skill',project_context:'private path'}},user(1),tool(2),user(4),tool(5)];
  const results = contextItems(messages,branch);
  assert.equal(results.filter(x=>x.kind==='file').length,2);
  assert.equal(results.filter(x=>x.kind==='skills').length,1);
  assert.deepEqual(results.filter(x=>x.kind==='result').map(x=>[x.tool,x.round]),[['read',1],['read',2]]);
  assert.equal(new Set(results.map(x=>x.id)).size,results.length);
  assert.doesNotMatch(JSON.stringify(results),/private/);
  assert.equal(contextItems([user(4)], [...branch, ...branch]).find(x=>x.kind==='conversation')?.round,undefined);
});

test('observe without rewriting requests and clear stale snapshots on compaction', () => {
  const handler = {};
  const manager = { getBranch: () => [] };
  const session = { getContextUsage: () => ({tokens:80,contextWindow:1000}), sessionManager:manager };
  let refreshed = 0;
  contextObserver(manager, () => refreshed++)({on:(name,fn) => { handler[name] = fn; }});
  const input = { messages:[{role:'system',timestamp:0,content:'private'}] };
  assert.equal(handler.context_with_system(input),undefined);
  const request = {payload:{messages:[],tools:[{ type:'function',function:{ name:'read',description:'private schema' } }]}};
  assert.equal(handler.before_provider_request(request,{model:{api:'openai-completions'}}),undefined);
  assert.equal(refreshed,2);
  assert.equal(contextMetrics(session).breakdown.items.find(x=>x.kind==='tool').tool,'read');
  assert.doesNotMatch(JSON.stringify(contextMetrics(session)),/private/);
  handler.session_before_compact();
  assert.equal(contextMetrics(session).breakdown,undefined);
});
