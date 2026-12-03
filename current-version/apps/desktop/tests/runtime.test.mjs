import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkRuntime, prepareRuntime, runtimeEnvironment, RUNTIME_ENVIRONMENT_NAME } from '../dist-electron/runtime.js';
import { createHash } from 'node:crypto';
import { downloadPinnedAsset } from '../dist-electron/runtime/assets.js';
import { bootstrapAsset, bootstrapPython, canBootstrapPython } from '../dist-electron/runtime/bootstrap.js';
import { canBootstrapR, inspectMambaR, mambaAsset, prepareMambaR } from '../dist-electron/runtime/micromamba.js';

const posix = process.platform !== 'win32';
const shellQuote = (str) => `'${str.replaceAll("'", "'\\''")}'`;
const script = (file, content) => writeFile(file, `#!/bin/sh\nset -e\n${content}`, { mode: 0o700 });

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'citrus runtime ; '));
  const userDataDir = path.join(dir, 'data');
  const bin = path.join(dir, 'bin');
  const root = path.join(userDataDir, 'runtime');
  const condaPrefix = path.join(root, RUNTIME_ENVIRONMENT_NAME);
  const log = path.join(dir, 'commands');
  await Promise.all([mkdir(bin), mkdir(userDataDir)]);
  const initial = Object.fromEntries(['CONDA_EXE', '_CONDA_EXE', 'PATH', 'HOME'].map(key => [key, process.env[key]]));
  delete process.env.CONDA_EXE;
  delete process.env._CONDA_EXE;
  process.env.PATH = `${bin}${path.delimiter}${initial.PATH ?? ''}`;
  process.env.HOME = dir;
  t.after(async () => {
    for (const [key, value] of Object.entries(initial)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, bin, root, condaPrefix, log, userDataDir };
}

async function fakePython({ bin, log }, options = {}) {
  const python = path.join(bin, 'python3.11');
  await script(python, `
if [ "$3" = -c ]; then printf '%s\\n' ${shellQuote(python)}; exit 0; fi
[ "$3" = -m ] && [ "$4" = venv ] && [ "$5" = --copies ]
mkdir -p "$6/bin"
: > "$6/pyvenv.cfg"
cat > "$6/bin/python" <<'CHILD'
#!/bin/sh
set -e
printf '%s\\n' "$*" >> ${shellQuote(log)}
${options.delay ? 'case "$*" in *pip*) sleep 30 ;; esac' : ''}
${options.fail ? 'case "$*" in *pip*) exit 7 ;; esac' : ''}
CHILD
chmod +x "$6/bin/python"
`);
}

async function fakeConda({ bin, log }) {
  const conda = path.join(bin, 'conda');
  await script(conda, `
printf '%s\\n' "$*" >> ${shellQuote(log)}
case "$1" in
  info) printf '%s\\n' '{"conda_version":"25.1.0","root_prefix":"/fake/conda"}' ;;
  create|install)
    [ "$2" = --yes ] && [ "$3" = --prefix ]
    [ "$CONDA_PKGS_DIRS" = "$(dirname "$4")/conda-pkgs" ]
    [ "$CONDA_REGISTER_ENVS" = false ]
    mkdir -p "$4/conda-meta" "$4/bin"
    touch "$4/conda-meta/history"
    case "$*" in *r-ggplot2*) commands='R Rscript' ;; *) commands=python ;; esac
    for command in $commands; do
      printf '#!/bin/sh\\nexit 0\\n' > "$4/bin/$command"
      chmod +x "$4/bin/$command"
    done ;;
  *) exit 6 ;;
esac
`);
  return conda;
}

test('checks without writes and prepares a Conda-independent Python venv once', { skip: !posix }, async t => {
  const f = await fixture(t);
  await fakePython(f);
  await fakeConda(f);
  const initial = await checkRuntime(f);
  assert.equal(initial.state, 'environment-missing', initial.message);
  assert.equal(initial.provider, 'venv');
  await assert.rejects(lstat(f.root), { code: 'ENOENT' });
  const first = prepareRuntime(f);
  assert.equal(prepareRuntime(f), first);
  const ready = await first;
  assert.equal(ready.state, 'ready', ready.message);
  assert.equal(ready.provider, 'venv');
  assert.equal(ready.capabilities.python, true);
  const log = await readFile(f.log, 'utf8');
  assert.match(log, /pip .*--only-binary=:all:.*PyMuPDF/);
  assert.doesNotMatch(log, /^info |^create |^install /m);
  assert.match(log, /pymupdf.open/);
  assert.equal((await checkRuntime(f)).python, ready.python);
  const env = runtimeEnvironment(ready, { PATH: '/usr/bin', PYTHONPATH: '/bad', CITRUS_PYTHON: '/bad', CONDA_PREFIX:'/old', VIRTUAL_ENV:'/old' });
  assert.equal(env.PYTHONPATH, undefined);
  assert.equal(env.CONDA_PREFIX, undefined);
  assert.equal(env.VIRTUAL_ENV, ready.prefix);
  assert.equal(env.CITRUS_PYTHON, ready.python);
  assert.equal(env.PATH.split(path.delimiter)[0], path.dirname(ready.python));
});

test('keeps the app venv preferred and leaves a pre-existing Conda prefix intact', { skip: !posix }, async t => {
  const f = await fixture(t);
  await fakePython(f);
  const venv = await prepareRuntime(f);
  assert.equal(venv.provider, 'venv', venv.message);
  const conda = await fakeConda(f);
  await mkdir(path.join(f.condaPrefix, 'conda-meta'), { recursive: true });
  await mkdir(path.join(f.condaPrefix, 'bin'));
  await writeFile(path.join(f.condaPrefix, 'conda-meta/history'), 'managed');
  await script(path.join(f.condaPrefix, 'bin/python'), 'exit 0');
  await rm(conda);
  const ready = await checkRuntime(f);
  assert.equal(ready.provider, 'venv');
  assert.equal(ready.condaPath, undefined);
  assert.equal(ready.prefix, venv.prefix);
  assert.equal(await readFile(path.join(f.condaPrefix,'conda-meta/history'),'utf8'),'managed');
});

test('R can be prepared and scoped independently without Python installation', { skip: !posix }, async t => {
  const f = await fixture(t);
  const conda = await fakeConda(f);
  const result = await prepareRuntime({ ...f, condaPath: conda, target: 'r' });
  assert.deepEqual(result.capabilities, { python: false, r: true });
  assert.equal(result.rProvider, 'conda');
  assert.notEqual(result.state, 'ready');
  assert.match(await readFile(f.log, 'utf8'), /create .*r-base>=4\.3 r-ggplot2/);
  assert.doesNotMatch(await readFile(f.log, 'utf8'), /pymupdf/);
  const env = runtimeEnvironment(result, {});
  assert.equal(env.CITRUS_PYTHON, undefined);
  assert.equal(env.CITRUS_RSCRIPT, result.rscript);
  assert.equal((await checkRuntime(f)).capabilities.r, true);
});

test('an unrelated Conda prefix is untouched, even on explicit selection', { skip: !posix }, async t => {
  const f = await fixture(t);
  await fakePython(f);
  const conda = await fakeConda(f);
  await mkdir(f.condaPrefix, { recursive: true });
  await writeFile(path.join(f.condaPrefix, 'unrelated'), 'keep');
  const result = await prepareRuntime({ ...f, condaPath: conda });
  assert.equal(result.provider, 'venv', result.message);
  assert.equal(await readFile(path.join(f.condaPrefix, 'unrelated'), 'utf8'), 'keep');
  assert.doesNotMatch(await readFile(f.log, 'utf8'), /^create /m);
});

test('preparation rejects a symlinked app runtime root and does not write its target', { skip: !posix }, async t => {
  const f = await fixture(t);
  await mkdir(path.join(f.dir, 'external'));
  await symlink(path.join(f.dir, 'external'), f.root);
  assert.equal((await prepareRuntime(f)).state, 'error');
  assert.deepEqual(await readdir(path.join(f.dir, 'external')), []);
});

test('failed pip leaves no selected or partial venv', { skip: !posix }, async t => {
  const f = await fixture(t);
  await fakePython(f, { fail: true });
  const result = await prepareRuntime(f);
  assert.equal(result.state, 'error');
  assert.deepEqual(await readdir(f.root), []);
});

test('cancelling dependency installation terminates the child and discards the partial venv', { skip: !posix }, async t => {
  const f = await fixture(t);
  await fakePython(f, { delay: true });
  const controller = new AbortController();
  const result = await prepareRuntime({ ...f, signal: controller.signal, onProgress(message) {
    if (message.includes('安装 Python 科研软件包')) setTimeout(() => controller.abort(), 100);
  } });
  assert.match(result.message, /已取消/);
  assert.deepEqual(await readdir(f.root), []);
});

test('public mirrors are tried first and a corrupt mirror never activates unverified bytes', async t => {
  const f = await fixture(t);
  const fallback = Buffer.from('verified official artifact');
  const asset = { ...bootstrapAsset('win32','x64',true), sha256: createHash('sha256').update(fallback).digest('hex') };
  const attempts = [];
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async url => {
    attempts.push(new URL(url).hostname);
    return new Response(attempts.length === 1 ? Buffer.from('wrong hash') : fallback);
  };
  const destination = path.join(f.dir,'fixture.bin');
  await downloadPinnedAsset(asset,destination);
  assert.deepEqual(attempts,['gh-proxy.com','api.github.com']);
  assert.deepEqual(await readFile(destination),fallback);
});

test('pinned bootstrap rejects unsupported targets and invalid downloaded bytes', async t => {
  assert.equal(bootstrapAsset('linux', 'x64', false), undefined);
  assert.equal(bootstrapAsset('win32', 'ia32', true), undefined);
  for (const [platform, arch] of [['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64']]) {
    const asset = bootstrapAsset(platform, arch, true);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.match(asset.url, /^https:\/\/github\.com\/astral-sh\/python-build-standalone\//);
  }
  if (!await canBootstrapPython()) return;
  const f = await fixture(t);
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]));
  t.after(() => { globalThis.fetch = original; });
  await assert.rejects(bootstrapPython(f.dir), /SHA-256/);
  assert.doesNotMatch((await readdir(f.dir)).join(' '), /cpython-|python-download-/);
});

test('managed R availability is independent and a corrupt installer never activates a prefix', async t => {
  assert.equal(mambaAsset('linux', 'x64', false), undefined);
  assert.equal(mambaAsset('win32', 'arm64', true), undefined);
  for (const [platform, arch] of [['linux', 'x64'], ['linux', 'arm64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64']]) {
    const { url, sha256 } = mambaAsset(platform, arch, true);
    assert.match(url, /^https:\/\/github\.com\/mamba-org\/micromamba-releases\//);
    assert.match(sha256, /^[0-9a-f]{64}$/);
  }
  if (!canBootstrapR()) return;
  const f = await fixture(t);
  assert.equal((await checkRuntime(f)).canPrepareR, true);
  await assert.rejects(lstat(f.root), { code: 'ENOENT' });
  await mkdir(f.root);
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]));
  t.after(() => { globalThis.fetch = original; });
  await assert.rejects(prepareMambaR(f.root, () => assert.fail('invalid installer was run')), /SHA-256/);
  assert.equal(await inspectMambaR(f.root), undefined);
  assert.doesNotMatch((await readdir(f.root)).join(' '), /r-env-|r-install-/);
});
