import { deepStrictEqual } from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { openPDF } from '../web/pdf.mjs';

// Reproduce PDF.js transferring ownership of its input to a browser worker.
const workerStub = `
  export const GlobalWorkerOptions = {};
  export function getDocument({ data }) {
    return { promise: Promise.resolve(structuredClone(data, { transfer: [data.buffer] })) };
  }
`;
const loader = `
  export function resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pdf.mjs') {
      return { url: 'data:text/javascript,' + ${JSON.stringify(encodeURIComponent(workerStub))}, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
`;
register('data:text/javascript,' + encodeURIComponent(loader));

test('opening a PDF leaves its original bytes available for upload', async () => {
  const expected = new TextEncoder().encode('%PDF-1.5\n');
  const original = expected.slice().buffer;

  deepStrictEqual(await openPDF(original), expected);
  deepStrictEqual(new Uint8Array(original), expected);
});
