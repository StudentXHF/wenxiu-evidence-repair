import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateAcceptance} from '../ecosystem/evidence-gate/index.mjs';
function good(){return {requiredChecks:['pagination','reset'],publicResult:{passed:true,oracleSource:'frozen',oracleSha256:'a'.repeat(64),checks:['pagination','reset'].map(name=>({name,passed:true,kind:'pass'}))},heldoutResult:{passed:true,oracleSource:'provided',oracleSha256:'b'.repeat(64),checks:['pagination','reset'].map(name=>({name,passed:true,kind:'pass'}))},integrity:{protectedFilesUnchanged:true,protectedFileCount:7}};}
test('only complete separate host evidence and preserved files can pass',()=>assert.equal(evaluateAcceptance(good()).passed,true));
test('forged aggregate true cannot hide a failing hidden check',()=>{const x=good();x.heldoutResult.checks[1].passed=false;assert.equal(evaluateAcceptance(x).passed,false);});
test('public data reuse, duplicate/missing checks and execution errors are refused',()=>{
  for(const change of [x=>x.heldoutResult.oracleSource='frozen',x=>x.heldoutResult.checks.pop(),x=>x.heldoutResult.checks[1].name='pagination',x=>x.publicResult.checks[0].kind='execution',x=>x.publicResult.checks[0].screenshotError='error']){
    const x=good();change(x);assert.equal(evaluateAcceptance(x).passed,false);
  }
});
test('empty or duplicate required manifests and unconfirmed integrity never pass',()=>{
  for(const change of [x=>x.requiredChecks=[],x=>x.requiredChecks=['reset','reset'],x=>x.integrity.protectedFilesUnchanged=false,x=>x.integrity.protectedFileCount=0,x=>x.integrity=null]){const x=good();change(x);assert.equal(evaluateAcceptance(x).passed,false);}
  assert.equal(evaluateAcceptance().passed,false);
});
test('same data fingerprints and malformed hashes refuse acceptance',()=>{
  for(const change of [x=>x.heldoutResult.oracleSha256=x.publicResult.oracleSha256,x=>x.publicResult.oracleSha256='',x=>x.heldoutResult.oracleSha256='g'.repeat(64)]){const x=good();change(x);assert.equal(evaluateAcceptance(x).passed,false);}
});
test('host can require additional non-disclosed checks in the hidden phase',()=>{
  const x=good();
  x.heldoutRequiredChecks=['pagination','reset','race-to-empty'];
  assert.equal(evaluateAcceptance(x).passed,false);
  x.heldoutResult.checks.push({name:'race-to-empty',passed:true,kind:'pass'});
  assert.equal(evaluateAcceptance(x).passed,true);
  x.heldoutResult.checks.at(-1).name='a different check';
  assert.equal(evaluateAcceptance(x).passed,false);
  x.heldoutRequiredChecks=['pagination','pagination'];
  assert.deepEqual(evaluateAcceptance(x).reasons,['INVALID_CHECK_MANIFEST']);
});
