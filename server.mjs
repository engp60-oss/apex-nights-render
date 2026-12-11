import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);
const UPSTREAM = new URL(process.env.UPSTREAM_ORIGIN || 'https://apex-nights-racing.apex-nights.workers.dev');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon',
};

function upstreamUrl(reqUrl) {
  const url = new URL(reqUrl, 'http://render.local');
  return new URL(url.pathname + url.search, UPSTREAM);
}

function proxyHttp(req, res) {
  const target = upstreamUrl(req.url);
  const headers = { accept: req.headers.accept || '*/*' };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : req;
  const request = https.request(target, { method: req.method, headers }, (up) => {
    res.writeHead(up.statusCode || 502, {
      'content-type': up.headers['content-type'] || 'application/json',
      'cache-control': up.headers['cache-control'] || 'no-store',
      ...(up.headers['set-cookie'] ? { 'set-cookie': up.headers['set-cookie'] } : {}),
    });
    up.pipe(res);
  });
  request.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(JSON.stringify({ error: 'service_unavailable' })); });
  if (body) body.pipe(request); else request.end();
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://render.local');
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  if (file.includes('..')) { res.writeHead(400); return res.end('Bad request'); }
  const absolute = path.join(__dirname, file);
  fs.stat(absolute, (error, info) => {
    if (!error && info.isFile()) {
      const ext = path.extname(absolute).toLowerCase();
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-cache' });
      fs.createReadStream(absolute).pipe(res);
    } else if (!path.extname(file)) {
      fs.createReadStream(path.join(__dirname, 'index.html')).on('error', () => { res.writeHead(404); res.end('Not found'); }).pipe(res);
    } else { res.writeHead(404); res.end('Not found'); }
  });
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/healthz')) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (req.url.startsWith('/api/')) return proxyHttp(req, res);
  return serveStatic(req, res);
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/api/rooms/')) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (client) => {
    const target = new URL(req.url, UPSTREAM);
    target.protocol = UPSTREAM.protocol === 'https:' ? 'wss:' : 'ws:';
    const headers = {};
    if (req.headers.cookie) headers.Cookie = req.headers.cookie;
    const upstream = new WebSocket(target, { headers });
    const closeBoth = () => { try { client.close(); } catch {} try { upstream.close(); } catch {} };
    client.on('message', (data) => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data); });
    upstream.on('message', (data) => { if (client.readyState === WebSocket.OPEN) client.send(data); });
    client.on('close', closeBoth); upstream.on('close', closeBoth);
    client.on('error', closeBoth); upstream.on('error', closeBoth);
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`Apex Nights Render server listening on ${PORT}`));
