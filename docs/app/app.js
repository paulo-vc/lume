// Lume - interface. Captura, encoder e envio são nativos (Rust); aqui ficam a sala e quem assiste.
// Sala: cada convidado tem uma conexão com o anfitrião (vídeo do anfitrião + canal de controle).
// Quando outro participante transmite, quem assiste abre uma conexão direta com ele; a oferta
// e a resposta dessa conexão viajam pelo canal de controle, com o anfitrião repassando.
'use strict';

// No app, os comandos vão para o Rust; na versão web (web/lume-web.js), para o navegador.
const WEB = !window.__TAURI__ && !!window.LumeWeb;
const invoke = window.__TAURI__ ? window.__TAURI__.core.invoke : WEB ? window.LumeWeb.invoke : async () => { throw 'Rode dentro do app' };
const listen = window.__TAURI__ ? window.__TAURI__.event.listen : WEB ? window.LumeWeb.listen : () => {};
const $ = id => document.getElementById(id);
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const HOST = '@host', SELF = '@me', MAX_MEMBERS = 12;

const S = {
  role: null,            // 'host' | 'guest'
  room: null,            // {name, code} (o convidado só conhece o nome)
  me: null,              // meu id na sala ('@host' para o anfitrião)
  peers: new Map(),      // anfitrião: id -> {state, live, open, av, q}
  members: [],           // convidado: lista que o anfitrião manda [{id, name, host, live}]
  avs: new Map(),        // id -> foto
  joining: 0,            // anfitrião: entradas sendo respondidas agora
  swapping: false,       // anfitrião: passando a sala para quem está entrando
  streams: new Map(),    // telas na grade: id -> {pc, ms, el, ...}
  failed: new Map(),     // id -> quando a conexão com essa tela falhou (para tentar de novo depois)
  focus: null,
  sharing: null,         // título do que eu estou transmitindo
  guestPc: null, guestDc: null, hostMs: null,
  q: { res: 1080, fps: 60, pri: 'motion', br: 8 },
  enc: null,
};

// ---------- ícones SVG ----------
const ICO = {
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  share: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4M12 13V7M9 10l3-3 3 3"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  minus: '<path d="M5 12h14"/>',
  eye: '<path d="M2.1 12S5.6 5 12 5s9.9 7 9.9 7-3.5 7-9.9 7-9.9-7-9.9-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.9 4.2A10.1 10.1 0 0 1 12 4c6.4 0 9.9 8 9.9 8a18.5 18.5 0 0 1-2.2 3.2M6.6 6.6A13.5 13.5 0 0 0 2.1 12s3.5 7 9.9 7a9.7 9.7 0 0 0 5.4-1.6M14.1 14.1a3 3 0 1 1-4.2-4.2M2 2l20 20"/>',
  vol: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9.5 9.5 0 0 1 0 14"/>',
  volOff: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M22 9l-6 6M16 9l6 6"/>',
  pip: '<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none"/>',
  focus: '<rect x="3" y="3" width="18" height="11" rx="2"/><rect x="3" y="17" width="7" height="4" rx="1"/><rect x="14" y="17" width="7" height="4" rx="1"/>',
  fs: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  fsExit: '<path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
};
const ico = (name, sz = 16) => `<svg class="svgi" viewBox="0 0 24 24" width="${sz}" height="${sz}" aria-hidden="true">${ICO[name] || ''}</svg>`;
const PIP_OK = !!(document.pictureInPictureEnabled && HTMLVideoElement.prototype.requestPictureInPicture);

// ---------- utilidades ----------
function toast(msg, ms = 2600) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms); }
function initials(n) { return (n || '?').trim().split(/\s+/).map(p => p[0]).slice(0, 2).join('').toUpperCase() || '?'; }
function myName() { return $('meName').value.trim() || 'Convidado'; }
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('Não foi possível copiar'); } }
function normCode(c) { const s = String(c).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); return s.length === 12 ? `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}` : s; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
// Foto de perfil: só aceita imagem pequena embutida (nada de endereço externo).
function okAv(a) { return typeof a === 'string' && a.length <= 24000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a) ? a : ''; }
function avInner(name, av) { return okAv(av) ? `<img src="${av}" alt="">` : esc(initials(name)); }

function waitIce(pc, ms = 4000) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(res => {
    const t = setTimeout(res, ms);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
  });
}

function preferH264(transceiver) {
  const caps = RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video');
  if (!caps || !transceiver.setCodecPreferences) return;
  const h264 = caps.codecs.filter(c => /h264/i.test(c.mimeType));
  const rest = caps.codecs.filter(c => !/h264/i.test(c.mimeType));
  if (h264.length) transceiver.setCodecPreferences([...h264, ...rest]);
}

// ---------- servidor TURN próprio (opcional) ----------
// O Lume não traz nenhum: a pessoa cola o dela. Fica só neste PC e nunca vai para a sala. O WebRTC
// só usa o TURN quando o caminho direto não funciona, e basta um dos dois lados ter.
let turn = null; // { urls, user, pass }
function rtcTurn(t) { return { urls: t.urls, username: t.user, credential: t.pass }; }
// Um endereço inválido faria o navegador recusar toda conexão, até as diretas: confere antes de usar.
function okTurn(t) {
  if (!t || !Array.isArray(t.urls) || !t.urls.length || !t.urls.every(u => typeof u === 'string' && /^turns?:/.test(u)) || typeof t.user !== 'string' || typeof t.pass !== 'string' || !t.user || !t.pass) return false;
  if (typeof RTCPeerConnection === 'undefined') return false;
  try { new RTCPeerConnection({ iceServers: [rtcTurn(t)] }).close(); return true; } catch { return false; }
}
function useTurn(t) { turn = t; return invoke('set_turn', { turn: t }).catch(() => {}); }
try { const t = JSON.parse(localStorage.getItem('sl.turn') || 'null'); if (okTurn(t)) useTurn(t); } catch {}

// Aceita endereços soltos (um por linha) ou o trecho de código que o serviço mostra, do qual tira
// também o usuário e a senha.
function parseTurn(text) {
  const s = String(text);
  let urls = [...s.matchAll(/\bturns?:[^\s"'`,;<>()[\]{}]+/gi)].map(m => m[0]);
  if (!urls.length) urls = s.split(/[\s,;]+/).filter(x => /^[a-z0-9.-]+\.[a-z0-9-]+(:\d+)?$/i.test(x)).map(x => 'turn:' + x);
  // Os navegadores bloqueiam a porta 53, que alguns serviços incluem na lista.
  urls = [...new Set(urls.map(u => u.replace(/^(turns?):(\/\/)?/i, (_, k) => k.toLowerCase() + ':')))].filter(u => !/:53(\?|$)/.test(u)).slice(0, 6);
  const field = k => (s.match(new RegExp(`\\b(?:${k})["']?\\s*[:=]\\s*(["'])(.+?)\\1`, 'i')) || [])[2] || '';
  return { urls, user: field('username'), pass: field('credential|password') };
}

// Pede um endereço de repasse a um servidor, como numa conexão de verdade. Devolve '' se deu certo ou o motivo.
function probeTurn(url, t) {
  return new Promise(res => {
    let pc, why = '', done = false;
    const end = r => { if (done) return; done = true; clearTimeout(timer); if (pc) pc.close(); res(r); };
    const timer = setTimeout(() => end(why || 'Sem resposta: confira o endereço e a porta'), 9000);
    try {
      pc = new RTCPeerConnection({ iceServers: [{ ...rtcTurn(t), urls: [url] }], iceTransportPolicy: 'relay' });
      pc.onicecandidate = e => { if (e.candidate && / typ relay/.test(e.candidate.candidate)) end(''); else if (!e.candidate) end(why || 'Sem resposta: confira o endereço e a porta'); };
      pc.onicecandidateerror = e => { if (e.errorCode === 401) why = 'Usuário ou senha recusados (ou vencidos)'; else if (e.errorCode && e.errorCode !== 701 && !why) why = `O servidor recusou (erro ${e.errorCode})`; };
      pc.createDataChannel('t');
      pc.setLocalDescription().catch(() => end('Endereço inválido'));
    } catch { end('Endereço inválido'); }
  });
}

function openTurn() {
  sheet.innerHTML = `<h2>Servidor TURN</h2><p>Opcional. É um servidor na internet que repassa o vídeo quando a conexão direta não funciona. O Lume não tem um próprio: use o seu ou o de um serviço. Basta uma das duas pessoas ter; se for quem criou a sala, serve para todo mundo dela.</p>
    <p><a class="lnk" id="tGuide" href="../turn.html" target="_blank" rel="noopener">Como conseguir um: guia passo a passo</a></p>
    <label for="tUrls">Endereço (um por linha, ou cole o código que o serviço mostrou)</label><textarea class="field area" id="tUrls" rows="3" spellcheck="false" autocomplete="off" placeholder="turn:exemplo.com:3478"></textarea>
    <label for="tUser">Usuário</label><input class="field" id="tUser" spellcheck="false" autocomplete="off">
    <label for="tPass">Senha</label><input class="field" id="tPass" type="password" autocomplete="off">
    <p>Fica guardado só neste ${WEB ? 'navegador' : 'PC'}. O servidor não vê a sua tela (o vídeo passa cifrado), mas vê os IPs e quanto passou.</p>
    <div class="nettest" id="tRes" aria-live="polite"></div>
    <div class="act">${turn ? '<button class="btn ghost" id="tDel">Remover</button>' : ''}<button class="btn ghost" id="x">Fechar</button><button class="btn pri" id="tOk">Salvar e testar</button></div>`;
  if (turn) { $('tUrls').value = turn.urls.join('\n'); $('tUser').value = turn.user; $('tPass').value = turn.pass; }
  if (!WEB) $('tGuide').onclick = e => { e.preventDefault(); invoke('open_turn_guide').catch(() => {}); };
  $('x').onclick = closeModal;
  // Colou o código do serviço: separa nos campos.
  $('tUrls').oninput = () => {
    const p = parseTurn($('tUrls').value);
    if (!p.urls.length || (!p.user && !p.pass)) return;
    $('tUrls').value = p.urls.join('\n');
    if (p.user) $('tUser').value = p.user;
    if (p.pass) $('tPass').value = p.pass;
  };
  if ($('tDel')) $('tDel').onclick = () => { try { localStorage.removeItem('sl.turn'); } catch {} useTurn(null); openTurn(); toast('Servidor TURN removido'); };
  $('tOk').onclick = async () => {
    const t = { urls: parseTurn($('tUrls').value).urls, user: $('tUser').value.trim(), pass: $('tPass').value.trim() };
    if (!t.urls.length) return toast('Cole o endereço do servidor, como turn:exemplo.com:3478');
    if (!t.user || !t.pass) return toast('Preencha o usuário e a senha do servidor');
    if (!okTurn(t)) return toast('Esse endereço não é válido. Confira com o serviço.', 4000);
    try { localStorage.setItem('sl.turn', JSON.stringify(t)); } catch {}
    await useTurn(t);
    openTurn();
    await runTurnTest(t);
  };
  modal.classList.add('show');
}
async function runTurnTest(t) {
  const box = $('tRes'), btn = $('tOk');
  btn.disabled = true;
  box.innerHTML = '<div class="mute">Salvo. Testando… (até 10 segundos)</div>';
  const [seen, app] = await Promise.all([Promise.all(t.urls.map(u => probeTurn(u, t))), WEB ? null : invoke('test_turn', { turn: t }).catch(() => null)]);
  btn.disabled = false;
  const any = seen.some(r => !r);
  let html = t.urls.map((u, i) => netRow(!seen[i], u, seen[i] || 'Funciona')).join('');
  // Criar sala e transmitir usam a conexão nativa do app, que só fala TURN por UDP (ver turn.rs).
  if (app) html += netRow(app.ok ? true : any ? null : false, 'Criar sala e transmitir por este PC',
    app.ok ? 'Funciona' : !app.usable ? 'Precisa de um endereço por UDP (turn: sem transport=tcp). Com os de cima, o TURN vale só para entrar e assistir.' : any ? 'O servidor não respondeu por UDP. O TURN vale só para entrar e assistir.' : 'O servidor não respondeu');
  box.innerHTML = html + `<div class="mute">${any || (app && app.ok) ? 'Salvo. Vale para as próximas conexões: quem já está na sala continua como está.' : 'Salvo, mas nenhum endereço funcionou.'}</div>`;
  box.scrollIntoView({ block: 'nearest' });
}

// Conexão só para assistir (vídeo + áudio). `local`: a prévia, que não sai deste PC.
function recvPc(local = false) {
  let only = false; try { only = !local && localStorage.getItem('sl.forceTurn') === '1'; } catch {} // só para teste
  const pc = new RTCPeerConnection({ iceServers: turn && !local ? [...ICE, rtcTurn(turn)] : ICE, iceTransportPolicy: only ? 'relay' : 'all' });
  preferH264(pc.addTransceiver('video', { direction: 'recvonly' }));
  pc.addTransceiver('audio', { direction: 'recvonly' });
  return pc;
}
function tuneReceiver(r) { if ('jitterBufferTarget' in r) r.jitterBufferTarget = 40; } // ms, buffer curto

// ---------- perfil (nome e foto ficam só neste PC) ----------
let myAv = '';
// Id fixo deste PC: o anfitrião reconhece quem está voltando (e não cria um "Nome (2)").
let myUid = '';
try { myUid = localStorage.getItem('sl.uid') || ''; } catch {}
if (!/^[0-9a-f]{32}$/.test(myUid)) { myUid = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); try { localStorage.setItem('sl.uid', myUid); } catch {} }

// ---------- salas salvas ----------
// { code, name, role: 'host'|'guest', members: [{uid, name, av}], last }
let rooms = [];
try { rooms = JSON.parse(localStorage.getItem('sl.rooms') || '[]'); if (!Array.isArray(rooms)) rooms = []; } catch { rooms = []; }
function saveRooms() { try { localStorage.setItem('sl.rooms', JSON.stringify(rooms)); } catch {} renderRooms(); }
function roomByCode(code) { return rooms.find(r => r.code === code); }
function rememberRoom(code, name, role) {
  let r = roomByCode(code);
  if (!r) { r = { code, name, role, members: [] }; rooms.unshift(r); }
  r.name = name || r.name; r.role = role; r.last = Date.now();
  saveRooms(); return r;
}
function curSaved() { return S.room && S.room.code ? roomByCode(S.room.code) : null; }
function rememberMember(uid, name, av) {
  const r = curSaved(); if (!r || S.role !== 'host' || !/^[0-9a-f]{32}$/.test(uid || '')) return;
  const m = r.members.find(m => m.uid === uid);
  if (m) { m.name = name; m.av = okAv(av); } else r.members.push({ uid, name, av: okAv(av) });
  saveRooms();
}
function renderRooms() {
  $('roomCount').textContent = rooms.length;
  $('rooms').innerHTML = rooms.length ? rooms.map(r => {
    const cur = S.room && S.room.code === r.code;
    const who = r.role === 'host' ? (r.members.length ? r.members.map(m => m.name).join(', ') : 'Você é o anfitrião') : 'Convidado';
    return `<div class="room${cur ? ' on' : ''}" data-code="${esc(r.code)}" title="${esc(r.code)}"><div class="rav">${esc(initials(r.name))}${cur ? '<span class="dot live"></span>' : ''}</div>
      <div class="rt"><b>${esc(r.name)}</b><small>${esc(who)}</small></div><button class="kick" data-del title="Esquecer esta sala">${ico('x', 14)}</button></div>`;
  }).join('') : '<div class="roomsEmpty">As salas que você criar ou entrar ficam aqui. Clique numa para voltar a ela.</div>';
}
$('rooms').onclick = e => {
  const el = e.target.closest('.room'); if (!el) return;
  const r = roomByCode(el.dataset.code); if (!r) return;
  if (e.target.closest('[data-del]')) {
    if (S.room && S.room.code === r.code) return toast('Saia da sala antes de esquecê-la');
    rooms = rooms.filter(x => x !== r); saveRooms(); return;
  }
  if (S.room && S.room.code === r.code) return;
  if (S.role) leave();
  if (r.role === 'host') openRoom(r.name, r.code);
  else { openModal('join'); $('jCode').value = r.code; guestStart(); }
};
async function openRoom(name, code) {
  try { S.room = await invoke('create_room', { name, code: code || null }); }
  catch (err) { return toast(String(err)); }
  S.role = 'host'; S.me = HOST; S.avs.set(HOST, myAv);
  rememberRoom(S.room.code, S.room.name, 'host');
  render();
  if (!code) openModal('invite'); else toast('Sala aberta. Quem tem o código já pode entrar.', 3500);
}
try {
  $('meName').value = localStorage.getItem('sl.name') || '';
  myAv = okAv(localStorage.getItem('sl.av') || '');
  document.documentElement.dataset.theme = localStorage.getItem('sl.theme') || 'light';
} catch {}
function renderMe() { $('meAv').innerHTML = avInner($('meName').value, myAv); $('avDelWrap').hidden = !myAv; }
function setAv(a) {
  myAv = okAv(a);
  try { myAv ? localStorage.setItem('sl.av', myAv) : localStorage.removeItem('sl.av'); } catch {}
  renderMe();
  if (S.role === 'host') { S.avs.set(HOST, myAv); broadcast({ t: 'av', id: HOST, av: myAv }); }
  if (S.role === 'guest') sendHost({ t: 'av', av: myAv });
  renderPeers(); labelTiles();
}
$('meName').oninput = () => { renderMe(); if (S.role === 'host') renderPeers(); try { localStorage.setItem('sl.name', $('meName').value); } catch {} };
$('meAv').onclick = $('avPick').onclick = () => $('avFile').click();
$('avDel').onclick = () => setAv('');
$('avFile').onchange = async () => {
  const f = $('avFile').files[0]; $('avFile').value = '';
  if (!f) return;
  try {
    // Recorta um quadrado no centro e reduz para 96 px: fica com poucos kB e viaja junto do pedido de entrada.
    const img = await createImageBitmap(f);
    const side = Math.min(img.width, img.height);
    const c = document.createElement('canvas'); c.width = c.height = 96;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
    let out = c.toDataURL('image/jpeg', 0.82);
    if (out.length > 24000) out = c.toDataURL('image/jpeg', 0.5);
    if (!okAv(out)) throw 0;
    setAv(out);
  } catch { toast('Não consegui abrir essa imagem'); }
};
function paintTheme() { $('theme').innerHTML = ico(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', 17); }
$('theme').onclick = () => { const d = document.documentElement; d.dataset.theme = d.dataset.theme === 'dark' ? 'light' : 'dark'; try { localStorage.setItem('sl.theme', d.dataset.theme); } catch {} paintTheme(); };
paintTheme();
renderMe();

// ---------- quem está na sala ----------
function roster() {
  if (S.role === 'host') {
    const list = [{ id: HOST, name: myName(), host: true, live: !!S.sharing }];
    for (const [id, p] of S.peers) list.push({ id, name: id, live: !!p.live, state: p.state, open: p.open, uid: p.uid });
    const r = curSaved();
    if (r) for (const m of r.members) if (!list.some(x => x.uid === m.uid || x.name === m.name)) list.push({ id: offId(r, m), name: m.name, off: true, uid: m.uid });
    return list;
  }
  return S.role === 'guest' ? S.members : [];
}
function nameOf(id) { if (id === SELF || id === S.me) return 'Você'; const m = roster().find(m => m.id === id); return m ? m.name : id; }
// Id de quem está fora da sala na lista que vai para os convidados: não expõe o uid (que identifica a pessoa).
function offId(r, m) { return 'off:' + r.members.indexOf(m); }
function avOf(id) {
  if (id === SELF || id === S.me) return myAv;
  if (S.avs.get(id)) return S.avs.get(id);
  const r = curSaved(), m = r && String(id).startsWith('off:') && r.members.find(m => offId(r, m) === id);
  return m ? m.av : '';
}

// ---------- estado visual ----------
function render() {
  document.body.className = S.role || '';
  const inRoom = !!S.role;
  $('empty').hidden = inRoom; $('roomView').hidden = !inRoom;
  if (S.role === 'host') {
    $('title').textContent = S.room.name;
    $('subtitle').textContent = `Você é o anfitrião · código ${S.room.code}`;
  } else if (S.role === 'guest') {
    $('title').textContent = S.room && S.room.name ? S.room.name : 'Sala';
    $('subtitle').textContent = 'Conexões diretas entre os participantes · criptografado';
  } else {
    $('title').textContent = 'Lume'; $('subtitle').textContent = 'Crie uma sala ou entre com um código';
  }
  renderPeers(); renderRooms();
}

const STATE_PT = { connecting: 'conectando', new: 'conectando', disconnected: 'instável', failed: 'falhou', closed: 'saiu' };
function renderPeers() {
  const list = roster();
  const on = list.filter(m => !m.off), off = list.filter(m => m.off);
  const row = m => {
    const mine = m.id === S.me;
    const tag = m.live ? '<span class="tag live">● ao vivo</span>'
      : m.off ? '<span class="tag wait">fora</span>'
      : m.host ? '<span class="tag">anfitrião</span>'
      : STATE_PT[m.state] ? `<span class="tag wait">${STATE_PT[m.state]}</span>` : '<span></span>';
    const act = S.role === 'host' && !mine ? `<button class="kick" data-kick="${esc(m.id)}" title="${m.off ? 'Esquecer esta pessoa' : 'Remover da sala'}">${ico('x', 14)}</button>` : '<span></span>';
    return `<div class="peer${m.off ? ' off' : ''}"><div class="av">${avInner(m.name, avOf(m.id))}</div><span class="pn">${esc(m.name)}${mine ? ' <i>(você)</i>' : ''}</span>${tag}${act}</div>`;
  };
  $('peers').innerHTML = on.map(row).join('') + (off.length ? '<div class="sep">Fora da sala</div>' + off.map(row).join('') : '');
  $('gCount').textContent = `${on.length} / ${MAX_MEMBERS}`;
}

// Anfitrião remove alguém da sala (libera a vaga). Quem tem o código pode voltar: para impedir, é
// preciso trocar o código.
$('peers').onclick = e => {
  const b = e.target.closest('[data-kick]'); if (!b) return;
  const id = b.dataset.kick;
  if (id.startsWith('off:')) { const r = curSaved(); if (r) { r.members = r.members.filter(m => offId(r, m) !== id); saveRooms(); pushRoster(); } return; }
  // Remover tira da sala e da lista de quem já passou por ela.
  const p = S.peers.get(id), r = curSaved();
  if (p && r && p.uid) { r.members = r.members.filter(m => m.uid !== p.uid); saveRooms(); }
  sendPeer(id, { t: 'kick' });
  if (p) p.open = false; // daqui em diante não recebe mais nada, nem um código novo
  setTimeout(() => {
    dropPeer(id);
    toast(`${id} saiu da sala. Para essa pessoa não voltar, troque o código em Convidar.`, 6000);
  }, 300); // dá tempo do aviso chegar
};
function dropPeer(id, why) {
  if (!S.peers.delete(id)) return Promise.resolve();
  S.avs.delete(id);
  stopPull(id);
  invoke('relay_drop_viewer', { viewer: id }).catch(() => {});
  const done = invoke('remove_peer', { name: id }).catch(() => {});
  if (why) toast(`${id} ${why}`);
  pushRoster();
  return done;
}

// ---------- modais ----------
const modal = $('modal'), sheet = $('sheet');
modal.onclick = e => { if (e.target === modal) closeModal(); };
function closeModal() { modal.classList.remove('show'); }
document.addEventListener('click', e => { const o = e.target.closest('[data-open]'); if (o) openModal(o.dataset.open); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

function openModal(kind) {
  if (kind === 'new') {
    if (S.role) return toast('Saia da sala atual primeiro');
    sheet.innerHTML = `<h2>Nova sala</h2><p>Você será o anfitrião. A sala fica salva na barra lateral: depois é só clicar nela para abrir de novo, com o mesmo código. Quem tiver o código entra direto.</p>
      <label>Nome da sala</label><input class="field" id="fRoom" value="Sala de ${esc(myName())}" maxlength="40">
      <div class="act"><button class="btn ghost" id="x">Cancelar</button><button class="btn pri" id="ok">Criar sala</button></div>`;
    $('x').onclick = closeModal;
    $('ok').onclick = () => openRoom($('fRoom').value.trim() || 'Sala');
    $('fRoom').onkeydown = e => { if (e.key === 'Enter') $('ok').click(); };
  }
  if (kind === 'invite') {
    if (S.role !== 'host') return;
    sheet.innerHTML = `<h2>Código da sala</h2><p>Mande este código para quem você quer convidar. A pessoa digita no Lume dela e entra direto sempre que a sala estiver aberta. Qualquer um com o código entra; se ele vazar, troque.</p>
      <div class="bigcode" id="inv">${esc(S.room.code)}</div>
      <div class="mute" id="relay" style="text-align:center;font-size:12px;margin-top:8px"></div>
      <div class="mute" id="netst" style="text-align:center;font-size:12px;margin-top:4px;line-height:1.45"></div>
      <div class="act"><button class="btn ghost" id="rot" title="O código antigo para de funcionar para todos">Trocar código</button><button class="btn ghost" id="x">Fechar</button><button class="btn pri" id="cp">Copiar código</button></div>`;
    $('x').onclick = closeModal;
    $('cp').onclick = () => copy(S.room.code);
    $('rot').onclick = async () => { const old = curSaved(); S.room = await invoke('new_code'); if (old) { old.code = S.room.code; saveRooms(); } broadcast({ t: 'code', code: S.room.code }); render(); openModal('invite'); toast('O código antigo parou de funcionar. Quem está na sala já recebeu o novo; para quem está fora, mande de novo.', 6000); };
    const check = async () => {
      if (!$('relay')) return;
      const n = await invoke('relays_online').catch(() => 0);
      $('relay').textContent = n ? '● Sala aberta: quem tem o código já pode entrar' : 'Conectando aos servidores de encontro…';
      $('relay').style.color = n ? 'var(--good)' : '';
      if (!n) setTimeout(check, 1000);
    };
    check();
    showNet();
  }
  if (kind === 'net') return void openNetTest();
  if (kind === 'turn') return void openTurn();
  if (kind === 'join') {
    if (S.role) return toast('Saia da sala atual primeiro');
    sheet.innerHTML = `<h2>Entrar numa sala</h2><p>Digite o código que o anfitrião te mandou.</p>
      <label>Seu nome</label><input class="field" id="jName" value="${esc(myName())}" maxlength="32">
      <label>Código da sala</label><input class="field codein" id="jCode" placeholder="K7QM-2XPD-9RTA" maxlength="20" spellcheck="false" autocomplete="off">
      <div class="mute" id="jStatus" style="font-size:12px;margin-top:8px;min-height:16px"></div>
      <button class="plainbtn onlySmall" data-open="turn">Servidor TURN</button>
      <div class="act"><button class="btn ghost" id="x">Cancelar</button><button class="btn pri" id="go">Entrar</button></div>`;
    $('x').onclick = () => { invoke('cancel_join').catch(() => {}); if (S.guestPc && S.role !== 'guest') { S.guestPc.close(); S.guestPc = null; } closeModal(); };
    $('go').onclick = guestStart;
    $('jCode').onkeydown = e => { if (e.key === 'Enter') guestStart(); };
    setTimeout(() => $('jCode') && $('jCode').focus(), 50);
  }
  modal.classList.add('show');
}

// Como está a rede deste PC para receber conexões (porta aberta no roteador ou CGNAT).
async function showNet() {
  const el = $('netst'); if (!el) return;
  const n = await invoke('net_status').catch(() => null);
  if (!n || !$('netst')) return;
  if (n.checking) { el.textContent = 'Verificando o roteador…'; return setTimeout(showNet, 1000); }
  const open = n.upnp || n.ipv6_open;
  el.style.color = open ? 'var(--good)' : '';
  el.textContent = open ? `● Sua rede recebe conexões (${n.upnp ? (n.method === 'pcp' ? 'porta aberta por PCP' : 'porta aberta por UPnP') : 'IPv6 com o firewall liberado'}): convidados em qualquer rede conseguem entrar`
    : 'Sua rede não recebe conexões de fora. Quem estiver em rede fechada pode não conseguir entrar; nesse caso, peça para alguém com rede aberta criar a sala (veja "Testar minha rede").';
}

// ---------- teste de rede ----------
// O que a rede deste PC permite, com o que fazer em cada caso. A nota (0 a 3) também é usada
// para escolher o melhor anfitrião quando a sala troca de mãos.
S.netScore = 0;
async function measureNet() {
  const d = await invoke('net_diagnose').catch(() => null);
  if (d) {
    S.net = d; S.netScore = d.score;
    if (S.role === 'guest') sendHost({ t: 'net', score: d.score }); // o anfitrião usa para escolher o herdeiro
  }
  return d;
}
if (!WEB) setTimeout(measureNet, 5000);
const netRow = (ok, title, text) => `<div class="nrow ${ok === true ? 'ok' : ok === false ? 'bad' : ''}"><b>${ico(ok === true ? 'check' : ok === false ? 'x' : 'minus', 15)}</b><div><span>${esc(title)}</span><small>${esc(text)}</small></div></div>`;
async function openNetTest() {
  sheet.innerHTML = `<h2>Testar minha rede</h2><p>Vê se este PC consegue receber conexões dos amigos e, se não, o que fazer.</p>
    <div class="nettest" id="nt"><div class="mute">Testando… (uns 5 segundos)</div></div>
    <div class="act"><button class="btn ghost" id="x">Fechar</button><button class="btn pri" id="again">Testar de novo</button></div>`;
  $('x').onclick = closeModal;
  $('again').onclick = openNetTest;
  modal.classList.add('show');
  const [d, relays] = await Promise.all([measureNet(), invoke('test_relays').catch(() => 0)]);
  if (!$('nt')) return;
  if (!d) { $('nt').innerHTML = '<div class="mute">Não consegui testar.</div>'; return; }
  const row = netRow;
  const verdict = {
    aberta: ['Sua rede é aberta', 'Qualquer amigo consegue entrar nas salas que você criar. Você é um ótimo anfitrião.'],
    comum: ['Sua rede é comum', 'Conecta direto com a maioria. Com quem tiver rede fechada, a sala usa a retransmissão do anfitrião.'],
    fechada: ['Sua rede é fechada', 'Entre nas salas de quem tem rede aberta em vez de criar. Para abrir: ligue o UPnP no roteador, peça IPv6 ou IP público ao provedor, usem uma rede virtual como o Radmin VPN ou configure um servidor TURN.'],
    sem_internet: ['Sem acesso à internet pelo Lume', 'O firewall do Windows ou o antivírus pode estar bloqueando o Lume. Libere o Lume.exe em redes Privada e Pública.'],
  }[d.nat] || ['', ''];
  $('nt').innerHTML = `<div class="nverdict n${d.score}"><b>${esc(verdict[0])}</b><span>${esc(verdict[1])}</span></div>`
    + row(relays > 0, 'Servidores de encontro', relays > 0 ? `${relays} de 3 respondendo` : 'Nenhum respondeu: firewall ou antivírus bloqueando o Lume')
    + row(d.upnp ? true : d.cgnat ? false : null, 'Roteador abre porta (IPv4)', d.upnp ? (d.method === 'pcp' ? 'Sim, por PCP/NAT-PMP' : 'Sim, por UPnP') : d.cgnat ? 'Não: sua internet usa CGNAT (o IP é do provedor)' : 'Não: UPnP desligado ou não suportado no roteador')
    + row(d.ipv6 ? (d.ipv6_open ? true : null) : false, 'IPv6', d.ipv6 ? (d.ipv6_open ? 'Tem IPv6 e o roteador libera a entrada' : 'Tem IPv6, mas o roteador não confirmou a liberação da entrada') : 'Sem IPv6 público')
    + row(d.nat === 'fechada' ? false : d.nat === 'sem_internet' ? false : true, 'Tipo de NAT', d.nat === 'fechada' ? 'Simétrico: a porta de saída muda para cada destino, o que dificulta a conexão direta' : d.nat === 'sem_internet' ? 'Não foi possível medir' : 'Comum: a conexão direta costuma funcionar');
}

// ---------- entrada na sala (anfitrião) ----------
// Ter o código basta: quem pede para entrar é respondido na hora, sem ninguém clicar em nada.
// A rede deste PC não recebe conexões (teste de rede: nota 0 ou 1) e a de quem pediu recebe (3)?
// Então ninguém conseguiria entrar aqui: a sala passa para quem pediu antes da primeira conexão.
function shouldSwap(r) {
  return !WEB && !!S.net && S.netScore <= 1 && (r.score | 0) >= 3 && S.peers.size === 0 && S.joining === 0 && S.role === 'host' && !S.handover;
}
async function swapTo(r) {
  const code = S.room.code, saved = curSaved();
  let token;
  // Enquanto a sala troca de mãos, outros pedidos ficam para o novo anfitrião (eles se repetem sozinhos).
  S.swapping = true;
  try { token = await invoke('swap_request', { id: r.id }); } catch (err) { return toast(String(err)); } finally { S.swapping = false; }
  // Guardado para mandar ao novo anfitrião, pelo canal cifrado, depois de entrar: quem já
  // passou por esta sala continua na lista dela.
  S.handover = { token, name: S.room.name, members: saved ? saved.members.slice() : [], at: Date.now() };
  if (saved) { saved.role = 'guest'; saveRooms(); }
  toast(`Sua rede não recebe conexões. ${r.name} vai abrir a sala e você entra como convidado…`, 6000);
  leave(true);
  setTimeout(() => { if (S.role) return; openModal('join'); $('jCode').value = code; guestStart(); }, 1800);
}
async function admit(r) {
  if (S.role !== 'host' || S.swapping) return;
  if (shouldSwap(r)) return swapTo(r);
  S.joining++;
  try {
    const who = await invoke('approve_request', { id: r.id });
    if (S.role !== 'host') return; // a sala fechou enquanto a resposta saía
    S.peers.set(who, { state: 'connecting', live: false, open: false, q: Promise.resolve(), uid: r.uid, av: r.av, handover: !!r.handover });
    if (okAv(r.av)) S.avs.set(who, r.av);
    renderPeers();
  } catch (err) { if (S.role === 'host') toast(`${r.name} tentou entrar: ${err}`, 5000); }
  finally { S.joining--; }
}

listen('join-request', async ({ payload: r }) => {
  if (S.role !== 'host' || S.swapping) return;
  r.av = okAv(r.av); r.uid = '';
  // Quem me passou a sala (a rede dele não recebe conexões) voltando como convidado: prova com a
  // senha de uma vez só que veio na troca. Só ele pode me entregar a lista de quem já passou por ela.
  if (r.proof && S.swapIn && Date.now() < S.swapIn.until) {
    const hit = await invoke('check_proof', { id: r.id, uids: [S.swapIn.token] }).catch(() => null);
    if (hit) { S.swapIn = null; r.handover = true; return admit(r); }
  }
  // Já passou por esta sala? O pedido traz só uma prova presa a esta oferta; quem confere é o Rust,
  // contra os identificadores guardados (que nunca passam pelo relay).
  const saved = curSaved();
  if (r.proof && saved && saved.members.length) {
    r.uid = (await invoke('check_proof', { id: r.id, uids: saved.members.map(m => m.uid) }).catch(() => null)) || '';
  }
  // Caiu e voltou: a conexão velha dele pode ainda constar aqui; tira antes, para não virar "Nome (2)".
  if (r.uid) await Promise.all([...S.peers].filter(([, p]) => p.uid === r.uid).map(([pid]) => dropPeer(pid)));
  return admit(r);
});

// ---------- recados da sala ----------
// Anfitrião -> convidado. Os envios de cada pessoa saem em fila, na ordem.
function sendPeer(id, obj) {
  const p = S.peers.get(id); if (!p || !p.open) return;
  const text = JSON.stringify(obj);
  p.q = p.q.then(() => invoke('ctl_send', { name: id, text })).catch(() => {});
}
function broadcast(obj, except) { for (const id of S.peers.keys()) if (id !== except) sendPeer(id, obj); }
function sendHost(obj) { if (S.guestDc && S.guestDc.readyState === 'open') S.guestDc.send(JSON.stringify(obj)); }
// Herdeiro: quem está há mais tempo na sala assume se o anfitrião sair ou cair.
// Herdeiro: quem tem a rede mais aberta (nota do teste de rede); no empate, quem está há mais tempo.
function heirId() {
  let best = null, bestScore = -1;
  for (const [id, p] of S.peers) if (p.open && p.state === 'connected' && (p.score || 0) > bestScore) { best = id; bestScore = p.score || 0; }
  return best;
}
function pushRoster() {
  if (S.role !== 'host') return;
  const heir = heirId();
  broadcast({ t: 'roster', members: roster().filter(m => m.host || m.open || m.off).map(({ id, name, host, live, off }) => ({ id, name, host: !!host, live: !!live, off: !!off, heir: id === heir })) });
  // Só o herdeiro recebe a lista de quem já passou pela sala (com os identificadores), pelo canal cifrado,
  // para reconhecer quem volta quando ele assumir. Inclui o próprio anfitrião.
  if (heir) {
    const r = curSaved();
    const members = [...(r ? r.members : []), { uid: myUid, name: myName(), av: myAv }].filter(m => m.uid !== S.peers.get(heir).uid);
    sendPeer(heir, { t: 'heir', name: S.room.name, members });
  }
  refresh();
}
function refresh() { renderPeers(); syncStreams(); }

listen('ctl-open', ({ payload: id }) => {
  const p = S.peers.get(id); if (S.role !== 'host' || !p || p.open) return;
  p.open = true;
  sendPeer(id, { t: 'hello', you: id, room: S.room.name, code: S.room.code });
  for (const [who, av] of S.avs) if (av && who !== id) sendPeer(id, { t: 'av', id: who, av });
  if (S.avs.get(id)) broadcast({ t: 'av', id, av: S.avs.get(id) }, id);
  pushRoster();
});
listen('ctl-msg', ({ payload: [id, text] }) => {
  const p = S.peers.get(id); if (S.role !== 'host' || !p) return;
  let m; try { m = JSON.parse(text); } catch { return; }
  // O identificador do PC chega só por aqui (canal cifrado de ponta a ponta), nunca pelo relay.
  if ((m.t === 'hi' || m.t === 'net') && Number.isInteger(m.score)) { const s = Math.max(0, Math.min(3, m.score)); if (s !== p.score) { p.score = s; pushRoster(); } }
  if (m.t === 'hi' && /^[0-9a-f]{32}$/.test(m.uid || '') && !p.uid) { p.uid = m.uid; if (p.state === 'connected') { rememberMember(p.uid, id, S.avs.get(id) || p.av); pushRoster(); } }
  // Quem me passou a sala manda a lista de quem já tinha passado por ela (só ele pode, e uma vez).
  if (m.t === 'handover' && p.handover && Array.isArray(m.members)) {
    p.handover = false;
    const r = curSaved();
    if (r) {
      for (const x of m.members.slice(0, 48)) {
        if (!x || !/^[0-9a-f]{32}$/.test(x.uid) || x.uid === myUid || r.members.some(y => y.uid === x.uid)) continue;
        r.members.push({ uid: x.uid, name: String(x.name || '').slice(0, 32), av: okAv(x.av) });
      }
      saveRooms();
    }
  }
  if (m.t === 'live') { p.live = !!m.on; if (!p.live) stopPull(id); pushRoster(); }
  if (m.t === 'bye') dropPeer(id, 'saiu');
  if (m.t === 'av') { const av = okAv(m.av); S.avs.set(id, av); rememberMember(p.uid, id, av); broadcast({ t: 'av', id, av }, id); renderPeers(); labelTiles(); }
  if (m.t === 'fb') {
    const r = { t: 'fb', from: id, loss: +m.loss || 0, fz: +m.fz || 0, jb: +m.jb || 0 };
    if (m.to === HOST) onFb(r); else if (S.peers.has(m.to)) sendPeer(m.to, r);
  }
  if (m.t === 'sig') {
    m.from = id; // quem mandou é quem o canal diz que é, não o que veio escrito
    if (m.to === HOST) onSig(m);
    else if (m.to === '@relay') { if (m.kind === 'answer' && S.pulls.has(id)) invoke('relay_pull_answer', { source: id, sdp: String(m.sdp) }).catch(() => {}); }
    else if (S.peers.has(m.to)) sendPeer(m.to, m);
  }
  // Um convidado não conseguiu ver outro direto: repasso a tela pelo meu Lume.
  if (m.t === 'relayreq') {
    const of = String(m.of);
    if (of !== id && S.peers.has(of) && S.peers.get(of).live) {
      relayFor(of, id, String(m.sdp)).then(ans => sendPeer(id, { t: 'sig', kind: 'answer', from: of, sdp: ans })).catch(() => {});
    }
  }
});
listen('peer-state', ({ payload: [id, st] }) => {
  if (S.role !== 'host') return; // no convidado esses avisos são de quem assiste a tela dele
  const p = S.peers.get(id); if (!p) return;
  p.state = st;
  // (pushRoster também atualiza a lista que o herdeiro guarda, com quem acabou de entrar)
  if (st === 'connected') { toast(`${id} entrou`); rememberMember(p.uid, id, S.avs.get(id) || p.av); pushRoster(); }
  if (st === 'failed' || st === 'closed') return dropPeer(id, st === 'failed' ? 'não conseguiu conectar' : 'saiu');
  renderPeers();
});

// Convidado: o anfitrião trocou o código. Passo a usar o novo, senão eu não voltaria depois de uma
// queda e, se assumisse a sala, a abriria com o código antigo. Devolve se mudou.
function adoptCode(c) {
  const code = normCode(c);
  if (!/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/.test(code) || code === S.joinCode) return false;
  const saved = roomByCode(S.joinCode);
  if (saved) { if (roomByCode(code)) rooms = rooms.filter(r => r !== saved); else saved.code = code; }
  S.joinCode = code; if (S.room) S.room.code = code;
  saveRooms(); return true;
}
function onHostMsg(text) {
  let m; try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'code' && adoptCode(m.code)) toast('O anfitrião trocou o código da sala. O novo já está salvo aqui.', 5000);
  if (m.t === 'hello') {
    adoptCode(m.code); // (trocado enquanto eu entrava)
    S.me = String(m.you); S.room = { name: String(m.room || 'Sala').slice(0, 40), code: S.joinCode }; rememberRoom(S.joinCode, S.room.name, 'guest'); render();
    // Entrei na sala que eu mesmo passei adiante: entrego ao novo anfitrião a lista de quem já passou por ela.
    if (S.handover) { sendHost({ t: 'handover', members: S.handover.members }); S.handover = null; }
    if (S.sharing) sendHost({ t: 'live', on: true }); // voltei transmitindo (queda ou troca de anfitrião)
  }
  if (m.t === 'roster' && Array.isArray(m.members)) S.members = m.members.slice(0, 48).map(x => ({ id: String(x.id), name: String(x.name), host: !!x.host, live: !!x.live && !x.off, off: !!x.off, heir: !!x.heir }));
  if (m.t === 'heir' && Array.isArray(m.members)) S.heirPkg = { name: String(m.name || 'Sala').slice(0, 40), members: m.members.slice(0, 48).filter(x => x && /^[0-9a-f]{32}$/.test(x.uid)).map(x => ({ uid: x.uid, name: String(x.name || '').slice(0, 32), av: okAv(x.av) })) };
  if (m.t === 'av') { S.avs.set(String(m.id), okAv(m.av)); labelTiles(); }
  if (m.t === 'sig') onSig(m);
  if (m.t === 'fb') onFb({ from: String(m.from), loss: +m.loss || 0, fz: +m.fz || 0, jb: +m.jb || 0 });
  if (m.t === 'kick' || m.t === 'closed') { S.bye = m.t; S.byeHeir = m.heir ? String(m.heir) : null; }
  if (S.me) refresh();
}

// Oferta/resposta de uma conexão entre dois participantes.
function sendSig(to, kind, sdp) {
  const m = { t: 'sig', to, kind, sdp };
  if (S.role === 'host') sendPeer(to, { ...m, from: HOST }); else sendHost(m);
}
async function onSig(m) {
  if (m.kind === 'offer') {
    // Alguém quer ver a minha tela. (Do anfitrião os convidados já recebem pela conexão de entrada.)
    if (S.role !== 'guest' || !S.sharing) return;
    try { sendSig(m.from, 'answer', await invoke('accept_viewer', { name: String(m.from), offerSdp: String(m.sdp) })); } catch {}
  }
  if (m.kind === 'answer') {
    const st = S.streams.get(m.from);
    if (st && st.pc && st.pc.signalingState === 'have-local-offer') st.pc.setRemoteDescription({ type: 'answer', sdp: String(m.sdp) }).catch(() => {});
  }
}

// ---------- telas (grade) ----------
function toggleFs(el) {
  if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
  try { el.requestFullscreen({ navigationUI: 'hide' }).catch(() => el.requestFullscreen().catch(() => {})); }
  catch { el.requestFullscreen && el.requestFullscreen(); }
}
function makeTile(id) {
  const el = document.createElement('div');
  el.className = 'tile'; el.dataset.id = id;
  const pipBtn = PIP_OK ? `<button data-a="pip" title="Picture-in-Picture">${ico('pip')}</button>` : '';
  el.innerHTML = id === SELF
    ? `<video autoplay playsinline muted></video><div class="self"><div><b>Você está transmitindo</b><br><span class="what"></span></div></div>
       <div class="tl"><span class="chip"><span class="dot live"></span><span class="res">—</span></span></div>
       <div class="tb"><button data-a="preview" title="Mostrar/ocultar a prévia da sua tela">${ico('eye')}</button>${pipBtn}<button data-a="focus" title="Destacar">${ico('focus')}</button><button data-a="fs" title="Tela cheia">${ico('fs')}</button></div>`
    : `<video autoplay playsinline></video>
       <div class="tl"><div class="av"></div><span class="chip"><span class="who"></span><span class="res mute"></span></span></div>
       <div class="tb"><button data-a="mute" title="Silenciar esta tela">${ico('vol')}</button><input type="range" min="0" max="100" value="100" title="Volume desta tela">
       ${pipBtn}<button data-a="focus" title="Destacar">${ico('focus')}</button><button data-a="fs" title="Tela cheia">${ico('fs')}</button></div>`;
  const v = el.querySelector('video');
  const pipEl = el.querySelector('[data-a=pip]');
  if (pipEl) {
    v.addEventListener('enterpictureinpicture', () => { pipEl.classList.add('on'); pipEl.title = 'Sair do Picture-in-Picture'; });
    v.addEventListener('leavepictureinpicture', () => { pipEl.classList.remove('on'); pipEl.title = 'Picture-in-Picture'; });
  }
  let clickT = null;
  el.onclick = e => {
    const b = e.target.closest('[data-a]');
    if (e.target.closest('input')) return;
    if (b && b.dataset.a === 'preview') { setPreview(!S.preview); return; }
    if (b && b.dataset.a === 'mute') { v.muted = !v.muted; b.classList.toggle('off', v.muted); b.innerHTML = ico(v.muted ? 'volOff' : 'vol'); b.title = v.muted ? 'Ativar som desta tela' : 'Silenciar esta tela'; return; }
    if (b && b.dataset.a === 'pip') {
      if (document.pictureInPictureElement === v) return void document.exitPictureInPicture().catch(() => {});
      if (!v.srcObject || v.readyState < 1) return toast('Aguarde o vídeo carregar para abrir em Picture-in-Picture');
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      v.requestPictureInPicture().catch(() => toast('Não foi possível abrir o Picture-in-Picture'));
      return;
    }
    if (b && b.dataset.a === 'focus') { S.focus = S.focus === id ? null : id; layoutTiles(); return; }
    if (b && b.dataset.a === 'fs') return void toggleFs(el);
    if (document.fullscreenElement === el) return;
    // Aguarda um instante para o duplo clique ir direto para tela cheia sem refazer a grade antes.
    clearTimeout(clickT);
    clickT = setTimeout(() => { S.focus = S.focus === id ? null : id; layoutTiles(); }, 200);
  };
  el.ondblclick = e => {
    if (e.target.closest('.tb')) return;
    clearTimeout(clickT);
    toggleFs(el);
  };
  // Em tela cheia, oculta os controles e o cursor após 2,2 s parado (deixa o vídeo em overlay de hardware).
  let idleT = null;
  const wake = () => {
    clearTimeout(idleT);
    el.classList.remove('idle');
    if (document.fullscreenElement === el) idleT = setTimeout(() => { if (document.fullscreenElement === el) el.classList.add('idle'); }, 2200);
  };
  el.addEventListener('mousemove', wake);
  el._wakeFs = wake;
  el._clearIdle = () => { clearTimeout(idleT); el.classList.remove('idle'); };
  const vol = el.querySelector('input');
  if (vol) vol.oninput = () => { v.volume = vol.value / 100; };
  return el;
}
function attach(st) {
  const v = st.el.querySelector('video'); if (!v) return;
  if (v.srcObject !== st.ms) v.srcObject = st.ms;
  v.play().catch(() => {});
}
function labelTiles() {
  for (const [id, st] of S.streams) {
    if (id === SELF) {
      const what = S.sharing || '';
      if (st._what !== what) { st._what = what; st.el.querySelector('.what').textContent = what; }
      continue;
    }
    const name = nameOf(id), av = avOf(id), key = name + '\0' + av;
    if (st._labelKey === key) continue;
    st._labelKey = key;
    st.el.querySelector('.who').textContent = name;
    st.el.querySelector('.av').innerHTML = avInner(name, av);
  }
}
function layoutTiles() {
  if (document.fullscreenElement) return;
  const box = $('tiles');
  if (S.focus && !S.streams.has(S.focus)) S.focus = null;
  [...box.children].forEach(el => { const st = S.streams.get(el.dataset.id); if (!st || st.el !== el) el.remove(); });
  for (const [id, st] of S.streams) { if (st.el.parentNode !== box) box.appendChild(st.el); st.el.classList.toggle('main', id === S.focus); }
  box.dataset.n = S.streams.size; box.classList.toggle('focus', !!S.focus);
  box.style.setProperty('--k', Math.max(1, S.streams.size - 1));
  // Grade: escolhe o número de colunas que deixa as telas (16:9) maiores no espaço que há.
  let cols = 1, best = 0;
  const n = S.streams.size, w = $('stage').clientWidth, h = $('stage').clientHeight;
  for (let c = 1; c <= n; c++) { const a = Math.min(w / c, (h / Math.ceil(n / c)) * 16 / 9); if (a > best) { best = a; cols = c; } }
  box.style.gridTemplateColumns = S.focus ? '' : `repeat(${cols},minmax(0,1fr))`;
  $('ph').hidden = S.streams.size > 0;
  labelTiles();
}

function closeStream(id) {
  const st = S.streams.get(id); if (!st) return;
  S.streams.delete(id); clearTimeout(st.timer);
  if (id === SELF) stopPreview(st);
  if (st.pc) st.pc.close();
  const v = st.el.querySelector('video');
  if (v) {
    if (document.pictureInPictureElement === v) document.exitPictureInPicture().catch(() => {});
    v.srcObject = null;
  }
  if (document.fullscreenElement === st.el) document.exitFullscreen().catch(() => {});
  if (st.el._clearIdle) st.el._clearIdle();
}
// Telas que eu vejo pelo anfitrião porque a conexão direta com quem transmite falhou.
S.relayed = new Set();
function failStream(id, st) {
  if (S.streams.get(id) !== st) return;
  closeStream(id); layoutTiles();
  // Primeira falha da conexão direta: passa a ver essa tela pelo anfitrião (que já fala com os dois).
  if (!st.relay) {
    S.relayed.add(id);
    toast(`Sem conexão direta com ${nameOf(id)}. Vendo pela retransmissão do anfitrião…`, 5000);
    return void setTimeout(() => { if (!S.streams.has(id)) syncStreams(); }, 300);
  }
  if (!S.failed.has(id)) toast(`Não foi possível ver a tela de ${nameOf(id)}. Tentando de novo…`, 5000);
  S.failed.set(id, Date.now());
}
async function openStream(id) {
  const st = { id, ms: new MediaStream(), pc: null, el: makeTile(id) };
  S.streams.set(id, st);
  // A tela do anfitrião já chega pela conexão de entrada do convidado.
  if (S.role === 'guest' && id === HOST) { st.ms = S.hostMs; st.viaHost = true; attach(st); return; }
  let forced = false; try { forced = localStorage.getItem('sl.forceRelay') === '1'; } catch {}
  st.relay = S.relayed.has(id) || (forced && id !== HOST);
  const pc = st.pc = recvPc();
  pc.ontrack = e => { st.ms.addTrack(e.track); tuneReceiver(e.receiver); attach(st); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(st.timer); S.failed.delete(id); }
    if (pc.connectionState === 'failed') failStream(id, st);
  };
  st.timer = setTimeout(() => { if (pc.connectionState !== 'connected') failStream(id, st); }, st.relay ? 30000 : 20000);
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await waitIce(pc);
    let sdp = pc.localDescription.sdp;
    if (S.streams.get(id) !== st) return;
    if (st.relay) {
      // Pelo anfitrião: ele puxa a tela de quem transmite e repassa para mim.
      if (S.role === 'host') {
        const ans = await relayFor(id, HOST, sdp);
        if (S.streams.get(id) === st) await pc.setRemoteDescription({ type: 'answer', sdp: ans });
      } else sendHost({ t: 'relayreq', of: id, sdp });
      return;
    }
    // Direto: abre no meu roteador as portas desta conexão, para quem transmite conseguir chegar aqui.
    if (!WEB) sdp = (await invoke('expose_offer', { sdp }).catch(() => null)) || sdp;
    if (S.streams.get(id) === st) sendSig(id, 'offer', sdp);
  } catch { failStream(id, st); }
}

// ---------- retransmissão (anfitrião) ----------
// O Lume nativo do anfitrião puxa a tela de quem transmite uma vez só e repassa os mesmos pacotes
// para cada pessoa que não conseguiu conexão direta (relay.rs).
S.pulls = new Map();
function ensurePull(of) {
  if (!S.pulls.has(of)) {
    const p = invoke('relay_pull_offer', { source: of }).then(offer => sendPeer(of, { t: 'sig', kind: 'offer', from: '@relay', sdp: offer }));
    p.catch(() => S.pulls.delete(of));
    S.pulls.set(of, p);
  }
  return S.pulls.get(of);
}
async function relayFor(of, viewer, sdp) {
  await ensurePull(of);
  return invoke('relay_viewer', { source: of, viewer, offerSdp: sdp });
}
function stopPull(of) { if (S.pulls.delete(of)) invoke('relay_stop', { source: of }).catch(() => {}); }
// Deixa a grade igual à sala: uma tela para cada pessoa que está transmitindo.
function syncStreams() {
  if (!S.role || !S.me) return;
  let changed = false;
  const want = new Set(roster().filter(m => m.live && m.id !== S.me && (S.role !== 'host' || m.open)).map(m => m.id));
  for (const id of [...S.streams.keys()]) if (id !== SELF && !want.has(id)) { closeStream(id); changed = true; }
  for (const id of [...S.failed.keys()]) if (!want.has(id)) S.failed.delete(id);
  for (const id of want) {
    if (S.streams.has(id)) continue;
    if (Date.now() - (S.failed.get(id) || 0) < 10000) continue; // falhou há pouco: espera antes de tentar de novo
    openStream(id); changed = true;
  }
  if (S.sharing && !S.streams.has(SELF)) { const st = { el: makeTile(SELF) }; S.streams.set(SELF, st); if (S.preview) startPreview(st); paintPreview(st); changed = true; }
  if (!S.sharing && S.streams.has(SELF)) { closeStream(SELF); changed = true; }
  if (changed) layoutTiles(); else labelTiles();
}

// ---------- prévia da minha tela ----------
// A prévia é uma conexão local com o próprio Lume: mostra exatamente o que os outros recebem
// (mesma imagem codificada), decodificada pela placa de vídeo. Desligada, fica só o quadro preto.
try { S.preview = localStorage.getItem('sl.preview') !== '0'; } catch { S.preview = true; }
const PREVIEW = '@preview';
async function startPreview(st) {
  if (st.pc || st.opening) return;
  st.opening = true;
  await S.prevStop; // parou e voltou a transmitir rápido: espera a prévia antiga fechar
  st.opening = false;
  if (S.streams.get(SELF) !== st || !S.preview || st.pc) return;
  const pc = st.pc = recvPc(true);
  st.ms = new MediaStream();
  pc.ontrack = e => { if (e.track.kind === 'video') { st.ms.addTrack(e.track); tuneReceiver(e.receiver); attach(st); } };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await waitIce(pc, 1500);
    const sdp = await invoke('accept_viewer', { name: PREVIEW, offerSdp: pc.localDescription.sdp });
    if (st.pc === pc) await pc.setRemoteDescription({ type: 'answer', sdp });
  } catch { if (st.pc === pc) { pc.close(); st.pc = null; } }
}
function stopPreview(st) {
  if (!st.pc) return;
  st.pc.close(); st.pc = null;
  const v = st.el.querySelector('video'); if (v) v.srcObject = null;
  S.prevStop = invoke('remove_peer', { name: PREVIEW }).catch(() => {});
}
function paintPreview(st) {
  st.el.querySelector('.self').hidden = S.preview;
  const b = st.el.querySelector('[data-a=preview]');
  b.classList.toggle('off', !S.preview);
  b.innerHTML = ico(S.preview ? 'eye' : 'eyeOff');
  b.title = S.preview ? 'Ocultar a prévia (economiza um pouco de placa de vídeo)' : 'Mostrar a prévia da sua tela';
}
function setPreview(on) {
  S.preview = on;
  try { localStorage.setItem('sl.preview', on ? '1' : '0'); } catch {}
  const st = S.streams.get(SELF); if (!st) return;
  on ? startPreview(st) : stopPreview(st);
  paintPreview(st);
}

// ---------- transmitir a minha tela ----------
listen('enc-stats', ({ payload: s }) => { S.enc = s; });
listen('enc-fallback', () => toast('A placa de vídeo não aceitou codificar; usando a CPU', 4000));

async function openPicker() {
  const [list, procs] = await Promise.all([invoke('list_sources'), invoke('list_processes').catch(() => [])]);
  const item = s => `<div class="src" data-id="${esc(s.id)}" data-title="${esc(s.title)}" data-pid="${s.pid || 0}" data-proc="${esc(s.process || '')}"><span class="ico">${ico(s.kind === 'monitor' ? 'monitor' : 'window', 18)}</span>
    <div><b>${esc(s.title)}</b>${s.process ? `<small>${esc(s.process)}</small>` : ''}</div></div>`;
  const call = procs.find(p => /^(discord|discordptb|discordcanary|teamspeak|ts3client_win64|skype|ms-teams|teams|zoom|whatsapp)\.exe$/i.test(p.name));
  sheet.innerHTML = `<h2>O que você quer transmitir?</h2><p>Captura nativa do Windows, sem barra de compartilhamento na tela.</p>
    <label>Telas</label><div class="srcs">${list.filter(s => s.kind === 'monitor').map(item).join('')}</div>
    <label>Janelas</label><div class="srcs">${list.filter(s => s.kind === 'window').map(item).join('') || '<div class="mute">Nenhuma janela aberta</div>'}</div>
    <label>Áudio</label>
    <div class="audio">
      <select id="aMode">
        <option value="app" id="aApp">Só o áudio da janela escolhida</option>
        <option value="except">PC inteiro, menos um programa (a call)</option>
        <option value="all">PC inteiro</option>
        <option value="none">Sem áudio</option>
      </select>
      <select id="aEx">${procs.map(p => `<option value="${p.pid}" ${call && p.pid === call.pid ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
    </div>
    <div class="mute" id="aHint"></div>
    <div class="act"><button class="btn ghost" id="x">Cancelar</button><button class="btn pri" id="go" disabled>Transmitir</button></div>`;
  $('x').onclick = closeModal;
  let pick = null;
  const sync = () => {
    const win = pick && pick.dataset.id.startsWith('w:');
    $('aApp').disabled = !win;
    if (!win && $('aMode').value === 'app') $('aMode').value = call ? 'except' : 'all';
    $('aEx').hidden = $('aMode').value !== 'except';
    const m = $('aMode').value;
    $('aHint').textContent = m === 'app' ? `Só o som de ${pick.dataset.proc || 'este programa'} vai junto. A call não volta como eco.`
      : m === 'except' ? 'Tudo que toca no PC vai junto, menos o programa escolhido e as telas que você assiste no Lume. Se a voz da call ainda vazar, escolha aqui o programa por onde ela sai (ex.: um mixer como Sonar ou Voicemeeter).'
      : m === 'all' ? 'Atenção: se você estiver numa call, as pessoas vão ouvir a própria voz de volta.' : '';
  };
  sheet.querySelectorAll('.src').forEach(el => el.onclick = () => {
    sheet.querySelectorAll('.src').forEach(x => x.classList.toggle('sel', x === el));
    pick = el; $('go').disabled = false;
    $('aMode').value = el.dataset.id.startsWith('w:') ? 'app' : (call ? 'except' : 'all');
    sync();
  });
  $('aMode').onchange = sync;
  $('go').onclick = async () => {
    const mode = $('aMode').value;
    const pid = mode === 'app' ? Number(pick.dataset.pid) : mode === 'except' ? Number($('aEx').value) : 0;
    try {
      await invoke('set_quality', { quality: S.q });
      await invoke('start_share', { sourceId: pick.dataset.id, title: pick.dataset.title });
      try { await invoke('set_audio', { sel: { mode, pid } }); }
      catch (err) { toast('Vídeo ok, mas o áudio falhou: ' + err); }
      S.sharing = pick.dataset.title; closeModal();
      $('share').innerHTML = `${ico('stop')}Parar`; $('share').className = 'btn red inRoom';
      announceLive();
    } catch (err) { toast(String(err)); }
  };
  sync();
  modal.classList.add('show');
}
function announceLive() {
  if (S.role === 'host') pushRoster();
  else { sendHost({ t: 'live', on: !!S.sharing }); refresh(); }
}
function stopShare() {
  if (S.sharing) {
    invoke('stop_share').catch(() => {});
    if (S.role === 'guest') invoke('drop_viewers').catch(() => {});
  }
  const was = S.sharing; S.sharing = null; S.enc = null; S.fb.clear(); S.rate = 0;
  $('share').innerHTML = `${ico('share')}Compartilhar tela`; $('share').className = 'btn pri inRoom';
  if (was) announceLive();
}
$('share').onclick = () => S.sharing ? stopShare() : WEB ? webShare() : openPicker();
// Versão web: o próprio navegador mostra a escolha de tela, janela ou aba.
async function webShare() {
  try {
    await invoke('set_quality', { quality: S.q });
    const title = await invoke('start_share_web');
    S.sharing = title || 'Tela';
    $('share').innerHTML = `${ico('stop')}Parar`; $('share').className = 'btn red inRoom';
    announceLive();
  } catch (err) {
    if (!/NotAllowed|AbortError|Permission/i.test(String(err && err.name || err))) toast(String(err && err.message || err), 5000);
  }
}
listen('share-ended', () => { if (S.sharing) stopShare(); }); // a pessoa clicou em "Parar" na barra do navegador

// ---------- entrar como convidado ----------
let joinProgress = null;
listen('join-progress', e => { if (joinProgress) joinProgress(e.payload); });
async function guestStart() {
  const code = $('jCode').value.trim();
  const name = $('jName').value.trim() || 'Convidado';
  if (code.replace(/[^a-z0-9]/gi, '').length !== 12) return toast('O código tem 12 letras e números');
  if ($('go').disabled) return;
  const saved = roomByCode(normCode(code));
  if ($('jStatus')) $('jStatus').dataset.saved = saved ? '1' : '';
  $('meName').value = name; $('meName').oninput();
  $('go').disabled = true; $('jCode').disabled = true; $('jName').disabled = true;
  $('jStatus').textContent = 'Preparando a conexão…';
  const unlock = () => { if ($('jStatus')) { $('go').disabled = false; $('jCode').disabled = false; $('jName').disabled = false; } };
  if (typeof RTCPeerConnection === 'undefined') {
    unlock(); $('jStatus').textContent = '';
    return toast('Este navegador está com o WebRTC desligado (alguma extensão de privacidade ou configuração). Sem ele não dá para entrar: use o Chrome, Edge ou Firefox sem essas extensões.', 9000);
  }
  let pc;
  try {
    pc = recvPc();
  } catch (err) {
    unlock(); $('jStatus').textContent = '';
    return toast('O navegador não deixou abrir a conexão: ' + String(err && err.message || err), 8000);
  }
  const dc = pc.createDataChannel('ctl');
  const ms = new MediaStream();
  dc.onopen = () => dc.send(JSON.stringify({ t: 'hi', uid: myUid, score: S.netScore }));
  dc.onmessage = e => { if (S.guestPc === pc && typeof e.data === 'string') onHostMsg(e.data); };
  // O canal fecha na hora quando o anfitrião remove a pessoa ou fecha a sala.
  dc.onclose = () => { if (S.role === 'guest' && S.guestPc === pc) lost(); };
  pc.ontrack = e => { ms.addTrack(e.track); tuneReceiver(e.receiver); const st = S.streams.get(HOST); if (st) attach(st); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { toast('Conectado'); closeModal(); }
    if (pc.connectionState === 'failed') toast(turn ? 'Não foi possível conectar, nem pelo servidor TURN. Confira em "Servidor TURN" se ele responde.' : 'Não foi possível conectar direto (rede com NAT restritivo). Um servidor TURN resolve isso.', 6000);
    if (['failed', 'closed'].includes(pc.connectionState) && S.role === 'guest' && S.guestPc === pc) lost();
  };
  try {
    // (com tempo limite: se o navegador travar aqui, aparece o motivo em vez de carregar para sempre)
    await Promise.race([(async () => { await pc.setLocalDescription(await pc.createOffer()); await waitIce(pc); })(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('o navegador não terminou de preparar a conexão em 15 s')), 15000))]);
    if (!/m=video/.test(pc.localDescription.sdp || '')) throw new Error('o navegador não aceita receber vídeo por WebRTC');
  } catch (err) {
    pc.close(); unlock(); if ($('jStatus')) $('jStatus').textContent = '';
    return toast('Não deu para preparar a conexão: ' + String(err && err.message || err), 8000);
  }
  S.guestPc = pc; S.guestDc = dc; S.hostMs = ms;
  const waitMsg = saved ? `Chamando ${saved.name}… Se o anfitrião ainda não abriu a sala, fica esperando.` : 'Procurando a sala…';
  if ($('jStatus')) $('jStatus').textContent = waitMsg;
  // Versão web: mostra quantos servidores de encontro responderam e há quanto tempo está esperando.
  joinProgress = p => {
    if (!$('jStatus') || S.guestPc !== pc) return;
    const relays = p.online ? `${p.online} de ${p.total} servidores de encontro respondendo.` : `Conectando aos servidores de encontro… (${p.secs} s)`;
    const late = !saved && p.online && p.secs >= 25 ? ' Ainda sem resposta: confira o código e se a sala do anfitrião está aberta.' : '';
    $('jStatus').textContent = p.online ? `${relays} ${saved ? `Chamando ${saved.name}…` : 'Procurando a sala…'} (${p.secs} s)${late}` : relays;
  };
  try {
    // Voltando para a sala que eu passei adiante: a prova vai com a senha da troca.
    const ho = S.handover && Date.now() - S.handover.at < 110000 ? S.handover : null;
    const res = await invoke('join_room', { code, name, av: myAv, uid: ho ? ho.token : myUid, offerSdp: pc.localDescription.sdp, score: S.netScore });
    if (res && typeof res === 'object' && res.swap) {
      // A rede do anfitrião não recebe conexões e a minha recebe: eu abro a sala e ele entra.
      pc.close(); if (S.guestPc === pc) S.guestPc = S.guestDc = S.hostMs = null;
      const roomName = String(res.swap.name || '').slice(0, 40) || 'Sala';
      S.swapIn = { token: String(res.swap.token), until: Date.now() + 120000 };
      closeModal();
      await openRoom(roomName, normCode(code));
      if (S.role === 'host') toast('A rede de quem criou a sala não recebe conexões, então ela passou para você. Agora você é o anfitrião.', 7000);
      return;
    }
    const sdp = String(res);
    await pc.setRemoteDescription({ type: 'answer', sdp });
    S.joinCode = normCode(code);
    S.room = { name: (roomByCode(S.joinCode) || {}).name || '', code: S.joinCode };
    S.role = 'guest'; render(); closeModal(); toast('Sala encontrada. Conectando…');
  } catch (err) {
    pc.close(); if (S.guestPc === pc) S.guestPc = S.guestDc = S.hostMs = null;
    if (String(err) !== 'Cancelado') toast(String(err), 5000);
    // Não consegui voltar para a sala: a transmissão que tinha ficado ligada para a volta para.
    if (S.sharing && !S.role && String(err) !== 'Cancelado') stopShare();
    if ($('jStatus')) { $('jStatus').textContent = ''; $('go').disabled = false; $('jCode').disabled = false; $('jName').disabled = false; }
  }
}

// Saí da sala sem querer: se foi expulso ou a sala fechou, avisa; se a conexão caiu, volta sozinho
// (o código basta, então ninguém precisa clicar em nada).
function lost() {
  const bye = S.bye, code = S.joinCode, me = S.me, pkg = S.heirPkg;
  // Quem assume: o que o anfitrião indicou ao sair ou, se ele caiu, o herdeiro da última lista.
  const heir = bye === 'closed' ? S.byeHeir : bye ? null : (S.members.find(m => m.heir) || {}).id;
  const heirName = heir && (S.members.find(m => m.id === heir) || {}).name;
  // Se vou voltar para a sala (queda ou troca de anfitrião), minha transmissão continua.
  leave(bye !== 'kick' && !!code && !(bye === 'closed' && !heir));
  if (bye === 'kick') return toast('O anfitrião removeu você da sala', 5000);
  if (!code) return toast('A conexão com a sala caiu', 5000);
  if (heir && heir === me && pkg) {
    const becomeHost = () => {
      // Eu viro o anfitrião: mesmo código, e quem já estava na sala volta sozinho.
      const r = rememberRoom(code, pkg.name, 'host');
      for (const m of pkg.members) if (m.uid !== myUid && !r.members.some(x => x.uid === m.uid)) r.members.push(m);
      saveRooms();
      toast('O anfitrião saiu. Agora você é o anfitrião da sala.', 5000);
      openRoom(pkg.name, code);
    };
    // (espera o leave() terminar de fechar a conexão antiga antes de abrir a sala de novo)
    if (bye === 'closed') return setTimeout(() => { if (!S.role) becomeHost(); }, 600);
    // Caiu sem aviso: pode ter sido só a MINHA conexão. Tenta voltar ao anfitrião de antes;
    // se ninguém responder em alguns segundos, ele caiu mesmo e eu assumo.
    toast('A conexão caiu. Reconectando…', 4000);
    setTimeout(() => {
      if (S.role) return;
      openModal('join'); $('jCode').value = code; guestStart();
      setTimeout(() => {
        if (S.role) return; // o anfitrião antigo respondeu
        invoke('cancel_join').catch(() => {}); closeModal();
        setTimeout(() => { if (!S.role) becomeHost(); }, 800);
      }, 9000);
    }, 1000);
    return;
  }
  if (bye === 'closed' && !heir) return toast('O anfitrião fechou a sala', 5000);
  toast(heir ? `${heirName || 'Outra pessoa'} agora é o anfitrião. Reconectando…` : 'A conexão caiu. Reconectando…', 4000);
  // Quem assume leva uns segundos para reabrir a sala; o pedido de entrada fica se repetindo até lá.
  setTimeout(() => { if (S.role) return; openModal('join'); $('jCode').value = code; guestStart(); }, heir ? 2500 : 1500);
}

// ---------- painel de qualidade (da minha transmissão) ----------
document.querySelectorAll('.seg').forEach(seg => seg.onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  const k = seg.dataset.k;
  S.q[k] = k === 'pri' ? b.dataset.v : +b.dataset.v;
  qualityChanged();
});
$('br').oninput = () => { S.q.br = +$('br').value; paintRate(); };
$('br').onchange = qualityChanged;
function qualityChanged() { invoke('set_quality', { quality: S.q }).catch(err => toast(String(err))); S.rate = 0; adapt(); }

// ---------- qualidade automática ----------
// Quem assiste manda a cada 2 s como a imagem está chegando (perda de pacotes e atraso do buffer).
// Quem transmite ajusta o bitrate pelo pior relato: baixa quando a rede de alguém continua ruim e
// sobe devagar quando todos estão bem, sem passar do máximo escolhido. O encoder muda na hora.
S.fb = new Map(); S.rate = 0; S.hold = 0; S.sent = -1;
try { S.auto = localStorage.getItem('sl.auto') !== '0'; } catch { S.auto = true; }
function feedback(id, a, b) {
  if (!a || !b || id === SELF || b.recv == null || a.recv == null) return;
  const recv = b.recv - a.recv, lost = Math.max(0, b.lost - a.lost);
  if (recv + lost < 20) return; // tela parada: pouco para medir
  const r = { t: 'fb', to: id, loss: +(lost / (recv + lost)).toFixed(3), fz: Math.max(0, b.fz - a.fz), jb: b.jbe > a.jbe ? Math.round((b.jbd - a.jbd) / (b.jbe - a.jbe) * 1000) : 0 };
  if (S.role === 'host') sendPeer(id, { ...r, from: HOST });
  else sendHost(r);
}
function onFb(r) { if (S.sharing) S.fb.set(r.from, { ...r, at: Date.now() }); }
function adapt() {
  const max = S.q.br * 1000;
  // Nunca abaixo disto: menos que isso a imagem vira borrão e não compensa.
  const floor = Math.min(max, Math.max(1500, max * 0.3));
  let target = 0;
  if (S.auto && S.sharing) {
    const now = Date.now();
    // Cada relato conta uma vez só (antes, o mesmo relato ruim cortava o bitrate várias vezes).
    const news = [...S.fb.values()].filter(f => !f.used && now - f.at < 7000);
    news.forEach(f => { f.used = true; });
    const fresh = [...S.fb.values()].filter(f => now - f.at < 7000);
    let cur = S.rate || max;
    // Só perda de pacotes e atraso da rede contam. "Travadas" ficam de fora: vídeo e tela parada
    // têm pausas naturais entre quadros, e elas eram lidas como rede ruim.
    const bad = news.some(f => f.loss > 0.04 || f.jb > 350);
    S.badRun = bad ? (S.badRun || 0) + 1 : news.length ? 0 : (S.badRun || 0);
    if (S.badRun >= 2) { cur = Math.max(floor, cur * 0.8); S.hold = now; S.badRun = 0; } // ruim de novo: aí sim baixa
    else if (!bad && fresh.every(f => f.loss < 0.02 && f.jb < 200) && now - S.hold > 4000) cur = Math.min(max, cur * 1.12);
    S.rate = Math.round(Math.min(cur, max));
    target = S.rate >= max ? 0 : S.rate;
  } else S.rate = 0;
  if (target !== S.sent) { S.sent = target; invoke('set_bitrate', { kbps: target }).catch(() => {}); }
  paintRate();
}
function paintRate() {
  $('autoSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.v === '1') === S.auto));
  $('brl').textContent = S.auto ? 'Bitrate máx.' : 'Bitrate';
  const now = S.auto && S.sharing && S.rate && S.rate < S.q.br * 1000;
  $('brv').textContent = now ? `${(S.rate / 1000).toFixed(1)} de ${S.q.br} Mbps` : `${S.q.br} Mbps`;
  $('brv').title = now ? 'Reduzido automaticamente porque a conexão de alguém está engasgando' : '';
}
$('autoSeg').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  S.auto = b.dataset.v === '1';
  try { localStorage.setItem('sl.auto', S.auto ? '1' : '0'); } catch {}
  S.rate = 0; adapt();
};
setInterval(adapt, 2000);
paintRate();

// ---------- modo de compatibilidade da placa de vídeo ----------
// Para PCs em que transmitir deixa a tela chuviscada ou o app pesado (ver win.rs).
S.compat = false;
function paintCompat() { $('compatSeg').querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.v === '1') === S.compat)); }
if (WEB) { if ($('compatRow')) $('compatRow').hidden = true; }
else invoke('get_compat').then(on => { S.compat = !!on; paintCompat(); }).catch(() => {});
if ($('compatSeg')) $('compatSeg').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const on = b.dataset.v === '1'; if (on === S.compat) return;
  try { await invoke('set_compat', { on }); } catch (err) { return toast(String(err)); }
  S.compat = on; paintCompat();
  toast(on ? 'Modo compatível ligado. Vale na próxima vez que você transmitir; feche e abra o Lume para valer por completo.'
    : 'Modo normal. Vale na próxima vez que você transmitir; feche e abra o Lume para valer por completo.', 7000);
};

// ---------- sair ----------
// keepShare: saída por queda ou troca de anfitrião, em que a pessoa volta sozinha para a sala.
// A transmissão dela continua; quem assiste reconecta quando ela voltar.
function leave(keepShare = false) {
  if (keepShare !== true) keepShare = false; // (leave também é usado direto como evento de clique)
  const was = S.role;
  if (was === 'guest') sendHost({ t: 'bye' });
  if (was === 'host') {
    // Sair passa a sala para quem está há mais tempo nela (se houver alguém).
    const heir = heirId();
    broadcast({ t: 'closed', heir });
    if (heir) { const r = curSaved(); if (r) { r.role = 'guest'; saveRooms(); } toast(`${heir} agora é o anfitrião da sala`); }
  }
  if (!keepShare) stopShare();
  for (const id of [...S.streams.keys()]) closeStream(id);
  // O anfitrião espera o aviso "sala fechada" sair antes de derrubar as conexões.
  if (was) setTimeout(() => { if (!S.role) invoke('close_room', { keepShare: !!(keepShare && S.sharing) }).catch(() => {}); }, was === 'host' ? 400 : 0);
  S.peers.clear(); S.members = []; S.avs.clear(); S.failed.clear(); S.relayed.clear(); S.pulls.clear();
  if (S.guestPc) S.guestPc.close();
  S.guestPc = S.guestDc = S.hostMs = null; S.role = null; S.room = null; S.joinCode = null; S.bye = null; S.byeHeir = null; S.heirPkg = null; S.me = null; S.focus = null;
  layoutTiles(); render();
}
$('leave').onclick = leave;

// ---------- estatísticas (1x por segundo) ----------
async function readStats(pc, prev) {
  const r = await pc.getStats(); const out = { t: performance.now() };
  // Passando por um servidor TURN (o meu ou o do outro lado)?
  const tr = [...r.values()].find(s => s.type === 'transport' && s.selectedCandidatePairId), pair = tr && r.get(tr.selectedCandidatePairId);
  out.turn = !!pair && [pair.localCandidateId, pair.remoteCandidateId].some(i => (r.get(i) || {}).candidateType === 'relay');
  r.forEach(s => {
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') out.rtt = s.currentRoundTripTime;
    if (s.type === 'inbound-rtp' && s.kind === 'video') { out.bytes = s.bytesReceived; out.fps = s.framesPerSecond; out.w = s.frameWidth; out.h = s.frameHeight; out.lost = s.packetsLost; out.recv = s.packetsReceived; out.fz = s.freezeCount || 0; out.jbd = s.jitterBufferDelay || 0; out.jbe = s.jitterBufferEmittedCount || 0; }
  });
  if (prev && out.bytes != null && prev.bytes != null) out.kbps = (out.bytes - prev.bytes) * 8 / (out.t - prev.t);
  return out;
}

setInterval(async () => {
  if (!S.role) return;
  syncStreams(); // também tenta de novo as telas que falharam
  for (const [id, st] of S.streams) {
    const res = st.el.querySelector('.res');
    if (id === SELF) { res.textContent = S.enc ? `${S.enc.width}×${S.enc.height} · ${S.enc.fps >= 1 ? Math.round(S.enc.fps) + ' fps' : 'tela parada'} · ${S.enc.encoder}` : 'iniciando…'; continue; }
    const pc = st.viaHost ? S.guestPc : st.pc; if (!pc) continue;
    const prev = st.stats;
    st.stats = await readStats(pc, prev).catch(() => prev);
    feedback(id, prev, st.stats);
    const s = st.stats;
    // Tela parada não manda quadros novos (o vídeo segue certo): diz isso em vez de "0 fps".
    res.textContent = s && s.w ? ` · ${s.w}×${s.h} · ${s.fps >= 1 ? Math.round(s.fps) + ' fps' : 'tela parada'}` : ' · conectando…';
  }
  // O painel Conexão mostra a tela destacada (ou a primeira que estou assistindo).
  const watched = [...S.streams].filter(([id]) => id !== SELF);
  const cur = (watched.find(([id]) => id === S.focus) || watched[0] || [])[1];
  const s = cur && cur.stats;
  const n = S.role === 'host' ? [...S.peers.values()].filter(p => p.state === 'connected').length : S.members.filter(m => !m.off).length - 1;
  const ok = S.role === 'host' ? n > 0 : S.guestPc && S.guestPc.connectionState === 'connected';
  $('connState').textContent = S.role === 'host' ? (n ? `● ${n} conectado${n > 1 ? 's' : ''}` : 'ninguém conectado') : ok ? (!s ? '● conectada' : s.turn ? '● pelo servidor TURN' : '● direta') : 'conectando…';
  $('connState').style.color = ok ? 'var(--good)' : '';
  const lat = s && s.rtt != null ? Math.round(s.rtt * 1000 / 2 + 30) : null; // ~ rede (meio RTT) + captura/encode/decode
  $('sLat').textContent = lat != null ? lat + ' ms' : '—';
  const kbps = s && s.kbps != null ? s.kbps : S.enc ? S.enc.kbps : null;
  $('sBr').textContent = kbps != null ? (kbps / 1000).toFixed(1) + ' M' : '—';
  const loss = s && s.recv ? 100 * s.lost / (s.lost + s.recv) : null;
  $('sLoss').textContent = loss != null ? loss.toFixed(1) + '%' : '—';
}, 1000);

// ---------- versão nova ----------
// Só consulta a página pública de lançamentos do projeto; nada sobre você é enviado.
function newer(a, b) {
  const p = v => String(v).replace(/^v/, '').split(/[.-]/).map(x => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
// upd: 'ready' = avisada, 'busy' = baixando ou trocando, 'done' = baixada e conferida, 'web' = falhou
// aqui, baixa pelo navegador.
let upd = '', updNew = '';
async function checkUpdate() {
  if (upd === 'busy' || upd === 'done') return;
  try {
    const cur = await invoke('app_version');
    const r = await fetch('https://api.github.com/repos/paulo-vc/lume/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) return;
    const tag = String((await r.json()).tag_name || '');
    if (!/^v?\d+\.\d+\.\d+$/.test(tag) || !newer(tag, cur)) return;
    updNew = tag.replace(/^v/, '');
    setUpd('ready', `${updNew} (você tem ${cur})`, 'Atualizar');
    $('update').hidden = false;
  } catch {}
}
function setUpd(st, text, btn) {
  upd = st; $('updVer').textContent = text;
  $('updGo').textContent = btn || ''; $('updGo').hidden = !btn;
}
listen('update-progress', ({ payload }) => { if (upd === 'busy') $('updVer').textContent = `Baixando ${updNew}… ${payload | 0}%`; });
function updFailed(err) {
  setUpd('web', `Não deu para atualizar: ${err}`, 'Baixar');
}
// Baixa e confere sem atrapalhar. Fora de uma sala, já reinicia; numa sala, espera a pessoa mandar.
async function downloadUpdate() {
  setUpd('busy', `Baixando ${updNew}…`);
  try { updNew = await invoke('download_update'); } catch (err) { return updFailed(err); }
  if (!S.role && !S.guestPc) return restartUpdate();
  setUpd('done', `${updNew} pronta. Reiniciar leva uns segundos e você volta para a sala.`, 'Reiniciar');
}
async function restartUpdate() {
  setUpd('busy', 'Reiniciando…');
  // Sai da sala avisando os outros (se eu era o anfitrião, alguém assume) e volta nela ao reabrir.
  const code = S.role === 'host' ? S.room.code : S.role === 'guest' ? S.joinCode : '';
  if (S.role) { leave(); await new Promise(r => setTimeout(r, 1000)); }
  try {
    if (code) localStorage.setItem('sl.back', JSON.stringify({ code, at: Date.now() }));
    await invoke('apply_update');
  } catch (err) { updFailed(err); if (code) backToRoom(); }
}
function backToRoom() {
  let b = null;
  try { b = JSON.parse(localStorage.getItem('sl.back')); localStorage.removeItem('sl.back'); } catch {}
  const r = b && Date.now() - b.at < 120000 && roomByCode(b.code);
  if (!r || S.role) return;
  if (r.role === 'host') openRoom(r.name, r.code);
  else { openModal('join'); $('jCode').value = r.code; guestStart(); }
}
$('updGo').onclick = () => {
  if (upd === 'ready') return downloadUpdate();
  if (upd === 'done') return restartUpdate();
  if (upd === 'web') { invoke('open_update').catch(() => {}); toast('Baixando no navegador. Feche o Lume e abra o arquivo novo.', 5000); }
};
if (!WEB) { setTimeout(checkUpdate, 3000); setInterval(checkUpdate, 6 * 3600 * 1000); }

document.addEventListener('fullscreenchange', () => {
  const fsEl = document.fullscreenElement;
  for (const st of S.streams.values()) {
    const isFs = st.el === fsEl;
    const b = st.el.querySelector('[data-a=fs]');
    if (b) { b.innerHTML = ico(isFs ? 'fsExit' : 'fs'); b.title = isFs ? 'Sair da tela cheia' : 'Tela cheia'; }
    if (isFs && st.el._wakeFs) st.el._wakeFs();
    else if (st.el._clearIdle) st.el._clearIdle();
  }
  if (!fsEl) layoutTiles();
});
window.addEventListener('resize', () => { if (!document.fullscreenElement) layoutTiles(); });
window.addEventListener('beforeunload', leave);
render();
if (!WEB) backToRoom(); // reabriu depois de atualizar
