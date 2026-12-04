import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fetchRunJson} from '../src/poll-json.mjs';
test('GET polling recovers a single transient connection reset',async()=>{
  let calls=0;const value=await fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>{if(++calls===1)throw new Error('ECONNRESET');return Response.json({id:'existing'});}});
  assert.equal(calls,2);assert.equal(value.id,'existing');
});
test('POST creation is never retried after connection reset',async()=>{
  let calls=0;await assert.rejects(fetchRunJson('http://localhost/runs',{method:'POST',wait:async()=>{},fetchImpl:async()=>{calls++;throw new Error('ECONNRESET');}}));assert.equal(calls,1);
});
test('GET transient HTTP retry is bounded and permanent errors stop',async()=>{
  let calls=0;await assert.rejects(fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>{calls++;return Response.json({error:'busy'},{status:503});}}),/busy/);assert.equal(calls,3);
  calls=0;await assert.rejects(fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>{calls++;return Response.json({error:'bad'},{status:400});}}),/bad/);assert.equal(calls,1);
});

function interruptedBody(status=200){return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));controller.error(new TypeError('terminated'));}}),{status});}
test('GET polling recovers interruption after response headers without creating a new task',async()=>{
  let calls=0;const value=await fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>++calls===1?interruptedBody():Response.json({id:'existing'})});
  assert.deepEqual(value,{id:'existing'});assert.equal(calls,2);
});
test('GET transient HTTP status still retries when its response body is interrupted',async()=>{
  let calls=0;const value=await fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>++calls===1?interruptedBody(503):Response.json({id:'existing'})});
  assert.deepEqual(value,{id:'existing'});assert.equal(calls,2);
});
test('POST response-body interruption and malformed GET JSON never replay the request',async()=>{
  let calls=0;await assert.rejects(fetchRunJson('http://localhost/runs',{method:'POST',wait:async()=>{},fetchImpl:async()=>{calls++;return interruptedBody();}}),/terminated/);assert.equal(calls,1);
  calls=0;await assert.rejects(fetchRunJson('http://localhost/status',{wait:async()=>{},fetchImpl:async()=>{calls++;return new Response('{');}}),SyntaxError);assert.equal(calls,1);
});
