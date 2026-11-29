import assert from 'node:assert/strict';
import { test } from 'node:test';
import { citrusTools } from '../dist-electron/pi/tools.js';

function setup(allowed, reply) {
  const calls = [], tools = new Map();
  citrusTools({ async request(method, path, body, signal) { calls.push({method,path,body,signal}); return reply(path); } }, () => allowed)({ registerTool: tool => tools.set(tool.name,tool) });
  return { calls, tools };
}

test('public tool registration uses neutral routes and does not issue blocked requests', async () => {
  const { calls, tools } = setup(false, () => assert.fail());
  assert.ok(tools.has('web_search') && tools.has('web_browse'));
  assert.equal(tools.has('deepseek_search'),false);
  const signal = new AbortController().signal;
  await assert.rejects(tools.get('web_search').execute('one',{query:'public subject'},signal),/本轮未允许/);
  await assert.rejects(tools.get('web_browse').execute('two',{url:'https://example.com'},signal),/本轮未允许/);
  assert.equal(calls.length,0);
});

test('search and browse use the same deduplicated evidence reference and forward cancellation', async () => {
  const first = { url:'https://example.com/page#a', title:'Example' };
  const { calls, tools } = setup(true, route => route.endsWith('/search') ? { results:[first,{...first,url:'https://example.com/page#b'}], filters:{days:'unsupported'} } : { url:'https://example.com/page',title:'Example',markdown:'Excerpt',links:['https://example.com/next','https://example.com/next#section','mailto:test@example.com'],truncated:true });
  const signal = new AbortController().signal;
  const search = await tools.get('web_search').execute('one',{query:'subject',days:7},signal);
  const browse = await tools.get('web_browse').execute('two',{url:first.url},signal);
  assert.deepEqual(calls.map(c=>c.path),['/web/v1/search','/web/v1/browse']);
  assert.equal(calls[0].body.days,7);
  assert.ok(calls.every(c=>c.signal===signal));
  assert.equal(search.details.web.length,1);
  assert.equal(search.details.web[0].ref,browse.details.web[0].ref);
  assert.equal(search.details.web[0].url,'https://example.com/page');
  assert.match(search.content[0].text,/未能应用时间条件/);
  assert.match(browse.content[0].text,/正文已截断/);
  assert.equal((browse.content[0].text.match(/example.com\/next/g) ?? []).length,1);
  assert.doesNotMatch(browse.content[0].text,/mailto:/);
  assert.equal(browse.details.web.length,1);
});

test('navigation-only page cannot become source evidence', async () => {
  const { tools } = setup(true, () => ({ url:'https://example.com',title:'Shell',markdown:' ',links:['https://example.com/next'] }));
  const result = await tools.get('web_browse').execute('one',{url:'https://example.com'});
  assert.deepEqual(result.details.web,[]);
  assert.match(result.content[0].text,/尚未读取/);
});
