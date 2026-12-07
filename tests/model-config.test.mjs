import {test} from 'node:test';
import assert from 'node:assert/strict';
import {modelConfiguration,modelBudgetHealth} from '../src/provider.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {reserveModelAttempt} from '../src/model-budget.mjs';
const settings={WENXIU_MODEL_API_KEY:'test-placeholder',WENXIU_MODEL_NAME:'test-model',WENXIU_MODEL_BASE_URL:'https://example.invalid/v1'};
test('model remains disabled unless a zero-spend source has been deliberately configured',()=>{
  assert.equal(modelConfiguration(settings).modelConfigured,false);
  assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'paid'}).modelConfigured,false);
  assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'free'}).modelConfigured,true);
});
test('local mode requires a loopback endpoint and free mode requires clean HTTPS',()=>{
  for(const url of ['http://example.invalid/v1','https://example.invalid/v1']) assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'local',WENXIU_MODEL_BASE_URL:url}).modelConfigured,false);
  assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'local',WENXIU_MODEL_BASE_URL:'http://127.0.0.1:1234/v1'}).modelConfigured,true);
  for(const url of ['http://example.invalid/v1','https://user:password@example.invalid/v1','https://example.invalid/v1?key=x']) assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'free',WENXIU_MODEL_BASE_URL:url}).modelConfigured,false);
});
test('institution-provided mode permits private IPv4 and rejects public services',()=>{
  for(const host of ['192.168.50.20','10.4.3.2','172.16.0.1','172.31.255.254']) assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'provided',WENXIU_MODEL_BASE_URL:`http://${host}:3001/v1`}).modelConfigured,true);
  for(const host of ['example.com','8.8.8.8','172.32.0.1','192.169.1.21']) assert.equal(modelConfiguration({...settings,WENXIU_MODEL_COST_MODE:'provided',WENXIU_MODEL_BASE_URL:`http://${host}:3001/v1`}).modelConfigured,false);
});

test('a variant reuses the configured model ledger and never silently substitutes a missing ledger',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'wenxiu-shared-budget-'));
  try {
    await reserveModelAttempt({directory,limit:5});
    const WENXIU_MODEL_ATTEMPT_LIMIT='5';
    const budget=await modelBudgetHealth({env:{WENXIU_MODEL_ATTEMPT_LIMIT,WENXIU_MODEL_BUDGET_DIRECTORY:directory}});
    assert.equal(budget.used,1);
    assert.equal(budget.remaining,4);
    const missing=await modelBudgetHealth({env:{WENXIU_MODEL_ATTEMPT_LIMIT,WENXIU_MODEL_BUDGET_DIRECTORY:path.join(directory,'missing')}});
    assert.equal(missing.available,false);
  } finally {
    // Only the OS-created directory for this test is in scope.
    await rm(directory,{recursive:true,force:true});
  }
});
