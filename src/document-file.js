import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { MAX_INPUT_LENGTH } from './render.js';

/** UTF-8 uses at most three bytes for each JavaScript character. */
const MAX_BYTES = 3 * MAX_INPUT_LENGTH + 3;

/** The file no longer has the content the editor started from. */
export class ConflictError extends Error {}

/** @param {Uint8Array} bytes */
const revisionOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Gives access to one Markdown file. The path is fixed here and never changes.
 * @param {string} path
 */
export function openDocument(path) {
  const file = resolve(path);
  const readBytes = async () => {
    // One handle for the check and the read, so the file cannot be swapped in between. Without
    // O_NONBLOCK, opening a named pipe would wait forever. Windows lacks that flag.
    const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('Not a regular file');
      if (info.size > MAX_BYTES) throw new RangeError('File is too large');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  };
  /** @param {Uint8Array} bytes */
  const decode = (bytes) => {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new Error('File is not valid UTF-8 text');
    }
  };

  return {
    name: basename(file),
    async read() {
      const bytes = await readBytes();
      const text = decode(bytes).replace(/^\uFEFF/, '');
      if (text.length > MAX_INPUT_LENGTH) throw new RangeError('File is too large');
      return { text, revision: revisionOf(bytes) };
    },
    /**
     * Browsers edit text with LF line endings, so a CRLF file is converted back when saved.
     * @param {string} text
     * @param {string | undefined} revision the revision that was edited, or undefined to overwrite
     */
    async save(text, revision) {
      const before = await readBytes();
      if (revision !== undefined && revision !== revisionOf(before)) {
        throw new ConflictError('The file was changed by another program');
      }
      const original = decode(before);
      const crlf = original.includes('\r\n') && !/(?:^|[^\r])\n/.test(original);
      const mark = original.startsWith('\uFEFF') ? '\uFEFF' : '';
      const lines = text.replace(/\r\n/g, '\n');
      const bytes = Buffer.from(mark + (crlf ? lines.replace(/\n/g, '\r\n') : lines), 'utf8');
      await writeFile(file, bytes);
      return { revision: revisionOf(bytes) };
    },
  };
}
