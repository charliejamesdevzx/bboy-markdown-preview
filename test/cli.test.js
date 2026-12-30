import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/cli.js', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'bboy-markdown-cli-'));
const source = join(directory, 'note.md');
writeFileSync(source, '\uFEFF# Hello\n\n<script>alert(1)</script>\n');
after(() => rmSync(directory, { recursive: true }));

/** @param {string[]} args @param {string} [input] */
const run = (args, input = '') =>
  spawnSync(process.execPath, [CLI, ...args], { input, encoding: 'utf8', timeout: 20_000 });

test('renders a file or standard input to a page', () => {
  const { stdout, status } = run(['render', source]);
  assert.equal(status, 0);
  assert.match(stdout, /<title>note\.md<\/title>/);
  assert.match(stdout, /<h1>Hello<\/h1>/);
  assert.doesNotMatch(stdout, /<script/);
  assert.match(
    run(['render', '--title', 'A & B'], '*x*').stdout,
    /<title>A &amp; B<\/title>[\s\S]*<em>x/,
  );
  assert.match(
    run(['render', '--remote-images'], '![x](https://e.test/x)').stdout,
    /<img src="https/,
  );
});

test('does not replace a file without --force', () => {
  const output = join(directory, 'note.html');
  assert.equal(run(['render', source, '-o', output]).status, 0);
  writeFileSync(output, 'mine');
  const refused = run(['render', source, '-o', output]);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /already exists/);
  assert.equal(readFileSync(output, 'utf8'), 'mine');
  assert.equal(run(['render', source, '-o', output, '--force']).status, 0);
  assert.match(readFileSync(output, 'utf8'), /<h1>Hello/);
});

test('uses distinct exit codes', () => {
  assert.equal(run(['--help']).status, 0);
  assert.equal(run(['render'], 'x'.repeat(1_000_001)).status, 1);
  assert.equal(run([]).status, 2);
  assert.equal(run(['explode']).status, 2);
  assert.equal(run(['render', '/no/such/file']).status, 2);
  assert.equal(run(['serve', '/no/such/file']).status, 2);
  assert.equal(run(['serve', '--port', '70000']).status, 2);
  assert.equal(run(['serve', '--port', 'x']).status, 2);
});

test('serve prints its address and stops cleanly', async () => {
  const child = spawn(process.execPath, [CLI, 'serve', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    let output = '';
    child.stdout.setEncoding('utf8');
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes('Ctrl+C')) break;
    }
    const url = /Editing note\.md at (http:\/\/127\.0\.0\.1:\d+\/#[\w-]{43})/.exec(output)?.[1];
    assert.ok(url);
    assert.equal((await fetch(url)).status, 200);
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  } finally {
    child.kill('SIGKILL');
  }
});
