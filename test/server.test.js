import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../src/index.js';

const directory = mkdtempSync(join(tmpdir(), 'bboy-markdown-'));
const file = join(directory, 'note.md');
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;

before(async () => {
  writeFileSync(file, '# Hello');
  server = await startServer({ file });
});
after(async () => {
  await server.close();
  rmSync(directory, { recursive: true });
});

/**
 * Uses node:http because fetch does not allow the Host and Origin headers to be forged.
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string | Buffer, port?: number, token?: string }} [options]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, text: string }>}
 */
const send = (
  path,
  { method = 'GET', headers = {}, body, port = server.port, token = server.token } = {},
) =>
  new Promise((resolve, reject) => {
    const all = { ...(token && { 'X-Session-Token': token }), ...headers };
    const outgoing = request(
      { host: '127.0.0.1', port, path, method, headers: all },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });

/**
 * @param {string} path
 * @param {unknown} value
 * @param {Record<string, string>} [headers]
 * @param {{ port: number, token: string }} [target]
 */
const post = (path, value, headers = {}, target = server) =>
  send(path, {
    method: 'POST',
    port: target.port,
    token: target.token,
    headers: {
      'Content-Type': 'application/json',
      Origin: `http://127.0.0.1:${target.port}`,
      ...headers,
    },
    body: typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
  });

const load = async () => JSON.parse((await send('/api/document')).text);

test('every response has strict security headers', async () => {
  const responses = [
    await send('/'),
    await send('/app.js'),
    await send('/missing'),
    await send('/', { headers: { Host: 'evil.test' } }),
    await post('/api/render', { markdown: 'x' }),
  ];
  for (const { headers } of responses) {
    const policy = String(headers['content-security-policy']);
    assert.match(policy, /default-src 'none'; script-src 'self';/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|\*|https:/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['cache-control'], 'no-store');
    assert.equal(headers['access-control-allow-origin'], undefined);
  }
});

test('the page has no inline script or style and sandboxes the preview', async () => {
  const { text } = await send('/');
  assert.doesNotMatch(text, /<script(?![^>]*\ssrc=)|<style| style=| on[a-z]+=/i);
  const sandbox = /<iframe[^>]*sandbox="([^"]*)"/.exec(text)?.[1];
  assert.ok(sandbox);
  assert.doesNotMatch(sandbox, /allow-(?:scripts|forms|top-navigation)/);
});

test('rejects unexpected Host headers on every route', async () => {
  for (const Host of [
    'evil.test',
    `evil.test:${server.port}`,
    '127.0.0.1',
    `127.0.0.1:${server.port + 1}`,
    `127.0.0.1.evil.test:${server.port}`,
    `user@127.0.0.1:${server.port}`,
  ]) {
    for (const path of ['/', '/api/document']) {
      assert.equal((await send(path, { headers: { Host } })).status, 421, Host);
    }
    const attack = { Host, Origin: `http://${Host}` };
    assert.equal((await post('/api/render', { markdown: 'x' }, attack)).status, 421, Host);
  }
  const Host = `localhost:${server.port}`;
  assert.equal((await send('/', { headers: { Host } })).status, 200);
});

test('rejects cross-origin and non-JSON writes', async () => {
  const body = { markdown: 'attack', revision: '', overwrite: true };
  for (const Origin of [
    'https://evil.test',
    'null',
    '',
    'http://127.0.0.1',
    `http://localhost:${server.port}`,
  ]) {
    assert.equal((await post('/api/save', body, { Origin })).status, 403, Origin);
  }
  const missing = await send('/api/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(missing.status, 403);
  assert.equal((await post('/api/save', body, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp', '']) {
    assert.equal((await post('/api/save', body, { 'Content-Type': type })).status, 415, type);
  }
  assert.equal((await send('/api/save', { method: 'OPTIONS' })).status, 405);
  assert.equal((await send('/api/save', { method: 'PUT' })).status, 405);
  assert.equal(readFileSync(file, 'utf8'), '# Hello');
});

test('the document needs the session token', async () => {
  const other = await startServer();
  try {
    assert.notEqual(other.token, server.token);
    assert.match(server.token, /^[\w-]{43}$/);
    assert.equal(new URL(server.url).hash, `#${server.token}`);
    const body = { markdown: 'attack', revision: '', overwrite: true };
    for (const token of ['', 'x', other.token, `${server.token}x`, server.token.slice(1)]) {
      const wrong = { port: server.port, token };
      const read = await send('/api/document', wrong);
      assert.equal(read.status, 401, token);
      assert.doesNotMatch(read.text, /Hello|note\.md/);
      assert.equal((await post('/api/render', { markdown: 'x' }, {}, wrong)).status, 401);
      assert.equal((await post('/api/save', body, {}, wrong)).status, 401);
    }
    assert.equal(readFileSync(file, 'utf8'), '# Hello');
    // What anyone can load must not give the token away.
    for (const path of ['/', '/app.js', '/style.css']) {
      const { text, headers } = await send(path, { token: '' });
      assert.ok(!(text + JSON.stringify(headers)).includes(server.token));
    }
  } finally {
    await other.close();
  }
});

test('client paths never reach the file system', async () => {
  for (const path of [
    '/../package.json',
    '/%2e%2e/package.json',
    '/..%2f..%2fetc/passwd',
    '//etc/passwd',
    '/app.js/../../render.js',
    '/note.md',
    '/render.js',
    '/__proto__',
    '/?x=1',
    'http://127.0.0.1/app.js',
  ]) {
    assert.equal((await send(path)).status, 404, path);
  }
  const document = await load();
  await post('/api/save', {
    markdown: '# Hello',
    revision: document.revision,
    path: '/tmp/x',
    name: '../x.md',
    file: '../x.md',
  });
  assert.equal((await load()).name, 'note.md');
});

test('limits and validates request bodies', async () => {
  for (const body of ['', '{', 'null', '1', Buffer.from([0x7b, 0xff, 0x7d])]) {
    assert.equal((await post('/api/render', body)).status, 400);
  }
  assert.equal((await post('/api/render', { markdown: 1 })).status, 400);
  assert.equal((await post('/api/save', { markdown: 'x' })).status, 400);
  assert.equal((await post('/api/render', { markdown: 'x'.repeat(1_000_001) })).status, 413);
  assert.equal((await post('/api/other', { markdown: 'x' })).status, 404);
  assert.equal((await post('/api/render', { markdown: '\u0001'.repeat(1_000_000) })).status, 200);
});

/** Sends raw bytes and returns everything the server answers. @param {string[]} parts */
const raw = (parts) =>
  new Promise((resolve) => {
    let text = '';
    const socket = connect(server.port, '127.0.0.1', () => {
      for (const part of parts) socket.write(part);
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      text += chunk;
    });
    // The server may close while the client is still sending.
    socket.on('error', () => {});
    socket.on('close', () => resolve(text));
  });

test('rejects an empty or missing Host header', async () => {
  assert.match(
    await raw(['GET / HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n']),
    /^HTTP\/1\.1 421 /,
  );
  assert.match(await raw(['GET / HTTP/1.0\r\n\r\n']), /^HTTP\/1\.1 421 /);
  assert.match(await raw(['GET / HTTP/1.1\r\n\r\n']), /^HTTP\/1\.1 400 /);
});

test('refuses an oversized body by its declared or actual size', async () => {
  const start = [
    'POST /api/render HTTP/1.1',
    `Host: 127.0.0.1:${server.port}`,
    `Origin: http://127.0.0.1:${server.port}`,
    'Content-Type: application/json',
    `X-Session-Token: ${server.token}`,
  ].join('\r\n');
  assert.match(await raw([`${start}\r\nContent-Length: 999999999\r\n\r\n{`]), /^HTTP\/1\.1 413 /);
  // No Content-Length: the limit applies to what arrives, and the connection is then closed.
  const block = `100000\r\n${'x'.repeat(0x100000)}\r\n`;
  await raw([`${start}\r\nTransfer-Encoding: chunked\r\n\r\n`, ...Array(8).fill(block)]);
  assert.equal((await send('/')).status, 200);
});

test('renders sanitized previews and exports', async () => {
  const markdown = '# Hi\n\n<script>alert(1)</script>\n\n![x](a.png)';
  const preview = JSON.parse((await post('/api/render', { markdown })).text).html;
  assert.match(preview, /<h1>Hi<\/h1>/);
  assert.doesNotMatch(preview, /<script|<img/);
  // The frame inherits the policy of the page, so both must allow the same stylesheet.
  const hash = /style-src ('sha256-[^']+')/.exec(preview)?.[1] ?? 'missing';
  assert.ok(String((await send('/')).headers['content-security-policy']).includes(hash));
  const exported = JSON.parse((await post('/api/render', { markdown, forExport: true })).text).html;
  assert.match(exported, /<img src="a\.png"/);
});

test('saves only the named file and detects outside changes', async () => {
  const first = await load();
  assert.deepEqual([first.text, first.name, first.canSave], ['# Hello', 'note.md', true]);
  const saved = await post('/api/save', { markdown: 'one', revision: first.revision });
  assert.equal(saved.status, 200);
  assert.equal(readFileSync(file, 'utf8'), 'one');

  writeFileSync(file, 'changed elsewhere');
  const { revision } = JSON.parse(saved.text);
  assert.equal((await post('/api/save', { markdown: 'two', revision })).status, 409);
  assert.equal(readFileSync(file, 'utf8'), 'changed elsewhere');
  await post('/api/save', { markdown: 'two', revision, overwrite: true });
  assert.equal(readFileSync(file, 'utf8'), 'two');
});

test('saving keeps CRLF line endings and the byte order mark', async () => {
  writeFileSync(file, '\uFEFFa\r\nb\r\n');
  const { text, revision } = await load();
  assert.equal(text, 'a\r\nb\r\n');
  await post('/api/save', { markdown: 'a\nb\nc\n', revision });
  assert.equal(readFileSync(file, 'utf8'), '\uFEFFa\r\nb\r\nc\r\n');
  writeFileSync(file, 'a\nb\r\n');
  await post('/api/save', { markdown: 'a\nb\n', revision: (await load()).revision });
  assert.equal(readFileSync(file, 'utf8'), 'a\nb\n');
});

test('file errors do not reveal the path', async () => {
  const other = join(directory, 'temporary.md');
  writeFileSync(other, 'x');
  const second = await startServer({ file: other });
  try {
    rmSync(other);
    const { status, text } = await send('/api/document', second);
    assert.equal(status, 500);
    assert.equal(text, '{"error":"File error: ENOENT"}');
  } finally {
    await second.close();
  }
  await assert.rejects(startServer({ file: other }), /ENOENT/);
  writeFileSync(other, Buffer.from([0x61, 0xff]));
  await assert.rejects(startServer({ file: other }), /not valid UTF-8/);
  await assert.rejects(startServer({ file: directory }), /Not a regular file/);
});

test('without a file, nothing can be saved', async () => {
  const empty = await startServer();
  try {
    const { text } = await send('/api/document', empty);
    assert.equal(JSON.parse(text).canSave, false);
    const body = { markdown: 'x', revision: '', overwrite: true };
    assert.equal((await post('/api/save', body, {}, empty)).status, 403);
  } finally {
    await empty.close();
  }
});

test('a slow document is stopped and the server keeps working', async () => {
  const limited = await startServer({ renderTimeout: 1000 });
  try {
    const slow = post('/api/render', { markdown: '[a]['.repeat(250_000) }, {}, limited);
    assert.equal((await send('/', { port: limited.port })).status, 200);
    const result = await slow;
    assert.equal(result.status, 422);
    assert.match(result.text, /longer than 1 seconds/);
    assert.equal((await post('/api/render', { markdown: 'x' }, {}, limited)).status, 200);
  } finally {
    await limited.close();
  }
});

test('listens on the loopback address only', async (t) => {
  const outside = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((address) => !address.internal && address.family === 'IPv4');
  if (!outside) return t.skip('no external network interface');
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = connect({ host: outside.address, port: server.port, timeout: 2000 });
      socket.on('connect', () => resolve(socket.destroy()));
      socket.on('timeout', () => reject(new Error('timeout')));
      socket.on('error', reject);
    }),
  );
});

test('previews and exports declare the language of the document', async () => {
  const target = await startServer({ lang: 'fil' });
  try {
    for (const forExport of [false, true]) {
      const { text } = await post('/api/render', { markdown: 'Kumusta', forExport }, {}, target);
      assert.match(JSON.parse(text).html, /<html lang="fil">/);
    }
  } finally {
    await target.close();
  }
  await assert.rejects(startServer({ lang: 'en_US' }), /Language must be/);
});
