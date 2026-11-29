// Kleiner lokaler Webserver zum Testen der Website (ohne Abhaengigkeiten).
// Aufruf: node tools/dev-server.mjs website 5174
// Fuer den Feinschliff nimmt er ausserdem Kontaktboegen der Kamerafahrt entgegen
// (POST /__capture?name=..., nur vom eigenen Rechner) und legt sie als PNG in 3d/renders/web/ ab.
import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'website');
const port = Number(process.argv[3] || 5174);
const captureDir = path.resolve(root, '..', '3d', 'renders', 'web');
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

async function saveCapture(req, res, url) {
  if (!loopback.has(req.socket.remoteAddress)) {
    res.writeHead(403).end();
    return;
  }
  const name = (url.searchParams.get('name') || '').replace(/[^a-z0-9-]/gi, '').slice(0, 80);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 40 * 1024 * 1024) {
      res.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  if (!name || !body.subarray(0, 8).equals(PNG)) {
    res.writeHead(400).end();
    return;
  }
  await mkdir(captureDir, { recursive: true });
  await writeFile(path.join(captureDir, `${name}.png`), body);
  res.writeHead(204).end();
}

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/__capture') {
        await saveCapture(req, res, url);
        return;
      }
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.normalize(path.join(root, rel));
      if (file !== root && !file.startsWith(root + path.sep)) {
        res.writeHead(403).end();
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Nicht gefunden');
    }
  })
  .listen(port, () => console.log(`Website laeuft auf http://localhost:${port}`));
