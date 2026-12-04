import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const RENDERPEOPLE_DIR = 'C:\\Users\\aleja\\OneDrive\\Imágenes\\renderpeople_free_animated_people_FBX';

const MIME_TYPES = {
  '.fbx': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function renderpeoplePlugin() {
  return {
    name: 'serve-renderpeople-fbx',
    configureServer(server) {
      server.middlewares.use('/renderpeople', (req, res, next) => {
        if (!req.url) return next();
        const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
        const resolved = path.resolve(RENDERPEOPLE_DIR, rel);
        const root = path.resolve(RENDERPEOPLE_DIR);
        if (!resolved.startsWith(root)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [renderpeoplePlugin()],
  build: {
    target: 'esnext',
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
