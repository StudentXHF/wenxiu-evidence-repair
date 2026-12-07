import { createHmac, randomBytes } from 'node:crypto';

const comparisonKey=randomBytes(32);

export function normalizeRunStrategy({mode,strategy,comparisonId}) {
  if(mode!=='model') {
    if(strategy!==undefined||comparisonId!==undefined) throw new Error('修复策略和对照编号只适用于模型任务。');
    return {strategy:null,comparisonId:null,maxAttempts:1};
  }
  const selected=strategy===undefined?'feedback-loop':strategy;
  if(selected!=='single-pass'&&selected!=='feedback-loop') throw new Error('不支持的模型修复策略。');
  if(comparisonId!==undefined&&(typeof comparisonId!=='string'||!(/^[0-9a-f]{32}$/).test(comparisonId))) {
    throw new Error('对照编号必须是 32 位小写十六进制字符。');
  }
  return {strategy:selected,comparisonId:comparisonId??null,maxAttempts:selected==='single-pass'?1:3};
}

// The repair agent receives public observations only. A pair's hidden fixture
// uses a process-private key so callers cannot predict it from their ID.
export function selectRunDataset({caseId,comparisonId},generate) {
  return comparisonId
    ? generate(createHmac('sha256',comparisonKey).update(JSON.stringify([caseId,comparisonId])).digest('hex'))
    : generate();
}
