import http from 'node:http';
import path from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const defaultWorkspace = fileURLToPath(new URL('./', import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);
const statuses = new Set(['all', 'open', 'in-progress', 'resolved', 'escalated']);

/** Serve only the ticket page and read-only API on a loopback address. */
export async function startTicketFixture({ workspaceDir = defaultWorkspace, port = 0, serveRequestState = false } = {}) {
  const root = await realpath(workspaceDir);
  async function readWorkspace(fileName) {
    const file = await realpath(path.join(root, fileName));
    if (path.dirname(file) !== root) throw new Error('Fixture files must stay inside the workspace.');
    return readFile(file);
  }
  const dataset = JSON.parse(await readWorkspace('data.json'));
  if (!Array.isArray(dataset)) throw new TypeError('Fixture data.json must be an array.');

  const server = http.createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'");
    const head = request.method === 'HEAD';
    const reply = (status, contentType, body) => response.writeHead(status, { 'Content-Type': contentType }).end(head ? undefined : body);
    const json = (status, value) => reply(status, 'application/json; charset=utf-8', JSON.stringify(value));
    try {
      if (request.method !== 'GET' && !head) {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
        return;
      }
      const target = new URL(request.url, 'http://127.0.0.1');
      if (target.pathname === '/api/tickets') {
        const status = target.searchParams.get('status') ?? 'all';
        if (!statuses.has(status)) {
          json(400, { error: 'Invalid ticket status' });
          return;
        }
        const items = status === 'all' ? dataset : dataset.filter((ticket) => ticket.status === status);
        // The pending-ticket queue takes longer in the manual demo. Trusted
        // acceptance controls response delivery independently of this delay.
        if (status === 'open' && !head) await delay(800);
        json(200, { items, total: items.length });
        return;
      }
      if (target.pathname === '/favicon.ico') {
        response.writeHead(204).end();
        return;
      }
      const entry = serveRequestState && target.pathname === '/request-state.js'
        ? ['request-state.js', 'text/javascript; charset=utf-8']
        : staticFiles.get(target.pathname);
      if (!entry) {
        reply(404, 'text/plain; charset=utf-8', 'Not found');
        return;
      }
      reply(200, entry[1], await readWorkspace(entry[0]));
    } catch (error) {
      json(500, { error: 'Fixture request failed' });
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
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeIdleConnections?.();
    }),
  };
}
