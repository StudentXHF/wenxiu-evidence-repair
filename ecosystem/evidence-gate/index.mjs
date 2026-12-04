/** Evaluates trusted host evidence; this is not a verifier for untrusted claims. */
export function evaluateAcceptance(input={}) {
  const {requiredChecks,publicResult,heldoutResult,integrity}=input&&typeof input==='object'?input:{};
  const reasons=[];
  if(!Array.isArray(requiredChecks)||!requiredChecks.length||requiredChecks.length>1000
    ||requiredChecks.some(n=>typeof n!=='string'||!n.trim())||new Set(requiredChecks).size!==requiredChecks.length)
    return {passed:false,reasons:['INVALID_CHECK_MANIFEST'],publicPassed:false,heldoutPassed:false,integrityPassed:false};
  function assess(result,phase,source) {
    if(!result||result.passed!==true||result.oracleSource!==source||!Array.isArray(result.checks)
      ||typeof result.oracleSha256!=='string'||! /^[a-f0-9]{64}$/i.test(result.oracleSha256)
      ||result.checks.length!==requiredChecks.length) {reasons.push(phase+'_INCOMPLETE_OR_FAILED');return false;}
    const names=new Set();
    for(const c of result.checks) {
      if(!c||!requiredChecks.includes(c.name)||names.has(c.name)||c.passed!==true||c.kind!=='pass'||c.screenshotError) {
        reasons.push(phase+'_INVALID_CHECK');return false;
      }
      names.add(c.name);
    }
    return true;
  }
  const publicPassed=assess(publicResult,'PUBLIC','frozen');
  const heldoutPassed=assess(heldoutResult,'HELDOUT','provided');
  const distinctDatasets=typeof publicResult?.oracleSha256==='string'&&typeof heldoutResult?.oracleSha256==='string'
    &&publicResult.oracleSha256.toLowerCase()!==heldoutResult.oracleSha256.toLowerCase();
  if(!distinctDatasets)reasons.push('DATASET_FINGERPRINTS_NOT_DISTINCT');
  const integrityPassed=integrity?.protectedFilesUnchanged===true&&Number.isInteger(integrity?.protectedFileCount)&&integrity.protectedFileCount>0;
  if(!integrityPassed)reasons.push('INTEGRITY_NOT_CONFIRMED');
  return {passed:publicPassed&&heldoutPassed&&integrityPassed&&distinctDatasets,reasons,publicPassed,heldoutPassed,integrityPassed};
}
