/** Evaluates trusted host evidence; this is not a verifier for untrusted claims. */
export function evaluateAcceptance(input={}) {
  const {requiredChecks,heldoutRequiredChecks=requiredChecks,publicResult,heldoutResult,integrity}=input&&typeof input==='object'?input:{};
  const reasons=[];
  const validManifest=checks=>Array.isArray(checks)&&checks.length>0&&checks.length<=1000
    &&checks.every(name=>typeof name==='string'&&name.trim())&&new Set(checks).size===checks.length;
  if(!validManifest(requiredChecks)||!validManifest(heldoutRequiredChecks))
    return {passed:false,reasons:['INVALID_CHECK_MANIFEST'],publicPassed:false,heldoutPassed:false,integrityPassed:false};
  function assess(result,phase,source,manifest) {
    if(!result||result.passed!==true||result.oracleSource!==source||!Array.isArray(result.checks)
      ||typeof result.oracleSha256!=='string'||! /^[a-f0-9]{64}$/i.test(result.oracleSha256)
      ||result.checks.length!==manifest.length) {reasons.push(phase+'_INCOMPLETE_OR_FAILED');return false;}
    const names=new Set();
    const expected=new Set(manifest);
    for(const c of result.checks) {
      if(!c||!expected.has(c.name)||names.has(c.name)||c.passed!==true||c.kind!=='pass'||c.screenshotError) {
        reasons.push(phase+'_INVALID_CHECK');return false;
      }
      names.add(c.name);
    }
    return true;
  }
  const publicPassed=assess(publicResult,'PUBLIC','frozen',requiredChecks);
  const heldoutPassed=assess(heldoutResult,'HELDOUT','provided',heldoutRequiredChecks);
  const distinctDatasets=typeof publicResult?.oracleSha256==='string'&&typeof heldoutResult?.oracleSha256==='string'
    &&publicResult.oracleSha256.toLowerCase()!==heldoutResult.oracleSha256.toLowerCase();
  if(!distinctDatasets)reasons.push('DATASET_FINGERPRINTS_NOT_DISTINCT');
  const integrityPassed=integrity?.protectedFilesUnchanged===true&&Number.isInteger(integrity?.protectedFileCount)&&integrity.protectedFileCount>0;
  if(!integrityPassed)reasons.push('INTEGRITY_NOT_CONFIRMED');
  return {passed:publicPassed&&heldoutPassed&&integrityPassed&&distinctDatasets,reasons,publicPassed,heldoutPassed,integrityPassed};
}
