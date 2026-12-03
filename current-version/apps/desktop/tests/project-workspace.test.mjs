import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ProjectRegistry } from '../dist-electron/projects.js';
import { ProjectFileGuard } from '../dist-electron/pi/project-file-guard.js';
import { projectTools } from '../dist-electron/pi/project-tools.js';
import { projectShellStatus } from '../dist-electron/pi/project-shell.js';
import { readProjectLock, sameProjectLock, writeProjectLock } from '../dist-electron/runtime/project-lock.js';
import { canBootstrapPython } from '../dist-electron/runtime/bootstrap.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'citrus projects-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const appData = path.join(root,'data');
  const one = path.join(root,'workspace one');
  const two = path.join(root,'研究-二');
  const session = path.join(appData,'workspace','session');
  await Promise.all([mkdir(one), mkdir(two), ...['inputs','scratch','outputs'].map(dir=>mkdir(path.join(session,dir),{recursive:true}))]);
  const registry = new ProjectRegistry(appData);
  const project = registry.add(one);
  const policy = {mode:'workspace',projectRoot:one,sessionRoot:session,appDataRoot:appData,expectedIdentity:project.identity};
  return {root,appData,one,two,session,registry,project,policy};
}

test('persisted project identity is independent of app data, with restrictive defaults and explicit reselection', async t => {
  const f = await fixture(t);
  assert.equal(f.project.mode, 'read-only');
  assert.equal(f.registry.add(f.one).id, f.project.id);
  assert.throws(()=>f.registry.add(f.appData), /重叠/);
  assert.throws(()=>f.registry.add(f.root), /重叠/);
  assert.throws(()=>f.registry.update(f.project.id,{mcpTools:['fixture']}), /配置无效/);
  assert.throws(()=>f.registry.update(f.project.id,{mode:'full',shellNetwork:true}), /系统隔离/);
  assert.equal(f.registry.update(f.project.id,{mode:'full'}).mode,'full');
  const reopened = new ProjectRegistry(f.appData);
  assert.equal(reopened.get(f.project.id).id, f.project.id);
  await rename(f.one,path.join(f.root,'moved'));
  await mkdir(f.one);
  assert.throws(()=>reopened.get(f.project.id), /重新选择/);
  const again = reopened.add(f.one);
  assert.equal(again.mode,'read-only');
  assert.equal(again.shellNetwork,false);
  assert.notEqual(again.identity,f.project.identity);
});

test('controlled tools isolate application data and allow immutable input/project output workflows', async t => {
  const f = await fixture(t);
  const input = path.join(f.session,'inputs','table.csv');
  const output = path.join(f.session,'outputs','summary.txt');
  const marker = path.join(f.appData,'fixture.txt');
  await Promise.all([writeFile(input,'a,b\n1,2'),writeFile(marker,'unrelated'),writeFile(path.join(f.one,'.env'),'fixture')]);
  const guard = new ProjectFileGuard(f.policy);
  guard.mkdir('analysis/nested');
  guard.write('analysis/nested/project-note.txt','note');
  assert.equal(guard.read('analysis/nested/project-note.txt').toString(),'note');
  assert.equal(guard.read(input).toString(),'a,b\n1,2');
  guard.write(output,'mean = 1');
  assert.equal(await readFile(output,'utf8'),'mean = 1');
  assert.throws(()=>guard.write(input,'overwrite'), /权限/);
  assert.throws(()=>guard.read(marker), /权限/);
  assert.throws(()=>guard.read('.env'), /私有/);
  const readOnly = new ProjectFileGuard({...f.policy,mode:'read-only'});
  assert.throws(()=>readOnly.mkdir('new'), /权限/);
  assert.throws(()=>readOnly.write(output,'overwrite'), /权限/);
  assert.equal(await readFile(input,'utf8'),'a,b\n1,2');
});

test('file permissions reject linked and moved filesystem entries without editing their targets', {skip:process.platform==='win32'}, async t => {
  const f = await fixture(t);
  const marker = path.join(f.two,'marker.txt');
  await writeFile(marker,'unrelated');
  await symlink(marker,path.join(f.one,'linked.txt'));
  await link(marker,path.join(f.one,'hard.txt'));
  const guard = new ProjectFileGuard(f.policy);
  assert.throws(()=>guard.read('linked.txt'), /链接/);
  assert.throws(()=>guard.write('hard.txt','overwrite'), /链接/);
  assert.equal(await readFile(marker,'utf8'),'unrelated');
  await rename(f.one,path.join(f.root,'moved'));
  await mkdir(f.one);
  assert.throws(()=>guard.mkdir('out'), /授权已失效/);
});

test('project SDK extension registers guarded definitions and does not grant unverified network or Shell', async t => {
  const f = await fixture(t);
  const tools = new Map();
  let hook;
  const pi = {registerTool: value=>tools.set(value.name,value),on:(type,listener)=>{ if (type === 'tool_call') hook = listener; }};
  projectTools({...f.policy,mode:'read-only'},()=>({}))(pi);
  assert.equal(projectShellStatus().available,false);
  assert.deepEqual([...tools.keys()],['read','write','edit','ls','bash']);
  assert.deepEqual(hook({toolName:'web_browse'}),undefined);
  for (const name of ['bash','powershell','unknown','mcp__fixture','write','edit']) assert.equal(hook({toolName:name}).block,true,name);
  const input = path.join(f.session,'inputs','table.csv');
  await writeFile(input,'name,value\npoint,2');
  const result = await tools.get('read').execute('fixture',{path:input},undefined,undefined,{cwd:f.one});
  assert.match(result.content[0].text,/point,2/);
});

test('project checks create no runtime, and venv locks pin platform, Python version and all dependency versions', async t => {
  const f = await fixture(t);
  const second = f.registry.add(f.two);
  const root = f.registry.runtimeRoot(f.project.id);
  assert.notEqual(root, f.registry.runtimeRoot(second.id));
  assert.equal((await f.registry.checkEnvironment(f.project.id)).state,'missing');
  await assert.rejects(lstat(path.join(f.appData,'runtime')),{code:'ENOENT'});
  await mkdir(root,{recursive:true});
  const lock = {version:1,pythonVersion:'3.11.18',platform:process.platform,arch:process.arch,packages:['numpy==2.4.4','Pillow==12.2.0']};
  await writeProjectLock(root,lock);
  assert.deepEqual(await readProjectLock(root),lock);
  assert.equal(sameProjectLock(lock,{...lock,packages:['pillow==12.2.0','NumPy==2.4.4']}),true);
  assert.equal(sameProjectLock(lock,{...lock,pythonVersion:'3.11.17'}),false);
  assert.equal((await f.registry.checkEnvironment(f.project.id)).state,'repair');
  await assert.rejects(writeProjectLock(root,{...lock,packages:['numpy>=2.4.4']}),/记录无效/);
  assert.deepEqual(await readdir(root), ['python-lock.json']);
  assert.deepEqual(await readProjectLock(root),lock);
});

test('one-click project venv and locked restore validate before pointer replacement', {skip:process.platform==='win32'}, async t => {
  if (!(await canBootstrapPython())) { t.skip('no pinned base for this platform'); return; }
  const f = await fixture(t);
  const installed = path.join(f.appData,'runtime','project-python',`cpython-3.11.18-${process.platform}-${process.arch}`,'bin');
  const log = path.join(f.root,'pip-log');
  const simulateFailure = path.join(f.root,'fail-restore');
  await mkdir(installed,{recursive:true});
  // Intercept only our test-owned app-managed base. No external downloads or user Python/Conda writes.
  const quote = str => `'${str.replaceAll("'", "'\\''")}'`;
  await writeFile(path.join(installed,'python3'),`#!/bin/sh
set -e
if [ "$3" = '-c' ]; then exit 0; fi
[ "$3" = '-m' ] && [ "$4" = 'venv' ] && [ "$5" = '--copies' ]
mkdir -p "$6/bin"
: > "$6/pyvenv.cfg"
cat > "$6/bin/python" <<'PYTHON'
#!/bin/sh
set -e
case "$*" in
  *importlib.metadata*) printf '%s\\n' '{"pythonVersion":"3.11.18","packages":["numpy==2.4.4","Pillow==12.2.0"]}' ;;
  *pip*) printf '%s\\n' "$*" >> ${quote(log)}; if [ -f ${quote(simulateFailure)} ]; then exit 2; fi ;;
esac
PYTHON
chmod +x "$6/bin/python"
`,{mode:0o700});
  const firstId = f.project.id, secondId = f.registry.add(f.two).id;
  const first = await f.registry.prepareEnvironment(firstId);
  const second = await f.registry.prepareEnvironment(secondId);
  assert.equal(first.state,'ready');
  assert.notEqual(first.python,second.python);
  assert.deepEqual(first.lock,second.lock);
  assert.equal(f.registry.cachedEnvironment(secondId,{PATH:'/usr/bin',CITRUS_PYTHON:'/untrusted'}).CITRUS_PYTHON,second.python);
  assert.equal((await f.registry.checkEnvironment(firstId)).python,first.python);
  const firstRoot = f.registry.runtimeRoot(firstId);
  await writeFile(simulateFailure,'1');
  await assert.rejects(f.registry.prepareEnvironment(firstId,{restore:true}));
  assert.equal((await f.registry.checkEnvironment(firstId)).python,first.python);
  assert.equal((await readdir(firstRoot)).filter(x=>x.startsWith('venv-') && x !== 'venv-current.json').length,1);
  await rm(simulateFailure);
  const restored = await f.registry.prepareEnvironment(firstId,{restore:true});
  assert.notEqual(restored.python,first.python);
  assert.equal((await f.registry.checkEnvironment(secondId)).python,second.python);
  assert.match(await readFile(log,'utf8'), /--no-deps numpy==2\.4\.4 Pillow==12\.2\.0/);
});
