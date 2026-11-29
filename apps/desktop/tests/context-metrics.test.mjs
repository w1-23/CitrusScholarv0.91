import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextMetrics, requestSamples } from '../dist-electron/pi/context-metrics.js';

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
