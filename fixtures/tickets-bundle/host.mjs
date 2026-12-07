import { fileURLToPath } from 'node:url';
import { startTicketFixture } from '../tickets/host.mjs';

const defaultWorkspace = fileURLToPath(new URL('./', import.meta.url));

export function startTicketBundleFixture({ workspaceDir = defaultWorkspace, port = 0 } = {}) {
  return startTicketFixture({ workspaceDir, port, serveRequestState: true });
}
