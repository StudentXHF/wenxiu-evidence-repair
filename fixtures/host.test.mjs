import test from 'node:test';
import assert from 'node:assert/strict';
import { startFixture } from './host.mjs';

test('isolated fixture API, static file restrictions, and response policy', async () => {
  const fixture = await startFixture();
  try {
    const response = await fetch(fixture.url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.match(await response.text(), /商品库存/);

    const all = await (await fetch(`${fixture.url}/api/products?page=1&pageSize=5`)).json();
    assert.equal(all.total, 26);
    assert.equal(all.items.length, 5);
    const office = await (await fetch(`${fixture.url}/api/products?category=office&page=2&pageSize=5`)).json();
    assert.equal(office.total, 11);
    assert.deepEqual(office.items.map((item) => item.id), ['SP-1012', 'SP-1014', 'SP-1016', 'SP-1018', 'SP-1020']);
    const empty = await (await fetch(`${fixture.url}/api/products?category=archived&page=1&pageSize=5`)).json();
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.items, []);

    assert.equal((await fetch(`${fixture.url}/api/products?page=0`)).status, 400);
    assert.equal((await fetch(`${fixture.url}/api/products?pageSize=100000`)).status, 400);
    assert.equal((await fetch(`${fixture.url}/api/products`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${fixture.url}/data.json`)).status, 404);
    assert.equal((await fetch(`${fixture.url}/verification/oracle.json`)).status, 404);
    assert.equal((await fetch(`${fixture.url}/..%2fhost.mjs`)).status, 404);
    assert.equal((await fetch(`${fixture.url}/app.js`)).status, 200);
  } finally {
    await fixture.close();
  }
});
