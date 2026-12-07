import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { cases, getCase } from '../src/cases.mjs';

test('case catalogue exposes two business applications and no solution paths or content', () => {
  assert.deepEqual(cases.map((item) => item.id), ['inventory-filter-pagination', 'inventory-reset-state', 'inventory-category-switch', 'tickets-stale-response', 'tickets-request-bundle']);
  for (const item of cases.slice(0,3)) assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'title']);
  const tickets=cases[3];
  assert.deepEqual(Object.keys(tickets).sort(), ['description', 'id', 'supportsNegativeControl', 'title']);
  assert.equal(tickets.supportsNegativeControl,false);
  assert.notEqual(getCase(tickets.id).fixtureDir,getCase(cases[0].id).fixtureDir);
  const bundle=cases[4];
  assert.deepEqual(Object.keys(bundle).sort(), ['description','id','supportsNegativeControl','title']);
  assert.deepEqual(getCase(bundle.id).editablePaths,['app.js','request-state.js']);
  assert.equal(getCase(tickets.id).editablePaths,undefined);
  assert.equal(getCase('unknown'), null);
  assert.equal(getCase('__proto__'), null);
});

test('each isolated source is valid JavaScript and differs from its external reference', async () => {
  const sources = [];
  for (const item of cases) {
    const config = getCase(item.id);
    assert.equal(typeof config.assessBaseline, 'function');
    const [source, reference] = await Promise.all([
      fs.readFile(config.sourceFile, 'utf8'), fs.readFile(config.referenceFile, 'utf8'),
    ]);
    if(!config.editablePaths) {
      new vm.Script(source);
      new vm.Script(reference);
    } else {
      for(const name of config.editablePaths) {
        const original=await fs.readFile(path.join(config.fixtureDir,name),'utf8');
        const fixed=await fs.readFile(path.join(config.referenceDir,name),'utf8');
        assert.notEqual(original,fixed);
      }
    }
    assert.notEqual(source, reference);
    assert.ok(path.relative(config.fixtureDir, config.referenceFile).startsWith('..'));
    await fs.access(path.join(config.fixtureDir, 'index.html'));
    sources.push(source);
  }
  assert.equal(new Set(sources).size, 5);
});
