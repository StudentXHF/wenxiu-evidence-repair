import {test} from 'node:test';
import assert from 'node:assert/strict';
import {finalizeBundlePublication,publicRunRecord,renameRunSnapshot} from '../src/run-state.mjs';
test('clients keep polling until evidence sealing finishes, including rejected candidates',()=>{
  for(const status of ['passed','failed','blocked']) {
    const internal={status,finalized:false,reportUrl:'/not-ready',jsonReportUrl:'/not-ready'};
    const visible=publicRunRecord(internal);
    assert.equal(visible.status,'running');assert.equal(visible.reportUrl,null);assert.equal(visible.jsonReportUrl,null);
    assert.equal(internal.status,status);
    internal.finalized=true;assert.equal(publicRunRecord(internal).status,status);
  }
});
test('archived runs without a finalized marker and queued jobs retain their status',()=>{
  assert.equal(publicRunRecord({status:'passed'}).status,'passed');
  assert.equal(publicRunRecord({status:'queued',finalized:false}).status,'queued');
});
test('atomic replacement tolerates a short Windows file lock and preserves other failures',async()=>{
  const attempts=[];
  const pauses=[];
  const busy=Object.assign(new Error('temporarily locked'),{code:'EPERM'});
  const rename=async(from,to)=>{
    attempts.push([from,to]);
    if(attempts.length<=2) throw busy;
  };
  await renameRunSnapshot('result.tmp','result.json',{rename,pause:async ms=>pauses.push(ms)});
  assert.deepEqual(attempts,Array.from({length:3},()=>['result.tmp','result.json']));
  assert.equal(pauses.length,2);
  const missing=Object.assign(new Error('missing file'),{code:'ENOENT'});
  await assert.rejects(renameRunSnapshot('result.tmp','result.json',{rename:async()=>{throw missing;},pause:async()=>assert.fail('not retryable')}),error=>error===missing);
  let repeated=0;
  await assert.rejects(renameRunSnapshot('result.tmp','result.json',{rename:async()=>{repeated++;throw busy;},pause:async()=>{}}),error=>error===busy);
  assert.equal(repeated,5);
});

test('bundle publication leaves the original visible until report and snapshot both succeed',async()=>{
  const original={status:'passed',fixtureUrl:'original',workspacePublished:false,finalized:false};
  for(const failedAt of ['report','snapshot']) {
    const record={...original};
    const seal=async next=>{assert.equal(next.fixtureUrl,'candidate');if(failedAt==='report')throw new Error('report failed');};
    const persist=async ()=>{assert.deepEqual(record,original);throw new Error('snapshot failed');};
    await assert.rejects(finalizeBundlePublication(record,'candidate',{seal,persist}),new RegExp(failedAt+' failed'));
    assert.deepEqual(record,original);
  }
  const record={...original};
  const order=[];
  await finalizeBundlePublication(record,'candidate',{
    seal:async()=>order.push('report'),
    persist:async()=>{assert.deepEqual(record,original);order.push('snapshot');},
  });
  assert.deepEqual(order,['report','snapshot']);
  assert.deepEqual(record,{...original,fixtureUrl:'candidate',workspacePublished:true,finalized:true});
});
