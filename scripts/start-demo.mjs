// npm start uses its own headless browser; legacy run-server.ps1 retains MCP.
process.env.WENXIU_BROWSER_BACKEND ||= 'playwright';
await import('../src/server.mjs');
