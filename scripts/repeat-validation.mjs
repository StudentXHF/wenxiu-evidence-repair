import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ROOT} from '../src/paths.mjs';
const args=process.argv.slice(2),rounds=Number(args.find(x=>x.startsWith('--rounds='))?.slice(9)||3);
const interval=Number(args.find(x=>x.startsWith('--interval-minutes='))?.split('=')[1]||10)*60000;
if(!Number.isInteger(rounds)||rounds<1||rounds>10||!Number.isFinite(interval)||interval<0||interval>3600000)throw new Error('Invalid repeat settings');
const start=Date.now(),results=[];
const output=path.join(ROOT,'runs',`repeated-reference-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
for(let i=0;i<rounds;i++){
  const wait=start+i*interval-Date.now();if(wait>0)await new Promise(r=>setTimeout(r,wait));
  const startedAt=new Date().toISOString();
  const code=await new Promise((resolve,reject)=>{const p=spawn(process.execPath,['scripts/verify-reference.mjs'],{cwd:ROOT,stdio:'inherit',windowsHide:true});p.once('error',reject);p.once('exit',resolve);});
  results.push({round:i+1,startedAt,finishedAt:new Date().toISOString(),exitCode:code});
  await fs.writeFile(output,JSON.stringify({scope:'Reference/browser process reliability only; not new model success trials',targetRounds:rounds,completed:results.length===rounds,results},null,2));
  if(code!==0){process.exitCode=1;break;}
}
