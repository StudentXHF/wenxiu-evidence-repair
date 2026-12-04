import test from 'node:test';
import assert from 'node:assert/strict';
import {modelSamplingInfo,modelOutputFormat} from '../src/engine.mjs';

test('run sampling metadata preserves explicit zero and validated configured values',()=>{
  assert.deepEqual(modelSamplingInfo({}),{temperature:0,topP:1});
  assert.deepEqual(modelSamplingInfo({WENXIU_MODEL_TEMPERATURE:'0',WENXIU_MODEL_TOP_P:'0.8'}),{temperature:0,topP:0.8});
  assert.deepEqual(modelSamplingInfo({WENXIU_MODEL_TEMPERATURE:'2',WENXIU_MODEL_TOP_P:'1'}),{temperature:2,topP:1});
  assert.deepEqual(modelSamplingInfo({WENXIU_MODEL_TEMPERATURE:' 0.7 ',WENXIU_MODEL_TOP_P:'8e-1'}),{temperature:0.7,topP:0.8});
});

test('invalid sampling environment values remain unavailable instead of recording misleading defaults',()=>{
  for(const value of ['', 'NaN', 'Infinity', '-1', '0x1', '2.01', '0.7secret']) {
    assert.equal(modelSamplingInfo({WENXIU_MODEL_TEMPERATURE:value}).temperature,null);
  }
  for(const value of ['', 'NaN', 'Infinity', '-1', '0', '0x1', '1.01', '0.8secret']) {
    assert.equal(modelSamplingInfo({WENXIU_MODEL_TOP_P:value}).topP,null);
  }
});

test('new run output format defaults to edits and records only the configured valid enum',()=>{
  assert.equal(modelOutputFormat({}),'edits');
  assert.equal(modelOutputFormat({WENXIU_MODEL_OUTPUT_FORMAT:'edits'}),'edits');
  assert.equal(modelOutputFormat({WENXIU_MODEL_OUTPUT_FORMAT:' javascript '}),'javascript');
  for(const value of ['',null,'JAVASCRIPT','json','javascript private',{}]) {
    assert.equal(modelOutputFormat({WENXIU_MODEL_OUTPUT_FORMAT:value}),null);
  }
});
