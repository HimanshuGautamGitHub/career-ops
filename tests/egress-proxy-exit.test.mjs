// A tunnel whose far end never closes must not keep the process alive after
// the browser is gone. Chromium opens a background push connection
// (mtalk.google.com) through the filter; when it exits, that server may leave
// its half open, and check-liveness.mjs then printed its result and never
// exited, so the web app timed out and dropped the answer.
//
// Run:  node --test tests/egress-proxy-exit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

const PROXY_URL = new URL('../lib/egress-proxy.mjs', import.meta.url).href;
const BROWSER_LIFETIME_MS = 1_500;
const EXIT_LIMIT_MS = 8_000;

// Stands in for a script with a browser open: the timer is the browser.
const CHILD = `
  import { startEgressProxy } from ${JSON.stringify(PROXY_URL)};
  const proxy = await startEgressProxy({ env: {}, vet: async () => ({ ok: true, addresses: ['127.0.0.1'] }) });
  console.log(proxy.port);
  setTimeout(() => {}, ${BROWSER_LIFETIME_MS});
`;

test('an open tunnel does not keep the process alive once the browser is gone', async (t) => {
  const held = [];
  const farEnd = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('error', () => {});
    socket.resume();
    held.push(socket);
  });
  farEnd.listen(0, '127.0.0.1');
  await once(farEnd, 'listening');

  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => {
    child.kill();
    for (const socket of held) socket.destroy();
    farEnd.close();
  });
  const exited = once(child, 'exit');
  const [line] = await once(child.stdout, 'data');

  const browser = net.connect({ host: '127.0.0.1', port: Number(String(line).trim()) });
  browser.on('error', () => {});
  await once(browser, 'connect');
  browser.write(`CONNECT push.example.com:${farEnd.address().port} HTTP/1.1\r\n\r\n`);
  const [reply] = await once(browser, 'data');
  assert.match(String(reply), /^HTTP\/1\.1 200/);
  browser.end();

  let timer;
  const outcome = await Promise.race([
    exited.then(([code]) => `exit ${code}`),
    new Promise((resolve) => { timer = setTimeout(() => resolve('still running'), EXIT_LIMIT_MS); }),
  ]);
  clearTimeout(timer);
  assert.equal(outcome, 'exit 0');
});
