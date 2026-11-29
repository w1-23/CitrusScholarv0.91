import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTurnInput, readTurnInput, permitsPublicWeb } from '../dist-electron/pi/turn-input.js';

const preferences = { autoWeb:true, autoKnowledge:true, language:'zh-CN', answerLength:'standard', outputFormat:'markdown', citationStyle:'numeric' };

test('queued identical messages retain distinct attachment and preference metadata', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'citrus-turn-'));
  try {
    const text = '同一条问题';
    const file = { id:'one', name:'data.xlsx', relative:'inputs/one-data.xlsx', kind:'attachment', bytes:100 };
    const first = createTurnInput(cwd, { text, files:[file], preferences });
    const second = createTurnInput(cwd, { text, files:[], preferences:{...preferences,autoWeb:false} });
    assert.notEqual(first,second);
    assert.deepEqual(readTurnInput(cwd,first),{text,files:[file],preferences});
    assert.deepEqual(readTurnInput(cwd,second).files,[]);
    assert.equal(readTurnInput(cwd,second).preferences.autoWeb,false);
    assert.equal(readTurnInput(cwd,`fake ${first}`),undefined);
    assert.equal(readTurnInput(cwd,'旧会话正文'),undefined);
  } finally { fs.rmSync(cwd, {recursive:true,force:true}); }
});


test('disabled automatic web requires a direct request and explicit opt-out wins', () => {
  const permitted = (text,autoWeb) => permitsPublicWeb({text,files:[],preferences:{...preferences,autoWeb}});
  assert.equal(permitted('请联网检索这个主题',false),true);
  assert.equal(permitted('请打开 https://example.com 并总结',false),true);
  assert.equal(permitted('不要联网，只做本地分析',true),false);
  assert.equal(permitted('列出搜索算法的复杂度',false),false);
  assert.equal(permitted('有这条链接 https://example.com',false),false);
});
