// LoopFlow LAN companion. Run from the project root: node server/lan-server.js
// It keeps temporary room data in memory and serves this project to devices on the same LAN/hotspot.
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { makeRoomCode } from '../public/js/room-code.js';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { networkInterfaces } from 'node:os';

const PORT = Number(process.env.LOOPFLOW_PORT || 3847);
const ROOT = join(process.cwd(), 'public');
const MAX_BODY = 75 * 1024 * 1024; // 75 MB (allows 50 MB binary + base64 overhead)
const rooms = new Map();
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.zip': 'application/zip' };

function localAddress() {
  const candidates = [];
  for (const [name, interfaces] of Object.entries(networkInterfaces())) for (const item of interfaces || []) {
    if (item.family === 'IPv4' && !item.internal && !/virtual|vmware|hyper-v|vpn|loopback/i.test(name)) candidates.push(item.address);
  }
  return candidates.find(address => address.startsWith('192.168.137.'))
    || candidates.find(address => address.startsWith('192.168.'))
    || candidates.find(address => address.startsWith('10.'))
    || candidates.find(address => /^172\.(1[6-9]|2\d|3[01])\./.test(address))
    || candidates[0]
    || '127.0.0.1';
}
function json(response, status, body) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); }
function setMembership(response, room, token) {
  response.setHeader('Set-Cookie', 'loopflow_' + room.id + '=' + token +
    '; Path=/api/rooms/' + room.id + '; HttpOnly; SameSite=Strict; Max-Age=' + (room.lifetimeMinutes * 60));
}
function broadcast(room, type, payload) { for (const client of room.clients) client.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`); }
function snapshot(room) { return { roomId: room.id, expiresAt: room.expiresAt, lifetimeMinutes: room.lifetimeMinutes, activeUsers: room.activeUsers, messages: room.messages, files: room.files }; }
function getRoom(id, response) { const room = rooms.get(id); if (!room || room.expiresAt <= Date.now()) { if (room) rooms.delete(id); json(response, 404, { error: 'This room has expired.' }); return null; } return room; }
function body(request) { return new Promise((resolve, reject) => { let raw = ''; request.on('data', chunk => { raw += chunk; if (raw.length > MAX_BODY) reject(new Error('File is too large for this temporary room.')); }); request.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid request.')); } }); request.on('error', reject); }); }

export const server = http.createServer(async (request, response) => {
  const origin = 'http://' + request.headers.host;
  if (request.headers.origin && request.headers.origin !== origin) return json(response, 403, { error: 'Use the LAN server directly.' });
  if (request.headers['sec-fetch-site'] === 'cross-site' && request.url.startsWith('/api/')) return json(response, 403, { error: 'Cross-site request.' });
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  const url = new URL(request.url, `http://${request.headers.host}`);
  try {
    if (url.pathname === '/api/health') return json(response, 200, { mode: 'lan', address: localAddress(), port: PORT });
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      let id; do { id = makeRoomCode(); } while (rooms.has(id));
      const data = await body(request);
      const lifetimeMinutes = Math.min(120, Math.max(10, Number(data.lifetimeMinutes) || 30));
      const room = { id, host: randomUUID(), guest: null, expiresAt: Date.now() + lifetimeMinutes * 60 * 1000, lifetimeMinutes, activeUsers: 1, messages: [], files: [], clients: new Set() };
      setMembership(response, room, room.host);
      rooms.set(id, room); return json(response, 201, { ...snapshot(room), address: localAddress(), port: PORT });
    }
    const match = url.pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})(?:\/(messages|files|events|clear))?$/);
    if (match) {
      const room = getRoom(match[1], response); if (!room) return;
      const action = match[2];
      const prefix = 'loopflow_' + room.id + '=';
      const token = request.headers.cookie?.split(/;\s*/).find(value => value.startsWith(prefix))?.slice(prefix.length);
      const host = token === room.host;
      const guest = !!token && token === room.guest;
      if (!host && !guest) {
        if (!action && request.method === 'POST' && url.searchParams.has('join') && !room.guest) {
          room.guest = randomUUID();
          setMembership(response, room, room.guest);
          return json(response, 200, snapshot(room));
        }
        return json(response, 403, { error: 'Room full or access denied.' });
      }
      if (!host && (action === 'clear' || request.method === 'DELETE')) return json(response, 403, { error: 'Only the host can do that.' });
      if (!action && request.method === 'POST' && url.searchParams.has('join')) return json(response, 200, snapshot(room));
      if (!action && request.method === 'GET') return json(response, 200, snapshot(room));
      if (!action && request.method === 'DELETE') { broadcast(room, 'expired', { status: 'deleted' }); rooms.delete(match[1]); return json(response, 200, { success: true }); }
      if (action === 'clear' && request.method === 'POST') { room.messages = []; room.files = []; broadcast(room, 'clear', { cleared: true }); broadcast(room, 'room', snapshot(room)); return json(response, 200, snapshot(room)); }
      if (action === 'events' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const updatePresence = () => {
          room.activeUsers = Math.max(1, new Set(Array.from(room.clients, client => client.member)).size);
          broadcast(room, 'room', snapshot(room));
        };
        response.member = token;
        room.clients.add(response);
        updatePresence();
        response.on('close', () => {
          room.clients.delete(response);
          updatePresence();
        });
        return;
      }
      const data = await body(request);
      if (action === 'messages' && request.method === 'POST') {
        if (String(data.content || '').length > 10000) return json(response, 413, { error: 'Local messages can contain up to 10,000 characters.' });
        const cancelled = ['uploading', 'uploading-folder'].includes(data.message?.type) && data.message.status === 'cancelled';
        const message = cancelled ? data.message : { type: 'text', content: String(data.content || '') }; room.messages.push({ ...message, id: crypto.randomUUID(), senderId: data.senderId || 'local', senderName: data.senderName || 'Device', createdAt: Date.now() }); broadcast(room, 'room', snapshot(room)); return json(response, 201, snapshot(room)); }
      if (action === 'files' && request.method === 'POST') {
        if (typeof data.data !== 'string' || !/^data:[\w.+/-]*;base64,[A-Za-z0-9+/]*={0,2}$/.test(data.data)) return json(response, 400, { error: 'Invalid file data.' });
        if (Number(data.size) > 50 * 1024 * 1024) return json(response, 413, { error: 'Each file can be up to 50 MiB.' });
        const file = { id: crypto.randomUUID(), fileName: String(data.name || 'file'), filePath: String(data.path || data.name || 'file'), fileType: String(data.type || ''), fileSize: Number(data.size || 0), fileURL: data.data, senderId: data.senderId || 'local', uploadedAt: Date.now() }; room.files.unshift(file); room.messages.push({ ...file, senderName: data.senderName || 'Device', type: 'file', createdAt: Date.now() }); broadcast(room, 'room', snapshot(room)); return json(response, 201, snapshot(room)); }
    }
    if (url.pathname.startsWith('/api/')) return json(response, 404, { error: 'Not found.' });
    if (url.pathname === '/about' || url.pathname === '/about.html') {
      response.writeHead(301, { Location: '/help' + url.search });
      return response.end();
    }
    const relative = url.pathname === '/' ? 'index.html'
      : ['/chat', '/admin', '/help'].includes(url.pathname) ? url.pathname.slice(1) + '.html' : url.pathname.slice(1);
    const filePath = normalize(join(ROOT, relative)); if (!filePath.startsWith(ROOT)) return json(response, 403, { error: 'Not found.' });
    await stat(filePath); response.writeHead(200, { 'Content-Type': mime[extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); createReadStream(filePath).pipe(response);
  } catch (error) { json(response, error.message.includes('large') ? 413 : 400, { error: error.message || 'Request failed.' }); }
});
server.listen(PORT, process.env.LOOPFLOW_HOST || '0.0.0.0', () => {
  console.log(`LoopFlow LAN is ready: http://${process.env.LOOPFLOW_HOST || localAddress()}:${server.address().port}`);
});
setInterval(() => { const now = Date.now(); for (const [id, room] of rooms) if (room.expiresAt <= now) { broadcast(room, 'expired', {}); rooms.delete(id); } }, 60_000).unref();
