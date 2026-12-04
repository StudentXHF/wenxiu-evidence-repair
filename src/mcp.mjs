// This bridge calls only the dedicated competition MCP. Chrome is CDP-attached
// and stays open when a client session is disposed. Mutations are never retried.
const endpoint='http://localhost:38225/mcp';
export async function browserCall(name,args) {
  let session;
  let nextId=0;
  async function request(method,params,notification=false) {
    const id=notification?undefined:++nextId;
    const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...(session?{'mcp-session-id':session}:{})},body:JSON.stringify({jsonrpc:'2.0',...(id?{id}:{}),method,params}),signal:AbortSignal.timeout(120000)});
    if(!response.ok) throw new Error(`Dedicated MCP returned HTTP ${response.status}`);
    session ||= response.headers.get('mcp-session-id');
    const raw=await response.text();
    if(!raw.trim()) return;
    const events=raw.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
    const result=events.length?events.find(event=>event.id===id):JSON.parse(raw);
    if(result?.error) throw new Error(result.error.message);
    return result?.result;
  }
  try {
    await request('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'wenxiu-evidence-runner',version:'0.1.0'}});
    await request('notifications/initialized',{},true);
    const result=await request('tools/call',{name,arguments:args});
    const text=(result?.content||[]).filter(block=>block.type==='text').map(block=>block.text).join('\n');
    if(result?.isError) throw new Error(text);
    return text;
  } finally {
    if(session) await fetch(endpoint,{method:'DELETE',headers:{'mcp-session-id':session},signal:AbortSignal.timeout(5000)}).catch(()=>{});
  }
}
