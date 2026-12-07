import {rename as replaceFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';

const transientLocks=new Set(['EPERM','EACCES','EBUSY']);

// Keep the previous complete snapshot readable while a filesystem filter
// briefly holds either path open on Windows.
export async function renameRunSnapshot(from,to,{rename=replaceFile,pause=sleep}={}) {
  for(let retry=0;;retry++) {
    try { await rename(from,to);return; }
    catch(error) {
      if(retry===4||!transientLocks.has(error.code)) throw error;
      await pause(25*2**retry);
    }
  }
}

// Do not publish a terminal result before its downloadable evidence exists.
export function publicRunRecord(record) {
  if(record.finalized===false&&['passed','failed','blocked'].includes(record.status)) return {...record,status:'running',reportUrl:null,jsonReportUrl:null};
  return record;
}

// Seal the new record before changing the live object read by the workbench.
export async function finalizeBundlePublication(record,fixtureUrl,{seal,persist}) {
  const completed={...record,fixtureUrl,workspacePublished:true,finalized:true};
  await seal(completed);
  await persist(completed);
  Object.assign(record,completed);
}
