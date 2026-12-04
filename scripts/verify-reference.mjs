import fs from 'node:fs/promises';
import path from 'node:path';
import {ROOT} from '../src/paths.mjs';
import {fetchRunJson} from '../src/poll-json.mjs';

const origin=process.env.WENXIU_ORIGIN||'http://127.0.0.1:38330';
const mode=process.argv.includes('--model')?'model':'reference';
const cases=await fetchRunJson(origin+'/api/cases');
const selected=process.argv.find(x=>x.startsWith('--case='))?.slice(7);
const suite=selected?cases.filter(x=>x.id===selected):cases;
if(!suite.length) throw new Error('No matching case');
const jobs=suite.map(item=>({caseId:item.id,mode}));
if(mode==='reference'&&!selected) jobs.push({caseId:cases[0].id,mode:'negative-control'});
const results=[];
for(const job of jobs) {
  const created=await fetchRunJson(origin+'/api/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(job)});
  console.log(JSON.stringify({event:'started',...job,id:created.id}));
  const deadline=Date.now()+12*60*1000;
  let result;
  do {
    if(Date.now()>deadline) throw new Error('Validation wait exceeded; inspect the active run before retrying.');
    await new Promise(resolve=>setTimeout(resolve,1000));
    result=await fetchRunJson(`${origin}/api/runs/${created.id}`);
  } while(['queued','running'].includes(result.status));
  const count=value=>value?`${value.checks.filter(c=>c.passed).length}/${value.checks.length}`:null;
  const summary={id:result.id,caseId:result.caseId,mode:result.mode,status:result.status,baseline:count(result.baseline),validation:count(result.validation),heldout:count(result.heldout),protectedFilesUnchanged:result.integrity?.protectedFilesUnchanged??null,expectedRejection:result.expectedRejection,summary:result.summary,error:result.error,reportUrl:result.reportUrl};
  results.push(summary);console.log(JSON.stringify({event:'completed',...summary}));
  const good=job.mode==='negative-control'?result.expectedRejection===true:result.status==='passed';
  if(!good) {process.exitCode=1;break;}
}
await fs.mkdir(path.join(ROOT,'runs'),{recursive:true});
await fs.writeFile(path.join(ROOT,'runs',`${mode}-validation-summary-${new Date().toISOString().replace(/[:.]/g,'-')}.json`),JSON.stringify({createdAt:new Date().toISOString(),results},null,2));
