// Telón de Acero 1975 · servidor para jugar en línea.
// Entrega la página del juego y reenvía los mensajes entre el anfitrión y sus invitados.
// El anfitrión corre la batalla en su navegador; este servidor solo hace de puente.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 32;            // 16 vs 16: el anfitrión más 31 invitados
const PAGE = path.join(__dirname, 'index.html');

const rooms = new Map();           // código → sala

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanName = n => String(n || 'Jugador').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 14) || 'Jugador';
const roomList = () => [...rooms.values()].map(r => ({ code: r.code, name: r.hostName, n: r.peers.size + 1, max: MAX_PLAYERS }));
const send = (ws, s) => { if (ws && ws.readyState === 1) ws.send(s); };

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/' || url === '/index.html') {
    fs.readFile(PAGE, (err, data) => {
      if (err) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Falta el archivo index.html junto a server.js.'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
    return;
  }
  if (url === '/rooms') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(roomList()));
    return;
  }
  if (url === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No encontrado');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.room = null;      // sala a la que pertenece
  ws.pid = 0;          // 1 = anfitrión, 2+ = invitado

  ws.on('message', (buf, isBinary) => {
    if (isBinary) return;
    const msg = buf.toString();
    const r = ws.room;

    // primer mensaje: crear o unirse
    if (!r) {
      let o; try { o = JSON.parse(msg); } catch (e) { return; }
      if (!o || typeof o !== 'object') return;
      if (o.t === 'create') {
        const code = newCode();
        const room = { code, host: ws, hostName: cleanName(o.name), peers: new Map(), next: 2 };
        rooms.set(code, room);
        ws.room = room; ws.pid = 1;
        send(ws, JSON.stringify({ t: '_created', code }));
      } else if (o.t === 'join') {
        const room = rooms.get(String(o.code || '').toUpperCase());
        if (!room) { send(ws, JSON.stringify({ t: '_err', msg: 'No existe una partida con ese código.' })); return; }
        if (room.peers.size + 1 >= MAX_PLAYERS) { send(ws, JSON.stringify({ t: '_err', msg: 'La partida está llena.' })); return; }
        const id = room.next++;
        room.peers.set(id, ws);
        ws.room = room; ws.pid = id;
        const name = cleanName(o.name);
        send(ws, JSON.stringify({ t: '_joined', code: room.code, id, host: room.hostName }));
        send(room.host, '0|' + JSON.stringify({ t: '_peer', id, name, team: o.team === 1 ? 1 : 0, on: true }));
      }
      return;
    }

    if (ws.pid === 1) {
      // anfitrión → "destino|mensaje": * todos, *-id todos menos id, id uno solo
      const i = msg.indexOf('|');
      if (i < 0) return;
      const tgt = msg.slice(0, i), body = msg.slice(i + 1);
      if (tgt === '*') { for (const p of r.peers.values()) send(p, body); }
      else if (tgt.startsWith('*-')) { const ex = +tgt.slice(2); for (const [id, p] of r.peers) if (id !== ex) send(p, body); }
      else send(r.peers.get(+tgt), body);
    } else {
      // invitado → anfitrión, con su número delante
      send(r.host, ws.pid + '|' + msg);
    }
  });

  ws.on('close', () => {
    const r = ws.room;
    if (!r) return;
    ws.room = null;
    if (ws.pid === 1) {
      rooms.delete(r.code);
      for (const p of r.peers.values()) { p.room = null; send(p, JSON.stringify({ t: '_hostgone' })); try { p.close(); } catch (e) {} }
      r.peers.clear();
    } else if (r.peers.get(ws.pid) === ws) {
      r.peers.delete(ws.pid);
      send(r.host, '0|' + JSON.stringify({ t: '_peer', id: ws.pid, on: false }));
    }
  });
  ws.on('error', () => {});
});

// corta las conexiones que dejaron de responder
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch (e) {}
  }
}, 30000);

server.listen(PORT, () => console.log('Telón de Acero en línea, puerto ' + PORT));
