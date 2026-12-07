import {verify} from '../verification/verify.mjs';

let browserPromise;
let tail=Promise.resolve();
/** Dedicated, lazy, headless browser. No connection to a user's login profile. */
async function getBrowser() {
  if(!browserPromise) browserPromise=(async()=>{
    const {chromium}=await import('playwright-core');
    const browser=await chromium.launch({channel:'chrome',headless:true});
    browser.on('disconnected',()=>{browserPromise=null;});
    return browser;
  })().catch(error=>{browserPromise=null;throw error;});
  return browserPromise;
}
export function verifyInBrowser(options,runVerification=verify) {
  const operation=tail.catch(()=>{}).then(async()=>{
    const browser=await getBrowser();
    const context=await browser.newContext({viewport:{width:1440,height:1000}});
    try {return await runVerification({page:await context.newPage(),...options});}
    finally {await context.close();}
  });
  tail=operation;
  return operation;
}
export async function closeBrowserRuntime() {
  await tail.catch(()=>{});
  const browser=await browserPromise?.catch(()=>null);
  browserPromise=null;
  if(browser)await browser.close();
}
