import fs from 'node:fs/promises';
import path from 'node:path';
import {ROOT} from '../src/paths.mjs';
import {spawn} from 'node:child_process';
const origin=process.env.WENXIU_ORIGIN||'http://127.0.0.1:38330';
const minutes=Number(process.argv.find(x=>x.startsWith('--minutes='))?.slice(10)||30);
if(!Number.isFinite(minutes)||minutes<=0||minutes>120)throw new Error('minutes must be 0..120');
// Keep only the system awake during this bounded test. Explicit user sleep can
// still interrupt it and will fail the sampling-gap check. The helper restores
// the thread state when stdin closes or its parent exits.
let awakeHelper;
if(process.platform==='win32'){
  const script="Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class WenxiuAwake { [DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags); }'; [void][WenxiuAwake]::SetThreadExecutionState(2147483649); [void][Console]::ReadLine(); [void][WenxiuAwake]::SetThreadExecutionState(2147483648)";
  awakeHelper=spawn('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{stdio:['pipe','ignore','ignore'],windowsHide:true});
  awakeHelper.on('error',()=>{});
  process.once('exit',()=>{try{awakeHelper.kill();}catch{}});
}
const start=Date.now(),deadline=start+minutes*60_000;
const samples=[],errors=[];
const file=path.join(ROOT,'runs',`soak-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
await fs.mkdir(path.dirname(file),{recursive:true});
async function save(done=false){
  const times=samples.map(s=>Date.parse(s.at));
  const gaps=times.slice(1).map((t,i)=>(t-times[i])/1000);
  const maxGapSeconds=Math.max(0,...gaps,done&&times.length?(Date.now()-times.at(-1))/1000:0);
  const coverageSeconds=times.length>1?(times.at(-1)-times[0])/1000:0;
  const observationComplete=done&&samples.length>=2&&coverageSeconds>=minutes*60-15&&maxGapSeconds<=30;
  await fs.writeFile(file,JSON.stringify({startedAt:new Date(start).toISOString(),elapsedSeconds:(Date.now()-start)/1000,targetMinutes:minutes,completed:done,observationComplete,passed:observationComplete&&errors.length===0,coverageSeconds,maxGapSeconds,sampleCount:samples.length,errors,samples,scope:'HTTP endpoints during independent browser/model suites; no claim of model success from health checks'},null,2));
}
while(Date.now()<deadline){
  const t=Date.now();
  try{
    for(const route of ['/','/api/cases','/api/runs','/api/runtime']){
      const r=await fetch(origin+route,{signal:AbortSignal.timeout(15000)});
      if(!r.ok)throw new Error('HTTP '+r.status+' '+route);
      if(route==='/api/cases'){if((await r.json()).length!==3)throw new Error('Invalid catalogue');}
      else if(route==='/api/runtime'){const state=await r.json();samples.push({at:new Date().toISOString(),latencyMs:Date.now()-t,...state});}
      else await r.arrayBuffer();
    }
  }catch(e){errors.push({at:new Date().toISOString(),error:String(e.message).slice(0,200)});}
  await save();
  await new Promise(r=>setTimeout(r,Math.min(10000,Math.max(0,deadline-Date.now()))));
}
await save(true);
awakeHelper?.stdin.end('\n');
const final=JSON.parse(await fs.readFile(file,'utf8'));
console.log(JSON.stringify({file,passed:final.passed,samples:samples.length,elapsedSeconds:final.elapsedSeconds,coverageSeconds:final.coverageSeconds,maxGapSeconds:final.maxGapSeconds}));
process.exitCode=final.passed?0:1;
