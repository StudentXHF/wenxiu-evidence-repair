import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ROOT,RUNS,within} from './paths.mjs';
import {cases,createRun,listRuns,readRun,reconcileInterruptedRuns} from './engine.mjs';
import {modelHealth,modelBudgetHealth} from './provider.mjs';
import {readJsonBody} from './http-body.mjs';
import {createAdmissionGate} from './admission.mjs';
import {closeBrowserRuntime} from './browser-runtime.mjs';
const port=Number(process.env.WENXIU_PORT||38330);
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.json':'application/json; charset=utf-8','.svg':'image/svg+xml'};
let healthCache=null,healthAt=0;
const admitRun=createAdmissionGate();
function json(res,status,data){res.writeHead(status,{'content-type':mime['.json'],'cache-control':'no-store'});res.end(JSON.stringify(data));}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  try {
    if(!['127.0.0.1','localhost'].includes((req.headers.host||'').split(':')[0])) return json(res,403,{error:'Local access only'});
    const url=new URL(req.url,`http://127.0.0.1:${port}`);
    if(req.method==='POST') {
      if(req.headers.origin&&!['http://127.0.0.1:'+port,'http://localhost:'+port].includes(req.headers.origin)) return json(res,403,{error:'Origin not allowed'});
      if(!req.headers['content-type']?.startsWith('application/json')) return json(res,415,{error:'Expected application/json'});
      if(url.pathname==='/api/runs') {
        const input=await readJsonBody(req);
        const run=await admitRun(async()=>{
          if(input.mode==='model') {
            const health=await modelHealth();
            if(!health.modelConfigured||!health.jiuwenAvailable) throw Object.assign(new Error('请先完成 openJiuwen 和所选模型服务的配置。'),{statusCode:409});
            if(!health.budget.available) throw Object.assign(new Error('模型调用账本或额度配置不可用，请先检查本机配置。'),{statusCode:409});
            if(health.budget.exhausted) throw Object.assign(new Error(`累计 ${health.budget.limit} 次模型调用额度已用尽，未发起新调用。`),{statusCode:409});
          }
          if((await listRuns()).some(r=>['queued','running'].includes(r.status))) throw Object.assign(new Error('已有运行正在进行，请等待完成。'),{statusCode:409});
          return await createRun(input);
        });
        return json(res,202,{id:run.id});
      }
      return json(res,404,{error:'Not found'});
    }
    if(req.method!=='GET') return json(res,405,{error:'Method not allowed'});
    if(url.pathname==='/api/runtime') return json(res,200,{uptimeSeconds:Math.floor(process.uptime()),rssBytes:process.memoryUsage().rss,browserBackend:process.env.WENXIU_BROWSER_BACKEND||'mcp'});
    if(url.pathname==='/api/health') {
      if(!healthCache||Date.now()-healthAt>15000){healthCache=await modelHealth();healthAt=Date.now();}
      const budget=await modelBudgetHealth();
      return json(res,200,{name:'问修',...healthCache,budget,canGenerateRepair:healthCache.modelConfigured&&healthCache.jiuwenAvailable&&budget.available&&!budget.exhausted});
    }
    if(url.pathname==='/api/cases') return json(res,200,cases);
    if(url.pathname==='/api/runs') return json(res,200,await listRuns());
    const report=url.pathname.match(/^\/api\/runs\/([a-z0-9-]+)\/report\.(html|json)$/);
    if(report) {
      const filename=`report.${report[2]}`;
      const data=await fs.readFile(within(path.join(RUNS,report[1]),filename));
      res.setHeader('Content-Security-Policy',"default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      res.writeHead(200,{'content-type':mime['.'+report[2]],'cache-control':'no-store','content-disposition':`${report[2]==='json'?'attachment':'inline'}; filename="wenxiu-${report[1]}.${report[2]}"`});
      return res.end(data);
    }
    const artifact=url.pathname.match(/^\/api\/runs\/([a-z0-9-]+)\/artifacts\/([^/]+)$/);
    if(artifact) {const name=decodeURIComponent(artifact[2]);if(!/^[a-zA-Z0-9_.-]+\.png$/.test(name)) return json(res,404,{error:'Not found'});const data=await fs.readFile(within(path.join(RUNS,artifact[1],'artifacts'),name));res.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});return res.end(data);}
    const match=url.pathname.match(/^\/api\/runs\/([a-z0-9-]+)$/);
    if(match) return json(res,200,await readRun(match[1]));
    const name=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1));
    if(!['index.html','app.js','styles.css'].includes(name)) return json(res,404,{error:'Not found'});
    const data=await fs.readFile(within(path.join(ROOT,'public'),name));res.writeHead(200,{'content-type':mime[path.extname(name)],'cache-control':'no-store'});res.end(data);
  } catch(error){json(res,error.code==='ENOENT'?404:[400,409,413].includes(error.statusCode)?error.statusCode:400,{error:error.code==='ENOENT'?'Not found':error.message});}
});
await reconcileInterruptedRuns();
server.listen(port,'127.0.0.1',()=>console.log(`问修：http://127.0.0.1:${port}`));
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  server.close();
  void closeBrowserRuntime().finally(()=>process.exit(0));
});
