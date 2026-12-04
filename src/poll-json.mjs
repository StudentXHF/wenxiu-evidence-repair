/** Only GET polling can retry. A failed mutation is returned to the caller. */
export async function fetchRunJson(url,{fetchImpl=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),method='GET',...options}={}) {
  const attempts=method==='GET'?3:1;
  for(let n=1;n<=attempts;n++) {
    let response;
    try {response=await fetchImpl(url,{...options,method,signal:AbortSignal.timeout(15000)});}
    catch(error){if(n===attempts)throw error;await wait(500*n);continue;}
    if(method==='GET'&&[429,502,503,504].includes(response.status)&&n<attempts){await response.arrayBuffer().catch(()=>{});await wait(500*n);continue;}
    let body;
    try{body=await response.json();}
    catch(error){if(method!=='GET'||n===attempts||error instanceof SyntaxError)throw error;await wait(500*n);continue;}
    if(!response.ok)throw new Error(typeof body?.error==='string'?body.error:`HTTP ${response.status}`);
    return body;
  }
}
