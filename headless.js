// Telón de Acero 1975 · partida pública permanente
// Corre el juego sin pantalla dentro del servidor (un "worker"): crea la sala PUBL, pone los bots y el campo de batalla,
// y los jugadores entran sin código. Lo arranca server.js; no hace falta tocar nada.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');

// ---- un navegador de mentira: lo justo para que el juego corra sin pantalla ni sonido ----
global.window = global;
const noop = () => {};
const ctx2d = new Proxy({}, { get: (t, k) => k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : k === 'measureText' ? () => ({ width: 10 })
  : (k === 'createLinearGradient' || k === 'createRadialGradient') ? () => ({ addColorStop: noop }) : (t[k] !== undefined ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
const cls = () => ({ add: noop, remove: noop, toggle: noop, contains: () => false });
const el = () => ({ style: {}, dataset: {}, classList: cls(), append: noop, appendChild: noop, prepend: noop, remove: noop, focus: noop, blur: noop, click: noop, scrollIntoView: noop,
  firstChild: { remove: noop }, lastChild: { remove: noop }, children: [], querySelectorAll: () => [], querySelector: () => el(), closest: () => null,
  getContext: () => ctx2d, toDataURL: () => '', addEventListener: noop, removeEventListener: noop, setAttribute: noop, getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
  width: 0, height: 0, value: '', checked: false, set innerHTML(v) {}, get innerHTML() { return ''; }, textContent: '' });
global.document = { createElement: el, getElementById: () => el(), querySelectorAll: () => [], querySelector: () => el(), addEventListener: noop, exitPointerLock: noop, body: el(), hidden: false, documentElement: el() };
global.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
global.innerWidth = 1280; global.innerHeight = 720; global.devicePixelRatio = 1;
global.requestAnimationFrame = noop; global.addEventListener = noop; global.removeEventListener = noop;
global.location = { hash: '#test', search: '', pathname: '/', protocol: 'http:', host: 'interno', href: 'http://interno/' };
global.history = { replaceState: noop };
global.fetch = () => Promise.reject(new Error('sin red'));
global.alert = noop; global.confirm = () => false;
if (typeof global.navigator === 'undefined') global.navigator = { maxTouchPoints: 0, userAgent: 'servidor' };

// ---- el "WebSocket" del anfitrión habla directo con server.js por mensajes ----
let sock = null;
class WS {
  constructor() { sock = this; this.readyState = 0; setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 0); }
  send(m) { parentPort.postMessage(String(m)); }
  close() { parentPort.postMessage({ restart: true }); }
}
global.WebSocket = WS;
parentPort.on('message', m => { if (sock && sock.onmessage) { try { sock.onmessage({ data: m }); } catch (e) { console.log('[público] error', e.message); } } });

// ---- carga el juego desde index.html (el mismo archivo que sirve a los jugadores) ----
const html = fs.readFileSync(workerData.html, 'utf8');
const a = html.lastIndexOf('<script>'), b = html.lastIndexOf('</script>');
let code = html.slice(a + 8, b);
code = code.replace('GFX.init=function(canvas){', `GFX.init=function(canvas){ { GFX.gl={};GFX.P={};for(const k of ['box','cyl','oct','hex','cone','pyr','sph','blob','wedge','ramp'])GFX.P[k]={n:36};
 GFX.InstBatch=class{constructor(p,c){this.n=0;this.cap=c||64;this.d=new Float32Array(this.cap*19);}push(){if(this.n>=this.cap){const nd=new Float32Array(this.cap*2*19);nd.set(this.d);this.d=nd;this.cap*=2;}return this.n++;}clear(){this.n=0;}draw(){}};GFX.TexBatch=class{push(){}clear(){}draw(){}};GFX.batchSet=()=>new Proxy({},{get:()=>({push(){},clear(){},draw(){}})});
 GFX.mkStatic=()=>({});GFX.freeStatic=()=>{};GFX.texture=()=>({});return true; }`);
code = code.replace('boot();\n', 'global.__boot=boot;global.__H={netOpen,stepWorld,startMatch,GAME,NET};\n');
const log = console.log; console.log = (...x) => { if (!String(x[0]).startsWith('[gen]')) log(...x); };
(0, eval)(code);

(async () => {
  const t0 = Date.now();
  await global.__boot();
  const H = global.__H, G = H.GAME, N = H.NET;
  G.headless = true; G.name = 'Servidor público'; G.pteam = 0; G.diff = 1; G.state = 'menu';
  if (+process.env.PUB_TICKETS > 0) G.tmax = +process.env.PUB_TICKETS;
  H.netOpen({ t: 'create', name: G.name, pub: 1 });
  log(`[público] partida lista en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // ritmo del mundo: 20 pasos por segundo (PUB_HZ) mientras haya jugadores; sin nadie, el mundo espera quieto
  const HZ = Math.max(10, Math.min(60, +process.env.PUB_HZ || 20));
  let last = performance.now(), endT = 0, busy = 0, busyT = Date.now();
  setInterval(() => {
    const now = performance.now(); let dt = Math.min(.25, (now - last) / 1000); last = now;
    if (Date.now() - busyT > 300000) { if (busy > 0) log(`[público] carga: ${(busy / ((Date.now() - busyT) / 1000)).toFixed(0)} ms de cálculo por segundo`); busy = 0; busyT = Date.now(); }
    if (!N.on || !N.peers.size) return;
    const c0 = performance.now();
    try {
      while (dt > 1e-4) { const d = Math.min(.05, dt); H.stepWorld(d); dt -= d; }
      if (G.state === 'end') { endT += 1 / HZ; if (endT > 15) { endT = 0; H.startMatch(false); } } else endT = 0;
      busy += performance.now() - c0;
    } catch (e) { log('[público] error en la simulación', e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e); }
  }, 1000 / HZ);
})().catch(e => { log('[público] no arrancó:', e && e.stack || e); process.exit(1); });
