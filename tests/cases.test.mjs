import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { cases, getCase } from '../src/cases.mjs';

test('case catalogue exposes three descriptions and no solution paths or content', () => {
  assert.deepEqual(cases.map((item) => item.id), ['inventory-filter-pagination', 'inventory-reset-state', 'inventory-category-switch']);
  for (const item of cases) assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'title']);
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
    new vm.Script(source);
    new vm.Script(reference);
    assert.notEqual(source, reference);
    assert.ok(path.relative(config.fixtureDir, config.referenceFile).startsWith('..'));
    await fs.access(path.join(config.fixtureDir, 'index.html'));
    sources.push(source);
  }
  assert.equal(new Set(sources).size, 3);
});
