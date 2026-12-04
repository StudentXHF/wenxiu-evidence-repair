import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdmissionGate} from '../src/admission.mjs';

test('Concurrent request cannot pass the guard while the first awaits disk checks',async()=>{
  const admit=createAdmissionGate();
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  let calls=0;
  const first=admit(async()=>{calls++;await held;return 'created';});
  await assert.rejects(admit(async()=>{calls++;return 'duplicate';}),error=>error.statusCode===409);
  assert.equal(calls,1);
  release();
  assert.equal(await first,'created');
  assert.equal(await admit(async()=>'next request'),'next request');
});

test('Synchronous and asynchronous creation failures both release admission',async()=>{
  const admit=createAdmissionGate();
  await assert.rejects(admit(()=>{throw new Error('disk creation failed');}),/disk creation failed/);
  await assert.rejects(admit(async()=>{await Promise.resolve();throw new Error('persistence failed');}),/persistence failed/);
  assert.equal(await admit(async()=>42),42);
});
