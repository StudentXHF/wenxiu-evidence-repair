#!/usr/bin/env node
import {evaluateAcceptance} from './index.mjs';
import {StringDecoder} from 'node:string_decoder';
let raw='',size=0;
const decoder=new StringDecoder('utf8');
try {
  for await(const chunk of process.stdin) {
    size+=chunk.length;
    if(size>1024*1024)throw new Error('INPUT_TOO_LARGE');
    raw+=decoder.write(chunk);
  }
  raw+=decoder.end();
  const result=evaluateAcceptance(JSON.parse(raw));
  process.stdout.write(JSON.stringify(result)+'\n');
  process.exitCode=result.passed?0:1;
} catch {process.stdout.write(JSON.stringify({passed:false,reasons:['INVALID_INPUT']})+'\n');process.exitCode=2;}
