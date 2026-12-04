import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {assessOverfitRejection,overfitChecks} from './negative-control.mjs';
import {generateHeldoutDataset} from './heldout-data.mjs';
const known=JSON.parse(await fs.readFile(new URL('oracle.json',import.meta.url),'utf8'));
const hidden=generateHeldoutDataset('negative-check-test').items;
const pageIds=(data,c,p)=>(c==='all'?data:data.filter(x=>x.category===c)).slice((p-1)*5,p*5).map(x=>x.id);
function result(){return {passed:false,checks:overfitChecks.map(([name,c,p])=>c==='archived'?{name,passed:true,kind:'pass'}:{name,passed:false,kind:'assertion',code:'PRODUCT_RECORD_MISMATCH',evidence:{expectedIds:pageIds(hidden,c,p),actualIds:pageIds(known,c,p)}})};}
test('overfit rejection requires eleven exact old-data mismatches and healthy empty state',()=>{
  assert.equal(assessOverfitRejection(result(),known,hidden),true);
  for(const mutate of [r=>r.checks[0].code='ASSERTION_FAILED',r=>r.checks[0].kind='execution',r=>r.checks[0].screenshotError='timeout',r=>r.checks.pop(),r=>r.checks[0]=r.checks[1],r=>r.checks[0].evidence.actualIds=['unknown'],r=>r.checks[9].passed=false,r=>r.passed=true]) {
    const r=result();mutate(r);assert.equal(assessOverfitRejection(r,known,hidden),false);
  }
});
