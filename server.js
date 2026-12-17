// Telón de Acero 1975 · servidor de partidas en línea
// Sirve el juego (public/index.html) y reenvía los mensajes entre los jugadores de cada sala.
// No necesita instalar nada: solo Node.js 18 o más nuevo.  Arranque:  node server.js
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
// el juego es un solo archivo: index.html junto a este server.js (o dentro de una carpeta public/)
const PUB = fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public') : __dirname;
const MAX_ROOMS = 60;          // salas a la vez
const MAX_PEERS = 8;           // jugadores por sala (anfitrión incluido)
const PUB_CODE = 'PUBL';       // la partida pública que el propio servidor mantiene siempre abierta
const PUB_PEERS = 13;          // en la pública: el servidor + 12 jugadores
const MAX_MSG = 1 << 20;       // 1 MB por mensaje
const RATE = 160;              // mensajes por segundo por jugador (ráfaga x2)

// ---------- archivos ----------
const cache = new Map();
function getFile(name) {
  const p = path.join(PUB, name);
  if (!p.startsWith(PUB)) return null;
  let st;
  try { st = fs.statSync(p); } catch (e) { return null; }
  if (!st.isFile()) return null;
  const c = cache.get(p);
  if (c && c.mtime === st.mtimeMs) return c;
  const raw = fs.readFileSync(p);
  const f = { mtime: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }), type: 'text/html; charset=utf-8',
    etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"' };
  cache.set(p, f);
  return f;
}

// ---------- salas ----------
const rooms = new Map();
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  let s;
  do { s = ''; for (let i = 0; i < 4; i++) s += LETTERS[crypto.randomInt(LETTERS.length)]; } while (rooms.has(s));
  return s;
}
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
function listRooms() {
  const out = [];
  for (const r of rooms.values()) out.push({ code: r.code, name: r.name, n: r.peers.size, max: r.pub ? PUB_PEERS : MAX_PEERS, age: Math.round((Date.now() - r.created) / 1000) });
  return out.sort((a, b) => a.age - b.age);
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/favicon.ico') { res.writeHead(204, { 'cache-control': 'max-age=86400' }); res.end(); return; }
  if (url === '/estado') { const room = pub && pub.vc.room; res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ version: '2026-12-16', partidaPublica: room ? 'funcionando (' + (room.peers.size - 1) + ' jugadores)' : PSTAT.estado, error: PSTAT.error, reinicios: PSTAT.reinicios, headless: fs.existsSync(path.join(__dirname, 'headless.js')), carpeta: PUB === __dirname ? 'raíz' : 'public/', memoriaMB: Math.round(process.memoryUsage().rss / 1048576) }, null, 1)); return; }
  if (url === '/health') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end('ok'); return; }
  if (url === '/rooms') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(listRooms())); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('No encontrado'); return; }
  const f = getFile('index.html');
  if (!f) { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Falta el archivo index.html junto a server.js'); return; }
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, { etag: f.etag }); res.end(); return; }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gz ? f.gz : f.raw;
  const h = { 'content-type': f.type, 'content-length': body.length, 'cache-control': 'no-cache', etag: f.etag };
  if (gz) h['content-encoding'] = 'gzip';
  res.writeHead(200, h);
  res.end(req.method === 'HEAD' ? undefined : body);
});

// ---------- WebSocket (RFC 6455, sin dependencias) ----------
class Conn {
  constructor(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.frag = null; this.open = true; this.seen = Date.now();
    this.room = null; this.id = 0; this.host = false; this.name = '';
    this.tokens = RATE * 2; this.tokT = Date.now();
    sock.on('data', d => this.onData(d));
    sock.on('close', () => this.onClose());
    sock.on('error', () => {});
  }
  onData(d) {
    this.seen = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; if (b.readUInt32BE(2) !== 0) { this.close(1009); return; } len = b.readUInt32BE(6); off = 10; }
      if (len > MAX_MSG) { this.close(1009); return; }
      if (!masked) { this.close(1002); return; }
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4); off += 4;
      const data = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) data[i] = b[off + i] ^ mask[i & 3];
      this.buf = b.subarray(off + len);
      if (op === 0x8) { this.close(1000); return; }
      if (op === 0x9) { this.frame(0xA, data); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2) {
        if (fin) this.onMsg(data.toString('utf8')); else this.frag = [data];
      } else if (op === 0x0 && this.frag) {
        this.frag.push(data);
        if (fin) { const m = Buffer.concat(this.frag).toString('utf8'); this.frag = null; this.onMsg(m); }
      }
    }
  }
  frame(op, payload) {
    if (!this.open) return;
    if (this.sock.writableLength > 8 * MAX_MSG) { this.close(1008); return; }   // cliente atascado
    const len = payload.length;
    let h;
    if (len < 126) { h = Buffer.allocUnsafe(2); h[1] = len; }
    else if (len < 65536) { h = Buffer.allocUnsafe(4); h[1] = 126; h.writeUInt16BE(len, 2); }
    else { h = Buffer.allocUnsafe(10); h[1] = 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(len, 6); }
    h[0] = 0x80 | op;
    this.sock.write(Buffer.concat([h, payload]));
  }
  send(str) { this.frame(0x1, Buffer.from(str, 'utf8')); }
  close(code) {
    if (!this.open) return;
    const p = Buffer.allocUnsafe(2); p.writeUInt16BE(code || 1000, 0);
    try { this.frame(0x8, p); } catch (e) {}
    this.open = false;
    try { this.sock.end(); } catch (e) {}
    setTimeout(() => { try { this.sock.destroy(); } catch (e) {} }, 1500);
    this.leave();
  }
  onClose() { this.open = false; this.leave(); }
  allow() {
    const t = Date.now();
    this.tokens = Math.min(RATE * 2, this.tokens + (t - this.tokT) * RATE / 1000); this.tokT = t;
    if (this.tokens < 1) return false;
    this.tokens--; return true;
  }
  onMsg(m) {
    if (!this.allow()) return;
    const r = this.room;
    if (!r) { this.control(m); return; }
    if (this.host) {
      // anfitrión → jugadores:  "*|msg"  (todos)   "*-5|msg"  (todos menos el 5)   "5|msg"  (solo el 5)
      const i = m.indexOf('|'); if (i < 1) return;
      const tgt = m.slice(0, i), body = m.slice(i + 1);
      if (tgt === '*') { for (const p of r.peers.values()) if (p !== this) p.send(body); }
      else if (tgt.startsWith('*-')) { const ex = +tgt.slice(2); for (const [id, p] of r.peers) if (p !== this && id !== ex) p.send(body); }
      else { const p = r.peers.get(+tgt); if (p && p !== this) p.send(body); }
    } else {
      // jugador → anfitrión, con su número delante
      r.host.send(this.id + '|' + m);
    }
  }
  control(m) {
    let o; try { o = JSON.parse(m); } catch (e) { return; }
    if (!o || typeof o !== 'object') return;
    if (o.t === 'list') { this.send(JSON.stringify({ t: '_list', rooms: listRooms() })); return; }
    if (o.t === 'create') {
      if (rooms.size >= MAX_ROOMS) { this.send(JSON.stringify({ t: '_err', msg: 'El servidor está lleno. Prueba en un rato.' })); return; }
      const pub = !!(o.pub && this.internal);
      if (pub && rooms.has(PUB_CODE)) return;
      const code = pub ? PUB_CODE : newCode();
      const room = { code, name: clean(o.name, 18) || 'Jugador', peers: new Map(), next: 2, created: Date.now(), host: this, pub };
      rooms.set(code, room);
      this.room = room; this.id = 1; this.host = true; this.name = room.name;
      room.peers.set(1, this);
      this.send(JSON.stringify({ t: '_created', code, id: 1 }));
      console.log(`[sala ${code}] creada por ${room.name}`);
      return;
    }
    if (o.t === 'join') {
      const room = rooms.get(clean(o.code, 4).toUpperCase());
      if (!room) { this.send(JSON.stringify({ t: '_err', msg: 'No existe una partida con ese código.' })); return; }
      if (room.peers.size >= (room.pub ? PUB_PEERS : MAX_PEERS)) { this.send(JSON.stringify({ t: '_err', msg: 'La partida está llena.' })); return; }
      const id = room.next++;
      this.room = room; this.id = id; this.host = false; this.name = clean(o.name, 14) || 'Jugador';
      room.peers.set(id, this);
      this.send(JSON.stringify({ t: '_joined', code: room.code, id, host: room.name }));
      room.host.send('0|' + JSON.stringify({ t: '_peer', id, on: true, name: this.name, team: o.team === 1 ? 1 : 0 }));
      console.log(`[sala ${room.code}] entra ${this.name} (${room.peers.size} jugadores)`);
    }
  }
  leave() {
    const r = this.room; if (!r) return;
    this.room = null;
    r.peers.delete(this.id);
    if (this.host) {
      rooms.delete(r.code);
      for (const p of r.peers.values()) { p.send(JSON.stringify({ t: '_hostgone' })); p.room = null; p.close(1000); }
      console.log(`[sala ${r.code}] cerrada`);
    } else if (r.host && r.host.open) {
      r.host.send('0|' + JSON.stringify({ t: '_peer', id: this.id, on: false }));
      console.log(`[sala ${r.code}] sale ${this.name} (${r.peers.size} jugadores)`);
    }
  }
}

const conns = new Set();
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if ((req.url || '').split('?')[0] !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  sock.setTimeout(0);
  const c = new Conn(sock);
  conns.add(c);
  sock.on('close', () => conns.delete(c));
});

// latido: mantiene viva la conexión y corta a quien dejó de responder
setInterval(() => {
  const t = Date.now();
  for (const c of conns) {
    if (!c.open) { conns.delete(c); continue; }
    if (t - c.seen > 45000) { c.close(1001); conns.delete(c); continue; }
    c.frame(0x9, Buffer.alloc(0));
  }
}, 15000).unref();

server.listen(PORT, '0.0.0.0', () => { console.log(`Telón de Acero 1975 · servidor listo en el puerto ${PORT}`); startPublic(); });

// ---------- partida pública permanente ----------
// headless.js corre el juego sin pantalla en un hilo aparte y hace de anfitrión de la sala PUBL.
// Cuando la sala queda vacía un rato después de jugar, se reinicia con el mapa intacto y una partida nueva.
let pub = null;
const PSTAT = { estado: 'sin iniciar', error: '', reinicios: 0, desde: 0 };
function startPublic() {
  if (process.env.PUBLIC === 'off') { PSTAT.estado = 'apagada (variable PUBLIC=off)'; console.log('[público] apagada por la variable PUBLIC=off'); return; }
  if (!fs.existsSync(path.join(__dirname, 'headless.js'))) { PSTAT.estado = 'falta headless.js'; console.log('[público] FALTA el archivo headless.js junto a server.js: súbelo a GitHub'); return; }
  const html = path.join(PUB, 'index.html');
  if (!fs.existsSync(html)) { PSTAT.estado = 'falta index.html'; console.log('[público] falta index.html'); return; }
  PSTAT.estado = 'arrancando'; PSTAT.desde = Date.now(); console.log('[público] arrancando la partida pública…');
  const { Worker } = require('worker_threads');
  let w;
  try { w = new Worker(path.join(__dirname, 'headless.js'), { workerData: { html }, resourceLimits: { maxOldGenerationSizeMb: 320 } }); }
  catch (e) { PSTAT.estado = 'no se pudo arrancar'; PSTAT.error = e.message; console.log('[público] no se pudo arrancar:', e.message); return; }
  const vc = Object.create(Conn.prototype);
  Object.assign(vc, { sock: null, open: true, seen: Date.now(), room: null, id: 0, host: false, name: '', internal: true });
  vc.send = str => { try { w.postMessage(str); } catch (e) {} };
  vc.allow = () => true;
  vc.close = () => { if (!vc.open) return; vc.open = false; vc.leave(); };
  const me = { w, vc, played: false, emptySince: 0, alive: true };
  pub = me;
  w.on('message', m => { if (typeof m === 'string') vc.onMsg(m); else if (m && m.restart) restartPublic(3000); });
  w.on('error', e => { PSTAT.estado = 'error'; PSTAT.error = String(e && (e.stack || e.message) || e).slice(0, 600); console.log('[público] error:', e && (e.stack || e.message)); });
  w.on('exit', c => { if (pub === me && me.alive) { PSTAT.reinicios++; if (PSTAT.estado !== 'error') PSTAT.estado = 'se detuvo (' + c + ')'; console.log('[público] se detuvo (' + c + '), reiniciando'); me.alive = false; vc.close(); setTimeout(startPublic, 5000); } });
}
function restartPublic(delay) {
  const me = pub; if (!me) return;
  me.alive = false; pub = null; me.vc.close();
  me.w.terminate().catch(() => {});
  setTimeout(startPublic, delay || 1000);
}
setInterval(() => {
  const me = pub; if (!me || !me.vc.room) return;
  const n = me.vc.room.peers.size - 1;
  if (n > 0) { me.played = true; me.emptySince = 0; return; }
  if (!me.played) return;
  if (!me.emptySince) me.emptySince = Date.now();
  else if (Date.now() - me.emptySince > 60000) { console.log('[público] sin jugadores: partida y mapa nuevos'); restartPublic(1000); }
}, 5000);

// Siempre encendido en Render gratis: el plan gratis apaga el servidor tras 15 minutos sin visitas.
// Render da la dirección pública en RENDER_EXTERNAL_URL (o se puede poner a mano en KEEPALIVE_URL);
// el servidor se visita a sí mismo cada 10 minutos por esa dirección y así nunca llega a dormirse.
const SELF_URL = (process.env.KEEPALIVE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
if (SELF_URL && process.env.KEEPALIVE !== 'off') {
  const https = require('https');
  const ping = () => {
    const mod = SELF_URL.startsWith('https:') ? https : http;
    const rq = mod.get(SELF_URL + '/health?keepalive=1', r => { r.resume(); });
    rq.setTimeout(20000, () => rq.destroy());
    rq.on('error', e => console.log('Auto-ping falló:', e.message));
  };
  setInterval(ping, 10 * 60 * 1000);
  setTimeout(ping, 60 * 1000);
  console.log('Auto-ping activado: ' + SELF_URL + '/health cada 10 minutos');
}
