export const invalidBundleMessage='多文件候选格式无效，整组补丁未被接受。';

export function readCandidateBundle(value,editablePaths) {
  const fail=()=>{throw Object.assign(new Error(invalidBundleMessage),{code:'CANDIDATE_FORMAT_ERROR'});};
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='explanation,files'
    ||typeof value.explanation!=='string'||!value.explanation.trim()||value.explanation.length>8000
    ||!Array.isArray(value.files)||!value.files.length||value.files.length>editablePaths.length) fail();
  const seen=new Set();
  for(const file of value.files) {
    if(!file||typeof file!=='object'||Array.isArray(file)||Object.keys(file).sort().join(',')!=='content,path'
      ||typeof file.path!=='string'||!/^[a-z][a-z0-9-]*\.js$/.test(file.path)
      ||!editablePaths.includes(file.path)||seen.has(file.path)
      ||typeof file.content!=='string'||!file.content.trim()||file.content.length>100000||file.content.includes('\0')) fail();
    seen.add(file.path);
  }
  return value;
}
