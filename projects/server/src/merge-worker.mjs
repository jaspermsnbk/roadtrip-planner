/**
 * Rehearses a merge away from the server's own thread. `Y.applyUpdate` cannot be interrupted, but a
 * worker running it can be stopped. Runs as a thread of `MergeGuard`. Plain JavaScript, so that Node
 * runs it from the sources as it is; `build.mjs` bundles it with Yjs beside the server.
 */
import { parentPort } from 'node:worker_threads';
import * as Y from 'yjs';

parentPort.on('message', (updates) => {
  try {
    const doc = new Y.Doc();
    for (const update of updates) Y.applyUpdate(doc, update);
    Y.encodeStateAsUpdate(doc);
  } catch {
    // Failing is quick enough; the server's own apply says what is wrong.
  }
  parentPort.postMessage('done');
});
// Yjs is loaded: from here on, time taken is the merge's.
parentPort.postMessage('ready');
