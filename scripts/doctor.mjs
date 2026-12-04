import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {ROOT} from '../src/paths.mjs';
import {modelHealth,python} from '../src/provider.mjs';
let playwrightAvailable=false;
try{await import('playwright-core');playwrightAvailable=true;}catch{}
const health=await modelHealth();
const available=async p=>fs.access(p).then(()=>true,()=>false);
const result={nodeVersion:process.versions.node,nodeSupported:Number(process.versions.node.split('.')[0])>=20,
  playwrightAvailable,browserBackend:process.env.WENXIU_BROWSER_BACKEND||'playwright',
  chromeDetected:process.platform==='win32'?await available(path.join(process.env.PROGRAMFILES||'C:/Program Files','Google/Chrome/Application/chrome.exe')):Boolean(spawnSync('which',['google-chrome']).stdout?.length),
  pythonAvailable:await available(python),...health,
  note:'诊断不发起模型调用；不输出密钥、模型接口或本机私有路径。'};
console.log(JSON.stringify(result,null,2));
process.exitCode=result.nodeSupported&&playwrightAvailable&&result.chromeDetected?0:1;
