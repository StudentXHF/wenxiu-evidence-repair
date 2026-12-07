import { createRequestState } from './request-state.js';

const requests = createRequestState();
const statusLabels = {
  all: '全部', open: '待处理', 'in-progress': '处理中', resolved: '已解决', escalated: '已升级',
};
const priorityLabels = { urgent: '紧急', high: '高', normal: '普通' };
const app = document.querySelector('#ticket-app');
const filters = [...app.querySelectorAll('button[data-status]')];
const list = document.querySelector('#ticket-table tbody');
const summary = document.querySelector('#ticket-summary');
const loading = document.querySelector('#ticket-loading');
const empty = document.querySelector('#ticket-empty');
const error = document.querySelector('#ticket-error');

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function pill(value, labels) {
  const badge = element('span', labels[value], 'pill');
  badge.dataset.value = value;
  return badge;
}

function renderTickets(status, { items, total }) {
  list.replaceChildren(...items.map((ticket) => {
    const row = document.createElement('tr');
    row.dataset.ticketId = ticket.id;
    const ticketCell = document.createElement('td');
    ticketCell.append(element('span', ticket.title, 'ticket-title'), element('span', ticket.id, 'ticket-id'));
    const priorityCell = document.createElement('td');
    priorityCell.append(pill(ticket.priority, priorityLabels));
    const statusCell = document.createElement('td');
    statusCell.append(pill(ticket.status, statusLabels));
    row.append(ticketCell, element('td', ticket.team), priorityCell, statusCell);
    return row;
  }));
  summary.textContent = `${statusLabels[status]} · ${total} 张工单`;
  empty.hidden = items.length > 0;
}

function selectStatus(status) {
  for (const button of filters) {
    button.setAttribute('aria-pressed', String(button.dataset.status === status));
  }
}

function setLoading(active) {
  app.dataset.loading = String(active);
  loading.hidden = !active;
}

function showError() {
  list.replaceChildren();
  summary.textContent = '暂无可显示的工单';
  error.hidden = false;
}

async function loadTickets(status) {
  const request = requests.begin(status);
  selectStatus(status);
  setLoading(true);
  error.hidden = true;
  empty.hidden = true;
  try {
    const response = await fetch('/api/tickets?status=' + encodeURIComponent(status));
    if (!response.ok) throw new Error('工单接口请求失败');
    const result = await response.json();
    if (requests.isCurrent(request)) renderTickets(status, result);
  } catch {
    if (requests.isCurrent(request)) showError();
  } finally {
    if (requests.isCurrent(request)) setLoading(false);
  }
}

for (const button of filters) {
  button.addEventListener('click', () => loadTickets(button.dataset.status));
}
loadTickets('all');
