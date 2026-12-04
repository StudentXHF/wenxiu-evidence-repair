import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {readJsonBody} from '../src/http-body.mjs';

test('HTTP body preserves Chinese and emoji split at every byte boundary',async()=>{
  const expected={description:'办公分类翻页后混入数码商品 🔎',mode:'reference'};
  const bytes=Buffer.from(JSON.stringify(expected));
  const chunks=Array.from(bytes,byte=>Buffer.from([byte]));
  assert.deepEqual(await readJsonBody(Readable.from(chunks)),expected);
});

test('HTTP byte limit accepts 4000 Chinese characters and rejects oversized bodies',async()=>{
  const description='问'.repeat(4000);
  assert.equal((await readJsonBody(Readable.from([Buffer.from(JSON.stringify({description}))]))).description,description);
  await assert.rejects(readJsonBody(Readable.from([Buffer.alloc(16385,32)])),error=>error.statusCode===413);
});

test('Malformed UTF-8, invalid JSON and non-object bodies have fixed diagnostics',async()=>{
  const secret='sk-test-must-never-be-echoed';
  const inputs=[Buffer.from(`{"description":"${secret}`),Buffer.from([0x7b,0x22,0x61,0x22,0x3a,0x22,0xc3,0x28,0x22,0x7d]),Buffer.from('null'),Buffer.from('[]')];
  for(const input of inputs) await assert.rejects(readJsonBody(Readable.from([input])),error=>error.statusCode===400&&!error.message.includes(secret)&&error.message==='请求体必须是有效的 UTF-8 JSON 对象。');
});
