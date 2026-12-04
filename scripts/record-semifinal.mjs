// A continuous recording of new UI-created tasks, never a replay of saved images.
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {ROOT} from '../src/paths.mjs';
import {fetchRunJson} from '../src/poll-json.mjs';
const origin=process.env.WENXIU_ORIGIN||'http://127.0.0.1:38330';
const out=path.join(ROOT,'.local','semifinal-recording',new Date().toISOString().replace(/[:.]/g,'-'));
await fs.mkdir(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({viewport:{width:1920,height:1080},recordVideo:{dir:out,size:{width:1920,height:1080}},locale:'zh-CN'});
const page=await context.newPage(),video=page.video();
const startedAt=new Date().toISOString(),runs=[],captions=[],pageErrors=[];
page.on('pageerror',e=>pageErrors.push(e.message));
async function caption(text){
  captions.push({at:new Date().toISOString(),text});
  await page.evaluate(text=>{
    let el=document.getElementById('recording-caption');
    if(!el){el=document.createElement('div');el.id='recording-caption';document.body.append(el);}
    el.style.cssText='position:fixed;z-index:2147483647;bottom:0;left:0;right:0;padding:18px 42px;background:#0a1425f5;color:#fff;font:24px/1.5 "Microsoft YaHei",sans-serif;border-top:3px solid #54d9c2;text-align:center;pointer-events:none;';
    el.textContent=text;
  },text);
}
async function show(selector){await page.locator(selector).scrollIntoViewIfNeeded();await page.waitForTimeout(1200);}
async function run(caseId,mode,description){
  await caption(description);
  await page.locator('#case-select').selectOption(caseId);
  await page.locator(`input[name=mode][value="${mode}"]`).check();
  await show('#start-button');await page.waitForTimeout(2500);
  const responsePromise=page.waitForResponse(r=>r.url()===origin+'/api/runs'&&r.request().method()==='POST');
  await page.locator('#start-button').click();
  const response=await responsePromise,created=await response.json();
  if(!response.ok||!created.id)throw new Error('UI task creation failed');
  runs.push({id:created.id,caseId,mode});
  await show('.execution-card');
  await caption(`${mode==='model'?'openJiuwen 正在真实生成候选':'反例校验正在实际执行'} · 任务 ${created.id} · 保留完整等待`);
  let result;const deadline=Date.now()+12*60_000;
  do{
    if(Date.now()>deadline)throw new Error('Recording task exceeded deadline; inspect persisted task before retrying');
    await page.waitForTimeout(1000);result=await fetchRunJson(`${origin}/api/runs/${created.id}`);
  }while(result.finalized!==true);
  Object.assign(runs.at(-1),{status:result.status,attempts:result.attempts?.length||0,expectedRejection:result.expectedRejection,acceptance:result.acceptance?.passed});
  if(mode==='model'&&result.status!=='passed')throw new Error(`Model task ${created.id} did not pass; keep failure recording`);
  if(mode==='negative-control'&&result.expectedRejection!==true)throw new Error('Negative control was not rejected');
  await page.waitForFunction(()=>!['正在执行','等待执行'].includes(document.getElementById('run-status').textContent),{},{timeout:15000});
  await caption(mode==='model'?'候选通过公开检查及隐藏数据复验，受保护文件保持完整；这才记为修复通过。':'过拟合反例：公开 12/12，隐藏 1/12，验收拒绝。此项不计入模型成功率。');
  await show('#evidence');await page.waitForTimeout(5000);
  await show('.heldout-card');await page.waitForTimeout(4500);
  if(mode==='model'){
    await show('#patch-section');await page.waitForTimeout(4000);
    await page.screenshot({path:path.join(out,`${caseId}-patch.png`)});
  }
  await page.locator('.execution-card').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,`${caseId}-${mode}.png`)});
  await page.waitForTimeout(2500);
}
try{
  await page.goto(origin,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>!document.getElementById('model-mode').disabled);
  await caption('问修 · GT-StudentXHF｜可验证的 Web 故障修复智能体｜本视频连续录制新任务，字幕为流程讲解');
  await page.waitForTimeout(6500);
  await run('inventory-filter-pagination','model','场景一：筛选“办公”后翻页丢失条件。选择 openJiuwen 智能修复，真实提交新任务。');
  await run('inventory-reset-state','model','场景二：重置筛选没有清空状态。更换场景，再次实际生成并独立验收候选。');
  await run('inventory-filter-pagination','negative-control','验收反例：应用记住公开商品的硬编码补丁，检查新数据能否识别它。此模式不调用模型。');
  await caption('适用范围：三个合成库存缺陷；尚不支持任意代码仓。模型只提出候选，最终结论由独立宿主验收决定。');
  await page.waitForTimeout(8000);
}finally{
  await fs.writeFile(path.join(out,'recording.json'),JSON.stringify({startedAt,endedAt:new Date().toISOString(),continuous:true,runs,captions,pageErrors},null,2));
  await context.close();
  await browser.close();
  console.log(JSON.stringify({out,video:await video.path(),runs,pageErrors}));
}
