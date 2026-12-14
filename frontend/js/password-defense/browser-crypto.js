// Minimal Node interfaces used by Google's helper. Run scrypt only in the worker.
import { sha256 } from '@noble/hashes/sha2.js';
import { scrypt as derive } from '@noble/hashes/scrypt.js';

export function createHash(name) {
  if (name !== 'sha256') throw new Error();
  return sha256.create();
}

export function scrypt(input, salt, dkLen, {cost: N, blockSize: r, parallelization: p}, done) {
  let result;
  try { result = derive(input, salt, {N, r, p, dkLen}); }
  catch (error) { done(error); return; }
  done(null, result);
}

// The helper uses Buffer.from only to decode its bundled WASM module.
export const Buffer = {
  from(value, encoding) {
    if (encoding !== 'base64') throw new Error();
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  }
};
