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

/** @param {string[]} args @param {string | Buffer} [input] */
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

test('refuses standard input that is not UTF-8, as it does for files', () => {
  const bytes = Buffer.from('caf\xe9', 'latin1');
  const file = join(directory, 'latin1.md');
  writeFileSync(file, bytes);
  for (const result of [run(['render'], bytes), run(['render', file])]) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /not valid UTF-8/);
  }
  assert.match(run(['render'], '\uFEFF# \uFFFDé').stdout, /<h1>\uFFFDé<\/h1>/);
});

test('a reader that closes the pipe early is not a failure', async () => {
  // The page must be larger than a pipe holds, or it is written before the pipe closes.
  const child = spawn(process.execPath, [CLI, 'render'], { timeout: 20_000 });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (text) => {
    errors += text;
  });
  child.stdout.once('data', () => child.stdout.destroy());
  child.stdin.end('word\n\n'.repeat(50_000));
  const [code] = await once(child, 'close');
  assert.equal(errors, '');
  assert.equal(code, 0);
});

test('--lang declares the language of the page', () => {
  assert.match(run(['render', '--lang', 'pt-BR'], 'Olá').stdout, /<html lang="pt-BR">/);
  for (const command of ['render', 'serve']) {
    const refused = run([command, '--lang', 'en_US'], 'x');
    assert.equal(refused.status, 2, command);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /Language must be/);
  }
});
