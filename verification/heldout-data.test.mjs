import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateHeldoutDataset} from './heldout-data.mjs';

test('held-out data can be replayed while new seeds change identities and content',()=>{
  const a=generateHeldoutDataset('replay-a'),b=generateHeldoutDataset('replay-b');
  assert.deepEqual(generateHeldoutDataset('replay-a'),a);
  assert.notEqual(a.sha256,b.sha256);
  assert.ok(a.items.every(x=>!b.items.some(y=>y.id===x.id)));
  assert.ok(a.items.every(x=>x.id.startsWith('HD-')&&!x.id.startsWith('SP-')));
});
test('held-out datasets preserve required pagination and empty-state scenarios',()=>{
  for(let n=0;n<30;n++) {
    const {items}=generateHeldoutDataset(`coverage-${n}`);
    assert.equal(new Set(items.map(x=>x.id)).size,items.length);
    for(const [category,min,max] of [['office',11,14],['digital',6,9],['home',6,9]]) {
      const group=items.filter(x=>x.category===category);
      assert.ok(group.length>=min&&group.length<=max);
    }
    assert.ok(items.every(x=>Number.isInteger(x.stock)&&x.stock>0&&x.price>0));
    assert.equal(items.filter(x=>x.category==='archived').length,0);
  }
});
