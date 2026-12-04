import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicRunRecord} from '../src/run-state.mjs';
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
