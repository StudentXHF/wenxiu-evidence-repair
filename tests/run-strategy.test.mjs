import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRunStrategy, selectRunDataset } from '../src/run-strategy.mjs';
import { generateHeldoutDataset } from '../verification/heldout-data.mjs';
import { createHash } from 'node:crypto';

test('ordinary model runs keep the feedback loop and explicit single-pass runs cap at one call', () => {
  assert.deepEqual(normalizeRunStrategy({mode:'model'}), {strategy:'feedback-loop', comparisonId:null, maxAttempts:3});
  assert.deepEqual(normalizeRunStrategy({mode:'model',strategy:'single-pass'}), {strategy:'single-pass', comparisonId:null, maxAttempts:1});
  assert.deepEqual(normalizeRunStrategy({mode:'reference'}), {strategy:null, comparisonId:null, maxAttempts:1});
  assert.throws(() => normalizeRunStrategy({mode:'model',strategy:'unbounded'}), /策略/);
  assert.throws(() => normalizeRunStrategy({mode:'reference',strategy:'single-pass'}), /策略/);
  assert.throws(() => normalizeRunStrategy({mode:'model',comparisonId:'wrong'}), /对照/);
});

test('a pair receives the same host-controlled hidden data while different pairs and cases remain independent', () => {
  const record={mode:'model',caseId:'inventory-filter-pagination',comparisonId:'1'.repeat(32)};
  const left=selectRunDataset({...record,strategy:'single-pass'},generateHeldoutDataset);
  const right=selectRunDataset({...record,strategy:'feedback-loop'},generateHeldoutDataset);
  assert.deepEqual(left,right);
  const publicGuess=createHash('sha256').update(JSON.stringify([record.caseId,record.comparisonId])).digest('hex');
  assert.notEqual(left.sha256,generateHeldoutDataset(publicGuess).sha256);
  assert.notEqual(left.sha256,selectRunDataset({...record,comparisonId:'2'.repeat(32)},generateHeldoutDataset).sha256);
  assert.notEqual(left.sha256,selectRunDataset({...record,caseId:'inventory-reset-state'},generateHeldoutDataset).sha256);
  assert.notEqual(selectRunDataset({...record,comparisonId:null},generateHeldoutDataset).sha256,
                  selectRunDataset({...record,comparisonId:null},generateHeldoutDataset).sha256);
});
