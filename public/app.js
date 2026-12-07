'use strict';

const $ = (id) => document.getElementById(id);
const labels = { queued: '等待执行', running: '正在执行', passed: '验证通过', failed: '执行失败', blocked: '执行受阻', pending: '等待执行', skipped: '已跳过', completed: '已完成', success: '已完成' };
const state = { healthy: false, modelReady: false, modelUnavailableReason: '模型调用条件尚未确认。', cases: [], caseDrafts: new Map(), currentCaseId: null, currentId: null, run: null, poll: null, starting: false, requestSequence: 0 };
const screenshotNames = { 'office-page-2': '办公分类 · 第二页', 'reset-all': '重置筛选 · 全部商品', 'category-switch': '切换分类 · 回到第一页' };

async function api(path, options) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) } });
  let data;
  try { data = await response.json(); } catch { throw new Error(`服务返回了无法解析的响应（${response.status}）。`); }
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : data.message || `请求失败（${response.status}）。`);
  return data;
}

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined && content !== null) element.textContent = String(content);
  return element;
}

function safeUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

function showNotice(message) { $('notice').textContent = message || ''; $('notice').hidden = !message; }
function active(run) { return run && ['queued', 'running'].includes(run.status); }
function modeLabel(mode) { return mode === 'model' ? 'openJiuwen 智能修复' : mode === 'negative-control' ? '过拟合反例 · 0 模型调用' : '流程验证 · 参考补丁'; }
function expectedRejection(run) { return run.mode === 'negative-control' && run.status === 'failed' && run.expectedRejection === true; }
function runStatusLabel(run) { return expectedRejection(run) ? '验收成功拒绝' : run.mode === 'negative-control' && run.status === 'passed' ? '反例未被拒绝' : labels[run.status] || run.status || '状态未知'; }
function runStatusTone(run) { return expectedRejection(run) ? 'rejected' : run.mode === 'negative-control' && run.status === 'passed' ? 'failed' : normalizeStatus(run.status); }
function caseTitle(run) { return run.caseTitle || state.cases.find((item) => item.id === run.caseId)?.title || '验证场景'; }
function normalizeStatus(status) { return ['completed', 'success', 'done'].includes(status) ? 'passed' : status || 'pending'; }
function screenshotLabel(name) {
  const raw = typeof name === 'string' ? name.replace(/\.png$/i, '') : '';
  const key = Object.keys(screenshotNames).find((item) => raw === item || raw.endsWith(`-${item}`));
  return key ? screenshotNames[key] : raw || '浏览器截图';
}
function prettyTime(value) {
  if (!value) return '时间待记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

function updateStartButton() {
  const button = $('start-button');
  const running = active(state.run);
  const mode = document.querySelector('input[name="mode"]:checked').value;
  button.disabled = !state.healthy || !state.cases.length || state.starting || running || (mode === 'model' && !state.modelReady);
  button.querySelector('span').textContent = state.starting ? '正在创建任务…' : running ? '任务执行中…' : mode === 'model' ? '开始智能修复' : mode === 'negative-control' ? '验证过拟合反例' : '开始验证';
}

function updateMode() {
  const mode = document.querySelector('input[name="mode"]:checked').value;
  $('strategy-field').hidden = mode !== 'model';
  $('mode-note').textContent = mode === 'model' ? '仅使用已确认免费的服务、本地模型或教研室提供的接口，由 openJiuwen 生成候选补丁；实际结果由独立验收决定。' : mode === 'negative-control' ? '故意应用记住公开数据的过拟合补丁：预期公开检查通过，隐藏新数据复验失败，从而验证验收能否识别投机补丁。全程不调用模型。' : '当前模式用于验证复现、补丁应用与回归流程；参考补丁不是模型自主生成的结果。';
  updateStartButton();
}

function modelAvailability(data) {
  const budget=data.budget;
  const verifiedBudget=budget?.available===true&&Number.isSafeInteger(budget.used)&&budget.used>=0&&Number.isSafeInteger(budget.limit)&&budget.limit>0&&Number.isSafeInteger(budget.remaining)&&budget.remaining>=0;
  const exhausted=verifiedBudget&&(budget.exhausted===true||budget.remaining===0);
  const costAllowed=['free','local','provided'].includes(data.costMode);
  const configured=Boolean(data.modelConfigured&&data.jiuwenAvailable&&costAllowed);
  const ready=configured&&verifiedBudget&&!exhausted&&data.canGenerateRepair===true;
  let hint;
  if(!verifiedBudget)hint=budget?.error==='MODEL_ATTEMPT_LIMIT_INVALID'?'本机调用额度配置无效，模型调用已停用':'暂时无法确认本机调用额度，模型调用已停用';
  else if(exhausted)hint='本机调用次数已用尽，可查看已有证据';
  else if(!costAllowed)hint='待接入已确认免费的服务、本地或教研室模型';
  else if(!data.jiuwenAvailable)hint='需安装 openJiuwen 运行环境';
  else if(!data.modelConfigured)hint='所选免费、本地或教研室模型配置尚未完成';
  else if(!ready)hint='模型调用暂不可用，请刷新服务状态';
  else hint=data.costMode==='provided'?'教研室提供 · 无需购买Token':`${data.costMode==='local'?'本地模型已配置':'免费模型服务已确认'} · openJiuwen 可用`;
  return {ready,hint,budgetText:verifiedBudget?`本机调用额度：已预留 ${budget.used} / ${budget.limit} 次，剩余 ${budget.remaining} 次。`:'本机调用额度尚未确认，参考流程与反例校验仍可使用。',budgetTone:exhausted?'exhausted':verifiedBudget?'available':'unavailable'};
}

async function loadHealth() {
  try {
    const data = await api('/api/health');
    state.healthy = true;
    const status = $('connection-status');
    status.className = 'connection-status connected';
    status.replaceChildren(node('span', 'dot'), document.createTextNode('本地服务已连接'));
    const availability=modelAvailability(data);
    state.modelReady=availability.ready;
    state.modelUnavailableReason=availability.hint;
    $('model-mode').disabled=!availability.ready;
    $('model-hint').textContent=availability.hint;
    $('model-budget').textContent=availability.budgetText;
    $('model-budget').className=`model-budget ${availability.budgetTone}`;
    if (!availability.ready && $('model-mode').checked) document.querySelector('input[value="reference"]').checked = true;
  } catch (error) {
    state.healthy = false;
    state.modelReady = false;
    state.modelUnavailableReason = '本地服务未连接，无法确认模型调用条件。';
    $('connection-status').className = 'connection-status disconnected';
    $('connection-status').replaceChildren(node('span', 'dot'), document.createTextNode('本地服务连接失败'));
    $('model-mode').disabled = true;
    $('model-hint').textContent = '服务连接后检查模型状态';
    $('model-budget').textContent = '本机调用额度尚未确认。';
    $('model-budget').className = 'model-budget unavailable';
    showNotice(error.message);
  }
  updateMode();
}

async function loadCases() {
  const data = await api('/api/cases');
  if (!Array.isArray(data)) throw new Error('验证场景列表格式不正确。');
  state.cases = data;
  const select = $('case-select');
  select.replaceChildren();
  if (!data.length) select.append(node('option', '', '暂无可用验证场景'));
  for (const item of data) {
    const option = node('option', '', item.title || item.id);
    option.value = item.id;
    select.append(option);
  }
  select.disabled = !data.length;
  updateCase();
  updateStartButton();
}

function updateCase() {
  if (state.currentCaseId) state.caseDrafts.set(state.currentCaseId, $('description').value);
  const selected = state.cases.find((item) => item.id === $('case-select').value);
  $('case-description').textContent = selected?.description || '每个场景包含可复现的应用与独立验收检查。';
  if (selected) {
    $('description').value = state.caseDrafts.get(selected.id) ?? selected.description ?? '';
    state.currentCaseId = selected.id;
  }
  const negative = $('negative-mode');
  negative.disabled = selected?.supportsNegativeControl === false;
  $('negative-hint').textContent = negative.disabled ? '此场景可运行流程验证和模型修复' : '应用记住公开数据的补丁，检查隐藏验收能否识别';
  if (negative.disabled && negative.checked) document.querySelector('input[value="reference"]').checked = true;
  updateMode();
}

async function loadHistory() {
  const data = await api('/api/runs');
  if (!Array.isArray(data)) throw new Error('运行记录格式不正确。');
  const list = $('history-list');
  list.replaceChildren();
  if (!data.length) {
    list.append(node('p', 'sidebar-empty', '尚无运行记录。从一个真实问题开始。'));
    return;
  }
  for (const run of data.slice(0, 30)) {
    const button = node('button', `history-item${run.id === state.currentId ? ' selected' : ''}`);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(run.id === state.currentId));
    button.dataset.runId = run.id;
    button.title = typeof run.summary === 'string' ? run.summary : run.id;
    button.append(node('span', `history-dot ${runStatusTone(run)}`));
    const text = node('span');
    text.append(node('strong', '', caseTitle(run)), node('span', 'history-detail', `${modeLabel(run.mode)} · ${runStatusLabel(run)}`), node('small', '', prettyTime(run.startedAt)));
    button.append(text);
    button.addEventListener('click', () => selectRun(run.id));
    list.append(button);
  }
}

function renderSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) steps = [
    { title: '浏览器复现', detail: '记录修复前的真实行为与失败检查。', status: 'pending' },
    { title: '分析与修复', detail: '根据执行方式生成或应用补丁。', status: 'pending' },
    { title: '独立回归验证', detail: '使用受保护的检查验证业务行为。', status: 'pending' },
    { title: '交付验证证据', detail: '汇总检查结果、截图与代码差异。', status: 'pending' }
  ];
  const list = $('step-list');
  list.replaceChildren();
  steps.forEach((step, index) => {
    const status = normalizeStatus(step.status);
    const item = node('li', `step ${status}`);
    const marker = node('span', `step-marker${status === 'running' ? ' busy' : ''}`, status === 'passed' ? '✓' : status === 'skipped' ? '—' : ['failed', 'blocked'].includes(status) ? '!' : index + 1);
    marker.setAttribute('aria-label', labels[status] || '等待执行');
    item.append(marker);
    const text = node('div');
    const detail=status==='skipped'&&step.detail?`已跳过：${step.detail}`:step.detail||labels[status]||'等待执行';
    text.append(node('h3', '', step.title || step.id || `步骤 ${index + 1}`), node('p', '', detail));
    item.append(text);
    list.append(item);
  });
}

function renderEvidence(prefix, evidence) {
  const checks = $(`${prefix}-checks`);
  const screenshots = $(`${prefix}-screenshots`);
  const count = $(`${prefix}-count`);
  checks.replaceChildren();
  screenshots.replaceChildren();
  count.className = 'check-count';
  if (!evidence) {
    count.textContent = prefix === 'baseline' ? '等待复现' : prefix === 'heldout' ? '等待复验' : '等待验证';
    checks.append(node('p', 'empty-copy', prefix === 'heldout' ? '尚未执行隐藏数据复验。' : '尚未执行。实际检查结果将在这里显示。'));
    return;
  }
  const items = Array.isArray(evidence.checks) ? evidence.checks : [];
  const passed = items.filter((item) => item.passed === true).length;
  count.textContent = items.length ? `${passed} / ${items.length} 项通过` : '暂无检查结果';
  if (items.length) count.classList.add(evidence.passed === true ? 'passed' : 'failed');
  if (!items.length) checks.append(node('p', 'empty-copy', '当前记录未包含检查明细。'));
  for (const check of items) {
    const row = node('div', `check-row ${check.passed === true ? 'passed' : 'failed'}`);
    const marker = node('span', 'check-marker', check.passed === true ? '✓' : '×');
    marker.setAttribute('aria-label', check.passed === true ? '通过' : '未通过');
    const text = node('div');
    text.append(node('div', 'check-name', check.name), node('div', 'check-detail', check.detail));
    if (Array.isArray(check.observedRequests) && check.observedRequests.length) {
      const trace = node('details','attempt-details');
      trace.append(node('summary','','查看响应顺序'));
      trace.append(node('pre','attempt-diff',check.observedRequests.map(entry=>entry.status+' '+entry.requestPath).join('\n')));
      text.append(trace);
    }
    row.append(marker, text);
    checks.append(row);
  }
  for (const screenshot of Array.isArray(evidence.screenshots) ? evidence.screenshots : []) {
    const url = safeUrl(screenshot.url);
    if (!url) continue;
    const link = node('a', 'screenshot');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const img = node('img');
    img.src = url;
    const caption = screenshotLabel(screenshot.name);
    img.alt = `${prefix === 'baseline' ? '原始应用' : prefix === 'heldout' ? '隐藏数据复验' : '补丁应用后'}：${caption}`;
    img.loading = 'lazy';
    link.append(img, node('span', '', `${caption} ↗`));
    screenshots.append(link);
  }
}

function renderPatch(patch, mode) {
  $('patch-origin').textContent = patch ? mode === 'model' ? 'MODEL PATCH' : mode === 'negative-control' ? 'OVERFIT CONTROL' : 'REFERENCE PATCH' : 'DIFF';
  $('patch-explanation').textContent = patch?.explanation || (patch ? '本次运行产生的代码差异。' : '补丁产生后，展示本次修改及其说明。');
  const code = $('patch-code');
  code.replaceChildren();
  const hasDiff = typeof patch?.diff === 'string' && patch.diff.trim().length > 0;
  code.hidden = !hasDiff;
  $('patch-empty').hidden = hasDiff;
  if (!hasDiff) return;
  for (const line of patch.diff.split('\n')) {
    const type = line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('---') || line.startsWith('+++') ? 'meta' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '';
    code.append(node('span', `diff-line ${type}`, line || ' '));
  }
}

function attemptOutcome(attempt) {
  const checks=Array.isArray(attempt.validation?.checks)?attempt.validation.checks:[];
  const publicPassed=attempt.status==='passed'&&attempt.syntax?.passed===true&&attempt.validation?.passed===true&&checks.length>0&&checks.every(check=>check.passed===true);
  if(publicPassed)return {label:'公开验收通过',tone:'passed'};
  if(attempt.syntax?.checked===false)return {label:'未生成有效候选',tone:'failed'};
  if(attempt.syntax?.passed===false)return {label:'语法检查未通过',tone:'failed'};
  if(attempt.validation)return {label:'公开验收未通过',tone:'failed'};
  return {label:attempt.status==='error'?'该轮中断':'尚无公开验收结果',tone:'neutral'};
}

function renderAttempts(run) {
  const section=$('attempts-section');
  section.hidden=run.mode!=='model';
  const list=$('attempts-list');
  list.replaceChildren();
  if(section.hidden)return;
  const attempts=Array.isArray(run.attempts)?run.attempts:[];
  $('attempts-count').textContent=attempts.length?`${attempts.length} 轮已记录`:'尚无轮次';
  if(!attempts.length){list.append(node('p','empty-copy',active(run)?'每轮完成后记录实际结果，当前执行进度见上方步骤。':'此记录没有逐轮明细；不根据最终汇总补写任何轮次。'));return;}
  for(const raw of attempts){
    const attempt=raw&&typeof raw==='object'?raw:{};
    const outcome=attemptOutcome(attempt);
    const card=node('article','attempt-card');
    const heading=node('div','attempt-heading');
    heading.append(node('h3','',`第 ${Number.isSafeInteger(attempt.number)?attempt.number:'未编号'} 轮`),node('span',`status-badge ${outcome.tone}`,outcome.label));
    card.append(heading);
    const checks=Array.isArray(attempt.validation?.checks)?attempt.validation.checks:[];
    const syntax=attempt.syntax?.checked===false?'语法未执行':attempt.syntax?.passed===true?'语法检查通过':attempt.syntax?.passed===false?'语法检查未通过':'语法待记录';
    const duration=Number.isFinite(attempt.durationMs)&&attempt.durationMs>=0?` · ${(attempt.durationMs/1000).toFixed(1)} 秒`:'';
    card.append(node('p','attempt-meta',`${syntax} · ${checks.length?`公开检查 ${checks.filter(check=>check.passed===true).length} / ${checks.length} 项通过`:'尚无公开检查'}${duration}`));
    card.append(node('p','attempt-explanation',attempt.patch?.explanation||'本轮没有可展示的修复说明。'));
    const errors=[attempt.syntax?.error,attempt.error].filter(value=>typeof value==='string'&&value);
    for(const error of new Set(errors))card.append(node('p','attempt-error',error));
    if(checks.length){
      const details=node('details','attempt-details');
      details.append(node('summary','','查看本轮公开检查'));
      for(const check of checks){const row=node('div',`check-row ${check.passed===true?'passed':'failed'}`);const text=node('div');text.append(node('div','check-name',check.name),node('div','check-detail',check.detail));row.append(node('span','check-marker',check.passed===true?'✓':'×'),text);details.append(row);}
      card.append(details);
    }
    if(typeof attempt.patch?.diff==='string'&&attempt.patch.diff){const details=node('details','attempt-details');details.append(node('summary','','查看本轮代码差异'),node('pre','attempt-diff',attempt.patch.diff));card.append(details);}
    const screenshots=node('div','screenshots attempt-screenshots');
    for(const shot of Array.isArray(attempt.validation?.screenshots)?attempt.validation.screenshots:[]){
      const url=safeUrl(shot.url);
      if(!url)continue;
      const parsed=new URL(url);
      if(parsed.origin!==location.origin||!parsed.pathname.startsWith(`/api/runs/${encodeURIComponent(run.id)}/artifacts/`))continue;
      const link=node('a','screenshot');link.href=url;link.target='_blank';link.rel='noopener noreferrer';
      const img=node('img');img.src=url;img.alt=`第 ${attempt.number} 轮公开验收：${screenshotLabel(shot.name)}`;img.loading='lazy';
      link.append(img,node('span','',`${screenshotLabel(shot.name)} ↗`));screenshots.append(link);
    }
    card.append(screenshots);list.append(card);
  }
}

function renderReports(run) {
  const completed = ['passed', 'failed', 'blocked'].includes(run.status);
  const links = [
    { id: 'html-report-link', value: run.reportUrl, extension: 'html' },
    { id: 'json-report-link', value: run.jsonReportUrl, extension: 'json' }
  ];
  let visible = false;
  for (const item of links) {
    const link = $(item.id);
    const url = safeUrl(item.value);
    const parsed = url ? new URL(url) : null;
    const available = Boolean(completed && parsed && parsed.origin === location.origin && parsed.pathname === `/api/runs/${encodeURIComponent(run.id)}/report.${item.extension}`);
    link.hidden = !available;
    if (available) {
      link.href = url;
      if (item.extension === 'json') link.download = `wenxiu-${run.id}.json`;
      visible = true;
    } else link.removeAttribute('href');
  }
  $('report-actions').hidden = !visible;
}

function renderRun(run) {
  state.run = run;
  $('run-status').textContent = runStatusLabel(run);
  $('run-status').className = `status-badge ${runStatusTone(run)}${active(run) ? ' busy' : ''}`;
  $('run-id').textContent = run.id || '—';
  $('run-case-title').textContent = caseTitle(run);
  const strategy = run.strategy === 'single-pass' ? ' · 单轮修复' : run.strategy === 'feedback-loop' ? ' · 反馈修复' : '';
  $('run-mode-label').textContent = `${modeLabel(run.mode)}${strategy} · ${prettyTime(run.startedAt)}`;
  $('run-summary').textContent = expectedRejection(run) ? '反例已拒绝：过拟合补丁通过公开数据检查，但未通过隐藏新数据复验。验收成功识别了投机补丁；本次不调用模型，未判为修复通过。' : run.mode === 'negative-control' && run.status === 'passed' ? '反例未被拒绝：当前验收未能识别这个记住公开数据的补丁，需要检查验收覆盖。该结果不能作为修复成功证据。' : typeof run.summary === 'string' && run.summary ? run.summary : active(run) ? '任务正在执行，检查结果与验证证据将持续更新。' : '本次运行尚未提供结论。';
  $('run-error').textContent = typeof run.error === 'string' ? run.error : run.error ? JSON.stringify(run.error) : '';
  $('run-error').hidden = !run.error;
  renderSteps(run.steps);
  renderAttempts(run);
  renderEvidence('baseline', run.baseline);
  renderEvidence('validation', run.validation);
  renderEvidence('heldout', run.heldout);
  const heldoutStep=Array.isArray(run.steps)?run.steps.find(step=>step.id==='heldout'):null;
  if(!run.heldout&&heldoutStep?.status==='skipped'){
    $('heldout-count').textContent='已跳过';
    $('heldout-checks').replaceChildren(node('p','empty-copy',heldoutStep.detail||'公开验收尚未通过，本次未运行隐藏数据复验。'));
  }
  $('heldout-note').textContent = run.mode === 'negative-control' ? '使用隐藏新数据检查记住公开数据的过拟合补丁。公开验收通过、隐藏复验发生真实业务断言失败且文件完整性通过时，才判定反例被成功拒绝。' : run.mode === 'model' ? '针对本次模型候选补丁的额外数据检查，独立于上方基础验收；仅以实际执行结果判断。' : '参考补丁的额外数据复验，独立于上方基础验收；不代表模型自动修复结果。';
  renderPatch(run.patch, run.mode);
  renderReports(run);
  const integrity = $('integrity-badge');
  const intact = run.integrity?.protectedFilesUnchanged;
  integrity.className = `integrity-badge ${intact === true ? 'verified' : intact === false ? 'unverified' : 'neutral'}`;
  integrity.querySelector('span').textContent = intact === true ? '受保护的测试文件未改动' : intact === false ? '测试完整性检查未通过' : '测试完整性待验证';
  const fixtureUrl = safeUrl(run.fixtureUrl);
  $('fixture-link').hidden = !fixtureUrl;
  if (fixtureUrl) $('fixture-link').href = fixtureUrl;
  else $('fixture-link').removeAttribute('href');
  for (const item of document.querySelectorAll('.history-item')) {
    item.classList.toggle('selected', item.dataset.runId === run.id);
    item.setAttribute('aria-pressed', String(item.dataset.runId === run.id));
  }
  updateStartButton();
}

async function refreshRun(id, sequence) {
  try {
    const run = await api(`/api/runs/${encodeURIComponent(id)}`);
    if (sequence !== state.requestSequence || id !== state.currentId) return;
    renderRun(run);
    if (active(run)) state.poll = setTimeout(() => refreshRun(id, sequence), 1500);
    else await Promise.all([loadHistory(),loadHealth()]);
  } catch (error) {
    if (sequence !== state.requestSequence) return;
    showNotice(`无法更新运行状态：${error.message} 将稍后重试。`);
    state.poll = setTimeout(() => refreshRun(id, sequence), 4000);
  }
}

function selectRun(id) {
  clearTimeout(state.poll);
  state.currentId = id;
  state.requestSequence += 1;
  showNotice('');
  refreshRun(id, state.requestSequence);
}

$('run-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.starting || active(state.run)) return;
  const description = $('description').value.trim();
  if (!description) { $('description').focus(); return; }
  state.starting = true;
  showNotice('');
  updateStartButton();
  try {
    const mode = document.querySelector('input[name="mode"]:checked').value;
    if (mode === 'model' && !state.modelReady) throw new Error(state.modelUnavailableReason);
    const strategy = mode === 'model' ? $('repair-strategy').value : undefined;
    const result = await api('/api/runs', { method: 'POST', body: JSON.stringify({ caseId: $('case-select').value, mode, description, strategy }) });
    if (!result.id) throw new Error('服务未返回运行编号。');
    const selected = state.cases.find((item) => item.id === $('case-select').value);
    state.run = { id: result.id, status: 'queued', mode, strategy, description, caseId: selected?.id, caseTitle: selected?.title, steps: [] };
    renderRun(state.run);
    selectRun(result.id);
    await loadHistory();
  } catch (error) { showNotice(error.message); }
  finally { state.starting = false; updateStartButton(); }
});
$('case-select').addEventListener('change', updateCase);
for (const input of document.querySelectorAll('input[name="mode"]')) input.addEventListener('change', updateMode);
$('refresh-history').addEventListener('click', async () => {
  showNotice('');
  const outcomes = await Promise.allSettled([loadHistory(), loadHealth()]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') showNotice(outcome.reason.message);
});

async function initialize() {
  const outcomes = await Promise.allSettled([loadHealth(), loadCases(), loadHistory()]);
  for (const outcome of outcomes) if (outcome.status === 'rejected') showNotice(outcome.reason.message);
}
initialize();
