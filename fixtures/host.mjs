import http from 'node:http';
import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const defaultWorkspace = fileURLToPath(new URL('./inventory/', import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

/** Serve an isolated fixture workspace. Never launches or connects to a browser. */
export async function startFixture({ workspaceDir = defaultWorkspace, port = 0 } = {}) {
  const root = await realpath(workspaceDir);
  const dataset = JSON.parse(await readFile(path.join(root, 'data.json'), 'utf8'));
  if (!Array.isArray(dataset)) throw new TypeError('Fixture data.json must be an array.');
  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'");
    try {
      const target = new URL(request.url, 'http://127.0.0.1');
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
        return;
      }
      if (target.pathname === '/api/products') {
        const category = target.searchParams.get('category') || 'all';
        const page = Number(target.searchParams.get('page') || '1');
        const pageSize = Number(target.searchParams.get('pageSize') || '5');
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
          response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Invalid pagination parameters' }));
          return;
        }
        const matching = category === 'all' ? dataset : dataset.filter((product) => product.category === category);
        const result = { items: matching.slice((page - 1) * pageSize, page * pageSize), total: matching.length, page, pageSize };
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(request.method === 'HEAD' ? undefined : JSON.stringify(result));
        return;
      }
      if (target.pathname === '/favicon.ico') {
        response.writeHead(204).end();
        return;
      }
      const entry = staticFiles.get(target.pathname);
      if (!entry) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      const source = await readFile(path.join(root, entry[0]));
      response.writeHead(200, { 'Content-Type': entry[1] }).end(request.method === 'HEAD' ? undefined : source);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'Fixture request failed' }));
      server.emit('fixtureError', error);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeIdleConnections?.();
    }),
  };
}
