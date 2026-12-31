import { Worker } from 'node:worker_threads';
import { MAX_INPUT_LENGTH } from './render.js';

/** Time allowed for one document, in milliseconds. */
export const RENDER_TIMEOUT = 10_000;

/** @typedef {import('./render.js').RenderOptions & { title?: string, lang?: string }} DocumentOptions */

/**
 * Renders in a separate thread that is stopped when it takes too long. Some Markdown is
 * deliberately slow to parse, and must not freeze the server.
 * @param {number} [timeout]
 */
export function createRenderer(timeout = RENDER_TIMEOUT) {
  /** @type {Worker | undefined} */
  let worker;
  /** @type {Promise<unknown>} */
  let last = Promise.resolve();

  /** @param {string} text @param {DocumentOptions} options @returns {Promise<string>} */
  const run = (text, options) =>
    new Promise((resolve, reject) => {
      worker ??= new Worker(new URL('./worker.js', import.meta.url));
      const current = worker;
      const finish = () => {
        clearTimeout(timer);
        current.off('message', onMessage);
        current.off('error', abandon);
        current.off('exit', onExit);
        current.unref();
      };
      /** @param {Error} error */
      const abandon = (error) => {
        finish();
        worker = undefined;
        // An error event with no listener would end the process, so keep one until it stops.
        current.on('error', () => {});
        void current.terminate();
        reject(error);
      };
      /** @param {{ html: string, error?: string }} result */
      const onMessage = (result) => {
        finish();
        if (result.error === undefined) resolve(result.html);
        else reject(new RangeError(result.error));
      };
      const onExit = () => abandon(new Error('The renderer stopped unexpectedly'));
      const timer = setTimeout(
        () => abandon(new RangeError(`Rendering took longer than ${timeout / 1000} seconds`)),
        timeout,
      );
      current.ref();
      current.on('message', onMessage);
      current.on('error', abandon);
      current.on('exit', onExit);
      current.postMessage({ text, options });
    });

  return {
    /**
     * Documents are rendered one at a time, in order.
     * @param {string} text
     * @param {DocumentOptions} [options]
     * @returns {Promise<string>}
     */
    render(text, options = {}) {
      if (text.length > MAX_INPUT_LENGTH) {
        return Promise.reject(new RangeError(`Markdown exceeds ${MAX_INPUT_LENGTH} characters`));
      }
      const result = last.then(() => run(text, options));
      last = result.catch(() => {});
      return result;
    },
    async close() {
      const current = worker;
      worker = undefined;
      await current?.terminate();
    },
  };
}
