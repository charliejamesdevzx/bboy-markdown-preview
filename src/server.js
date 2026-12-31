import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { ConflictError, openDocument } from './document-file.js';
import { imagePolicy, languageTag, MAX_INPUT_LENGTH, STYLE_SOURCE } from './render.js';
import { createRenderer } from './renderer.js';

const ADDRESS = '127.0.0.1';
/** Room for the largest document with every character escaped in JSON. */
const MAX_BODY_BYTES = 6 * MAX_INPUT_LENGTH + 1024;

/** @param {string} name */
const asset = (name) => readFileSync(new URL(`./web/${name}`, import.meta.url));
/** Every file the server can send, loaded once. Requests never name a path on disk. */
const ASSETS = new Map([
  ['/', { type: 'text/html; charset=utf-8', body: asset('index.html') }],
  ['/app.js', { type: 'text/javascript; charset=utf-8', body: asset('app.js') }],
  ['/style.css', { type: 'text/css; charset=utf-8', body: asset('style.css') }],
]);

/** A request that is refused with the given status. */
class RequestError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @typedef {import('node:http').IncomingMessage} Request
 * @typedef {import('node:http').ServerResponse} Response
 */

/** Hashing first gives both sides the same length. @param {string} text */
const digest = (text) => createHash('sha256').update(text).digest();

/** @param {Request} request @returns {Promise<Record<string, unknown>>} */
async function readJson(request) {
  const tooLarge = () => new RequestError(413, 'Document is too large');
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) throw tooLarge();
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (typeof value === 'object' && value !== null) return value;
  } catch {
    // Reported below.
  }
  throw new RequestError(400, 'Body must be a JSON object');
}

/**
 * Starts the editor on the loopback interface.
 * @param {{ file?: string, port?: number, remoteImages?: boolean, renderTimeout?: number, lang?: string }} [options]
 *   file is the only file that can be read or saved; without it the editor starts empty. lang is the
 *   language that previews and exported pages declare
 * @returns {Promise<{ url: string, port: number, token: string, close: () => Promise<void> }>}
 *   url contains the session token, so treat it like a password while the server runs
 */
export async function startServer({
  file,
  port = 0,
  remoteImages = false,
  renderTimeout,
  lang,
} = {}) {
  const language = lang === undefined ? undefined : languageTag(lang);
  const document = file === undefined ? undefined : openDocument(file);
  // Fail now rather than in the browser if the file is missing or unreadable.
  await document?.read();
  const renderer = createRenderer(renderTimeout);
  // Other users and programs on this computer can connect too, but do not know this.
  const token = randomBytes(32).toString('base64url');
  const expected = digest(token);
  /** @param {Request} request */
  const requireToken = (request) => {
    const given = request.headers['x-session-token'];
    if (typeof given !== 'string' || !timingSafeEqual(digest(given), expected)) {
      throw new RequestError(401, 'Open the full address printed in the terminal');
    }
  };

  const securityHeaders = {
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      // The preview frame inherits this policy, so its stylesheet is allowed here by hash.
      `style-src 'self' ${STYLE_SOURCE}`,
      imagePolicy(remoteImages),
      "connect-src 'self'",
      "frame-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };

  /** @param {Response} response @param {number} status @param {unknown} value */
  const sendJson = (response, status, value) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  };

  /** @param {Request} request @param {Response} response */
  const handle = async (request, response) => {
    // A page on another site can point its own domain name at 127.0.0.1, but it cannot change
    // the Host header its visitors send.
    const host = request.headers.host ?? '';
    if (!hosts.has(host)) throw new RequestError(421, 'Unexpected Host header');

    const target = request.url ?? '';
    if (request.method === 'GET') {
      const found = ASSETS.get(target);
      if (found) {
        response.writeHead(200, { 'Content-Type': found.type });
        response.end(found.body);
        return;
      }
      if (target !== '/api/document') throw new RequestError(404, 'Not found');
      requireToken(request);
      const content = document ? await document.read() : { text: '', revision: '' };
      return sendJson(response, 200, {
        ...content,
        name: document?.name ?? 'Untitled.md',
        canSave: document !== undefined,
      });
    }

    if (request.method !== 'POST') throw new RequestError(405, 'Method not allowed');
    const site = request.headers['sec-fetch-site'];
    if (
      request.headers.origin !== `http://${host}` ||
      (site !== undefined && site !== 'same-origin')
    ) {
      throw new RequestError(403, 'Cross-origin requests are not allowed');
    }
    if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
      throw new RequestError(415, 'Content-Type must be application/json');
    }
    if (target !== '/api/render' && target !== '/api/save') {
      throw new RequestError(404, 'Not found');
    }
    requireToken(request);
    const body = await readJson(request);
    const { markdown } = body;
    if (typeof markdown !== 'string') throw new RequestError(400, 'markdown must be a string');
    if (markdown.length > MAX_INPUT_LENGTH) throw new RequestError(413, 'Document is too large');

    if (target === '/api/render') {
      const html = await renderer.render(markdown, {
        title: document?.name ?? 'Untitled',
        remoteImages,
        lang: language,
        // The server does not serve files, so a relative image could only appear broken.
        relativeImages: body.forExport === true,
      });
      return sendJson(response, 200, { html });
    }
    if (!document) throw new RequestError(403, 'No file was named on the command line');
    if (typeof body.revision !== 'string') {
      throw new RequestError(400, 'revision must be a string');
    }
    const revision = body.overwrite === true ? undefined : body.revision;
    sendJson(response, 200, await document.save(markdown, revision));
  };

  /** @param {unknown} error */
  const describe = (error) => {
    if (error instanceof RequestError) return { status: error.status, message: error.message };
    if (error instanceof ConflictError) return { status: 409, message: error.message };
    if (error instanceof RangeError) return { status: 422, message: error.message };
    // System errors contain the full path, so send only the code.
    const code = /** @type {NodeJS.ErrnoException} */ (error)?.code;
    return { status: 500, message: code ? `File error: ${code}` : 'Internal error' };
  };

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 });
  server.on('request', (request, response) => {
    for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value);
    handle(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      const { status, message } = describe(error);
      // The rest of a refused body is not read, so the connection cannot be reused.
      response.setHeader('Connection', 'close');
      sendJson(response, status, { error: message });
    });
  });

  await /** @type {Promise<void>} */ (
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, ADDRESS, resolve);
    })
  );
  const actual = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  // Browsers leave out the port when it is 80.
  const suffix = actual === 80 ? '' : `:${actual}`;
  const hosts = new Set([`${ADDRESS}${suffix}`, `localhost${suffix}`]);

  return {
    // Browsers never send the part after "#", so the token stays out of requests for the page.
    url: `http://${ADDRESS}${suffix}/#${token}`,
    port: actual,
    token,
    close: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await renderer.close();
      await closed;
    },
  };
}
