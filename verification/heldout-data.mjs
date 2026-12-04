import {createHash,randomBytes} from 'node:crypto';

// Host-owned data, generated independently of the baseline fixture and never
// sent to the repair agent. Store the seed only to make acceptance replayable.
export function generateHeldoutDataset(seed=randomBytes(16).toString('hex')) {
  if(typeof seed!=='string'||!seed.length||seed.length>128) throw new TypeError('Invalid held-out seed');
  let counter=0;
  const next=()=>createHash('sha256').update(`${seed}:${counter++}`).digest().readUInt32LE(0);
  const items=[];
  for(const [category,minimum] of [['office',11],['digital',6],['home',6]]) {
    const count=minimum+next()%4;
    for(let i=0;i<count;i++) items.push({
      id:`HD-${category}-${next().toString(16).padStart(8,'0')}-${i}`,
      name:`验收商品 ${category}-${i+1}-${next()%1000}`,
      category,stock:1+next()%500,price:(100+next()%300000)/100,
    });
  }
  for(let i=items.length-1;i>0;i--) {const j=next()%(i+1);[items[i],items[j]]=[items[j],items[i]];}
  return {seed,items,sha256:createHash('sha256').update(JSON.stringify(items)).digest('hex')};
}
