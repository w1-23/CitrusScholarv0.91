import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Paths } from '../dist-electron/config.js';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier, context, next) { return specifier==='electron' ? {url:'data:text/javascript,export const dialog={},shell={},nativeImage={}',shortCircuit:true} : next(specifier,context); }});
const { Library } = await import('../dist-electron/library.js');
import { TurnArtifacts } from '../dist-electron/turn-artifacts.js';
import { summarizeTitle } from '../dist-electron/pi/session-title.js';

test('initial title uses original task or attachment, not appended scene and paths', () => {
  assert.equal(summarizeTitle('请帮我总结柑橘基因表达。\n\n【科研场景：图表】\nextra'), '总结柑橘基因表达');
  assert.equal(summarizeTitle('Please review the attached files.', ['D:\\private\\Results.xlsx']), 'Results');
  assert.equal(summarizeTitle(''),undefined);
  assert.equal([...summarizeTitle('科研'.repeat(60))].length,36);
});

test('delivery persists separately, dedupes across Pi turns and retains process files', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'citrus-delivery-'));
  const before=process.env.CITRUS_DATA_DIR; const oldPi=process.env.PI_CODING_AGENT_DIR;
  process.env.CITRUS_DATA_DIR=root;
  try {
    const paths=new Paths(), cwd=paths.sessionDir('test-session');
    const library=new Library(paths); await library.init();
    const stored=path.join(root,'turn-artifacts.json'), artifacts=new TurnArtifacts(library,stored);
    const apply=(type, turnId, detail)=>artifacts.accept({conversationId:'test-session',type,turnId,detail},cwd);
    apply('turn_start','p1'); apply('message_start','p1',{role:'user'});
    fs.writeFileSync(path.join(cwd,'outputs','figure.svg'),'<svg/>');
    fs.writeFileSync(path.join(cwd,'outputs','audit.txt'),'test audit');
    const first=apply('turn_end','p1');assert.equal(first.length,2);assert.ok(first.every(file=>!file.artifactRole));
    apply('turn_start','p2');
    assert.throws(()=>artifacts.declare('test-session',[{path:'../outside'}]));
    assert.equal(artifacts.declare('test-session',[{path:'outputs/figure.svg',label:'Final figure'},{path:'outputs/figure.svg',label:'Final figure'}]),1);
    const [delivery]=apply('turn_end','p2');
    assert.equal(delivery.artifactRole,'delivery'); assert.equal(delivery.artifactLabel,'Final figure');
    assert.equal(library.list().length,2);
    const reopened=new TurnArtifacts(library,stored);
    assert.equal(reopened.history('test-session').get('p2')[0].artifactRole,'delivery');
    assert.equal(reopened.mark('test-session','p2',delivery.id,false).artifactRole,'process');
    assert.equal(reopened.history('test-session').get('p2')[0].artifactRole,'process');
  } finally {
    if (before===undefined) delete process.env.CITRUS_DATA_DIR; else process.env.CITRUS_DATA_DIR=before;
    if (oldPi===undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR=oldPi;
    fs.rmSync(root,{recursive:true,force:true});
  }
});
