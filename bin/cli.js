#!/usr/bin/env node
import { isUtf8 } from 'node:buffer';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { openDocument } from '../src/document-file.js';
import { languageTag } from '../src/render.js';
import { createRenderer } from '../src/renderer.js';
import { startServer } from '../src/server.js';

const HELP = `Usage: bboy-markdown-preview <render|serve> [file.md] [options]

  render [file.md]       Convert to a standalone HTML page. Reads standard input
                         when no file is given
  serve [file.md]        Open an editor with live preview at a local address

  -o, --output <file>    For render: write to a file instead of standard output
  --force                For render: replace the output file if it exists
  --title <text>         For render: page title (default: the file name)
  --lang <tag>           Language of the text, such as en or pt-BR, for screen readers
  --port <0-65535>       For serve: port to use (default 0, any free port)
  --remote-images        Load images from other sites, which can track you
  -h, --help             Show this help

Exit codes: 0 success, 1 document cannot be rendered, 2 usage or file error`;

/** @param {string} message @param {number} code */
function stop(message, code) {
  console.error(message);
  process.exitCode = code;
}

function readStandardInput() {
  const bytes = readFileSync(0);
  if (!isUtf8(bytes)) throw new Error('Standard input is not valid UTF-8 text');
  return bytes.toString('utf8');
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      force: { type: 'boolean', default: false },
      title: { type: 'string' },
      lang: { type: 'string' },
      port: { type: 'string', default: '0' },
      'remote-images': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) return console.log(HELP);
  const [command, file, ...extra] = positionals;
  if (!command || !['render', 'serve'].includes(command) || extra.length > 0) return stop(HELP, 2);
  const remoteImages = values['remote-images'];
  const lang = values.lang === undefined ? undefined : languageTag(values.lang);

  if (command === 'serve') {
    const port = /^\d{1,5}$/.test(values.port) ? Number(values.port) : Number.NaN;
    if (!(port <= 65_535)) return stop('Error: Port must be a whole number from 0 to 65535', 2);
    const server = await startServer({ file, port, remoteImages, lang });
    console.log(
      `Editing ${file === undefined ? 'a new document' : basename(file)} at ${server.url}`,
    );
    console.log('Press Ctrl+C to stop');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void server.close());
    return;
  }

  const text = file === undefined ? readStandardInput() : (await openDocument(file).read()).text;
  const title = values.title ?? (file === undefined ? 'Document' : basename(file));
  /** @type {string} */
  let html;
  try {
    html = await createRenderer().render(text.replace(/^\uFEFF/, ''), {
      title,
      remoteImages,
      lang,
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return stop(`Error: ${error.message}`, 1);
  }
  if (values.output === undefined) {
    process.stdout.write(html);
    return;
  }
  try {
    // "wx" fails if anything exists at the path, with no gap between the check and the write.
    writeFileSync(values.output, html, { flag: values.force ? 'w' : 'wx' });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    return stop(`Error: ${values.output} already exists. Use --force to replace it`, 2);
  }
}

// A reader such as head may close the pipe early.
process.stdout.on('error', (error) => {
  if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EPIPE') throw error;
});

main().catch((error) => {
  stop(`Error: ${error instanceof Error ? error.message : String(error)}`, 2);
});
