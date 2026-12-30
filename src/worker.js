import { parentPort } from 'node:worker_threads';
import { renderDocument } from './render.js';

parentPort?.on('message', ({ text, options }) => {
  try {
    parentPort?.postMessage({ html: renderDocument(text, options) });
  } catch (error) {
    parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
