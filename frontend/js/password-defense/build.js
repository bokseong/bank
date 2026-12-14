import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const fileName = 'password-check.worker.js';
const shim = fileURLToPath(new URL('./browser-crypto.js', import.meta.url));

export async function bundleWorker() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./worker.js', import.meta.url))],
    bundle: true, platform: 'browser', format: 'iife', target: 'es2020',
    write: false, minify: true, legalComments: 'inline',
    alias: {'node:crypto': shim}, inject: [shim],
    // Emscripten uses these only when running in Node.
    external: ['fs', 'path', 'crypto']
  });
  return result.outputFiles[0].contents;
}

export const passwordWorker = {
  name: 'password-check-worker',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== server.config.base + fileName) return next();
      try {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(await bundleWorker());
      } catch (error) { next(error); }
    });
  },
  async generateBundle() {
    this.emitFile({type: 'asset', fileName, source: await bundleWorker()});
  }
};
