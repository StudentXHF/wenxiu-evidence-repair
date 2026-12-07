import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {stageBundleWorkspace} from '../src/workspace-bundle.mjs';

const editablePaths = ['app.js', 'request-state.js'];
const originalApp = 'const app = 0;\r\n';
const originalState = 'const state = 0;\n';
const protectedBytes = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0x0d, 0x0a]);

async function prepareWorkspace(t) {
  const runDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wenxiu-bundle-'));
  t.after(() => fs.rm(runDir, {recursive: true, force: true}));
  const sourceDir = path.join(runDir, 'workspace');
  const destinationDir = path.join(runDir, 'candidate-1');
  await fs.mkdir(sourceDir);
  await Promise.all([
    fs.writeFile(path.join(sourceDir, 'app.js'), originalApp),
    fs.writeFile(path.join(sourceDir, 'request-state.js'), originalState),
    fs.writeFile(path.join(sourceDir, 'verifier.js'), protectedBytes),
  ]);
  return {sourceDir, destinationDir, editablePaths};
}

test('stages two complete scripts in a fresh copy with protected bytes intact', async (t) => {
  const workspace = await prepareWorkspace(t);
  const files = [
    {path: 'app.js', content: 'const app = 1;\r\n'},
    {path: 'request-state.js', content: 'const state = 2;\n'},
  ];

  await stageBundleWorkspace({...workspace, files});

  const {sourceDir, destinationDir} = workspace;
  assert.deepEqual((await fs.readdir(destinationDir)).sort(), ['app.js', 'request-state.js', 'verifier.js']);
  assert.equal(await fs.readFile(path.join(destinationDir, 'app.js'), 'utf8'), 'const app = 1;\r\n');
  assert.equal(await fs.readFile(path.join(destinationDir, 'request-state.js'), 'utf8'), 'const state = 2;\n');
  assert.deepEqual(await fs.readFile(path.join(destinationDir, 'verifier.js')), protectedBytes);
  assert.equal(await fs.readFile(path.join(sourceDir, 'app.js'), 'utf8'), originalApp);
  assert.equal(await fs.readFile(path.join(sourceDir, 'request-state.js'), 'utf8'), originalState);
  assert.deepEqual(await fs.readFile(path.join(sourceDir, 'verifier.js')), protectedBytes);
});

test('copies the other editable source when the candidate replaces one script', async (t) => {
  const workspace = await prepareWorkspace(t);
  await stageBundleWorkspace({...workspace, files: [{path: 'app.js', content: 'const app = 1;'}]});
  assert.equal(await fs.readFile(path.join(workspace.destinationDir, 'request-state.js'), 'utf8'), originalState);
});

test('rejects the entire bundle when a replacement path is invalid', async (t) => {
  const workspace = await prepareWorkspace(t);
  const app = {path: 'app.js', content: 'const app = 1;'};
  for (const filename of ['../outside.js', '..\\outside.js', './request-state.js', 'C:request-state.js',
    'request-state.JS', 'app.js', 'unknown.js', 'verifier.js']) {
    await assert.rejects(stageBundleWorkspace({...workspace, files: [app, {path: filename, content: 'changed'}]}), filename);
    await assert.rejects(fs.lstat(workspace.destinationDir), {code: 'ENOENT'});
    assert.equal(await fs.readFile(path.join(workspace.sourceDir, 'app.js'), 'utf8'), originalApp);
    assert.deepEqual(await fs.readFile(path.join(workspace.sourceDir, 'verifier.js')), protectedBytes);
  }
});

test('rejects invalid allowlists and malformed replacement batches before creating a workspace', async (t) => {
  const workspace = await prepareWorkspace(t);
  const app = {path: 'app.js', content: 'const app = 1;'};
  const invalid = [
    {editablePaths: ['app.js', 'missing.js'], files: [app]},
    {editablePaths: ['app.js', 'app.js'], files: [app]},
    {editablePaths: ['app.js', '../escape.js'], files: [app]},
    {files: []},
    {files: [{...app, content: 42}]},
    {editablePaths: [...editablePaths, 'verifier.js'], files: [app,
      {path: 'request-state.js', content: 'const state = 1;'}, {path: 'verifier.js', content: 'changed'}]},
  ];
  for (const options of invalid) {
    await assert.rejects(stageBundleWorkspace({...workspace, ...options}));
    await assert.rejects(fs.lstat(workspace.destinationDir), {code: 'ENOENT'});
  }
});

test('rejects a destination outside the source run folder', async (t) => {
  const workspace = await prepareWorkspace(t);
  const destinationDir = path.join(workspace.sourceDir, 'nested-candidate');
  await assert.rejects(stageBundleWorkspace({...workspace, destinationDir, files: [{path: 'app.js', content: 'changed'}]}));
  await assert.rejects(fs.lstat(destinationDir), {code: 'ENOENT'});
});

test('leaves an existing destination and its files intact', async (t) => {
  const workspace = await prepareWorkspace(t);
  await fs.mkdir(workspace.destinationDir);
  const existingApp = path.join(workspace.destinationDir, 'app.js');
  await fs.writeFile(existingApp, 'existing');

  await assert.rejects(stageBundleWorkspace({...workspace, files: [{path: 'app.js', content: 'changed'}]}), {code: 'EEXIST'});

  assert.equal(await fs.readFile(existingApp, 'utf8'), 'existing');
  assert.deepEqual(await fs.readdir(workspace.destinationDir), ['app.js']);
});

test('gives one concurrent staging call exclusive ownership of its destination', async (t) => {
  const workspace = await prepareWorkspace(t);
  const content = ['const app = 1;', 'const app = 2;'];
  const results = await Promise.allSettled(content.map((value) => (
    stageBundleWorkspace({...workspace, files: [{path: 'app.js', content: value}]})
  )));
  const winner = results.findIndex(({status}) => status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(results[1 - winner].reason?.code, 'EEXIST');
  assert.equal(await fs.readFile(path.join(workspace.destinationDir, 'app.js'), 'utf8'), content[winner]);
});

test('rejects a symbolic link in the source workspace without staging files', async (t) => {
  const workspace = await prepareWorkspace(t);
  const runDir = path.dirname(workspace.sourceDir);
  const outside = path.join(runDir, 'outside.txt');
  await fs.writeFile(outside, 'outside');
  try {
    await fs.symlink(outside, path.join(workspace.sourceDir, 'linked.js'), 'file');
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    t.skip('The environment does not permit creating file symlinks');
    return;
  }

  await assert.rejects(stageBundleWorkspace({...workspace, files: [{path: 'app.js', content: 'changed'}]}));
  await assert.rejects(fs.lstat(workspace.destinationDir), {code: 'ENOENT'});
  assert.equal(await fs.readFile(outside, 'utf8'), 'outside');
});
