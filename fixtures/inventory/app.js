'use strict';

const categoryLabels = { all: '全部', office: '办公', digital: '数码', home: '家居', archived: '已停产' };
const state = { category: 'all', page: 1, totalPages: 1, loading: false };
const elements = {
  app: document.querySelector('#inventory-app'),
  form: document.querySelector('#filter-form'),
  category: document.querySelector('#category'),
  apply: document.querySelector('#apply-filter'),
  reset: document.querySelector('#reset-filter'),
  previous: document.querySelector('#previous-page'),
  next: document.querySelector('#next-page'),
  rows: document.querySelector('#product-table tbody'),
  summary: document.querySelector('#result-summary'),
  pagination: document.querySelector('#page-indicator'),
  empty: document.querySelector('#empty-state'),
  error: document.querySelector('#error-message'),
};

function setLoading(loading) {
  state.loading = loading;
  elements.app.dataset.loading = String(loading);
  elements.apply.disabled = loading;
  elements.reset.disabled = loading;
  elements.previous.disabled = loading || state.page <= 1;
  elements.next.disabled = loading || state.page >= state.totalPages;
}

function renderProducts(result) {
  state.page = result.page;
  state.totalPages = Math.max(1, Math.ceil(result.total / result.pageSize));
  elements.rows.replaceChildren();
  for (const product of result.items) {
    const row = document.createElement('tr');
    row.dataset.productId = product.id;
    const values = [product.name, product.id, categoryLabels[product.category], String(product.stock), `¥ ${product.price.toFixed(2)}`, '有库存'];
    values.forEach((value, index) => {
      const cell = document.createElement('td');
      if (index === 2 || index === 5) {
        const badge = document.createElement('span');
        badge.className = index === 2 ? 'category-pill' : 'stock';
        badge.textContent = value;
        cell.append(badge);
      } else cell.textContent = value;
      row.append(cell);
    });
    elements.rows.append(row);
  }
  elements.summary.textContent = `${categoryLabels[state.category]}分类 · 共 ${result.total} 件商品`;
  elements.pagination.textContent = `第 ${state.page} 页 / 共 ${state.totalPages} 页`;
  elements.empty.hidden = result.items.length > 0;
}

async function loadProducts(page = 1) {
  if (state.loading) return;
  setLoading(true);
  elements.error.hidden = true;
  try {
    const query = new URLSearchParams({ page: String(page), pageSize: '5' });
    if (page === 1 && state.category !== 'all') query.set('category', state.category);
    const response = await fetch(`/api/products?${query}`);
    if (!response.ok) throw new Error(`请求失败（${response.status}）`);
    renderProducts(await response.json());
  } catch (error) {
    elements.error.textContent = `暂时无法读取商品：${error.message}`;
    elements.error.hidden = false;
  } finally {
    setLoading(false);
  }
}

elements.form.addEventListener('submit', (event) => {
  event.preventDefault();
  state.category = elements.category.value;
  loadProducts(1);
});
elements.reset.addEventListener('click', () => {
  elements.category.value = 'all';
  state.category = 'all';
  loadProducts(1);
});
elements.previous.addEventListener('click', () => loadProducts(state.page - 1));
elements.next.addEventListener('click', () => loadProducts(state.page + 1));
loadProducts();
