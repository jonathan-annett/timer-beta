/*!
 * remote-control.js  (EXPERIMENTAL)
 * Lets phones control the timer. Timer side: pairing panel with QR code, connection to the
 * pairing server (remote-server.js or the Cloudflare Worker; RemotePeer.defaultServer()), one RemotePeer link per
 * phone, state pushed to phones, and an allow-list for commands coming back.
 *
 * Phones get a link with the server, room and secret key in the URL fragment (never sent to
 * the web server). "Stop sharing" (the button was "New code" until Dec 2026) revokes every phone
 * and makes new keys; "Pause sharing" only disconnects them. The pairing survives reloads so
 * phones reconnect by themselves.
 *
 * Three kinds of link (chosen in the panel before scanning), each with its own key: Control
 * (the room key), View only (countdown or run sheet display; view key) and Admin (admin key).
 * The pairing server tells us which key a phone used (role 'control' / 'view' / 'admin'), and
 * it's enforced here: a view-only phone can only ask for state; a controller can control the
 * timer; only an admin can also ask for links to set up other computers ('share').
 *
 * localStorage: remote_server (wss URL), remote_pairing ({room,key,view,admin}), remote_enabled ('1'),
 * remote_link_mode ('control' | 'countdown' | 'runsheet': which link the QR code shows).
 * MIT Licensed
 */

/* global RemotePeer, processTimerApiMessage */

(function () {
  'use strict';

  const params = new URLSearchParams(location.search);
  if (params.has('presenter')) return;   // controller window only
  if (typeof RemotePeer === 'undefined') return;

  const SERVER_KEY = 'remote_server', PAIR_KEY = 'remote_pairing', ENABLED_KEY = 'remote_enabled';
  const APPROVED_KEY = 'remote_approved';   // devices that passed the proximity check (their tokens)
  const defaultServer = () => RemotePeer.defaultServer();
  if (params.get('remote')) localStorage.setItem(SERVER_KEY, params.get('remote'));   // ?remote=wss://host:port/

  let ws = null, retryTimer = null, retryDelay = 1000, enabled = false, hosted = false, serverProtocol = 0;
  const peers = new Map();          // phone id -> { peer, sent: {} }
  const state = {};                 // what phones see; filled from the timerAPI bus
  let pushTimer = null;
  let phoneCounter = 0;

  // ─── Pairing code ────────────────────────────────────────────────────────

  function randomString(len, alphabet) {
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  }
  function pairing(renew) {
    let p = null;
    try { p = JSON.parse(localStorage.getItem(PAIR_KEY)); } catch (_) { /* regenerate */ }
    const KEYCHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    if (renew || !p || !p.room || !p.key) {
      p = { room: randomString(8, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'), key: randomString(24, KEYCHARS) };
      localStorage.removeItem(APPROVED_KEY);                   // a new code: every phone starts again
    }
    if (!p.view || !p.admin || !p.comp) {  // view-only, admin and companion keys (older pairings get them)
      p.view = p.view || randomString(24, KEYCHARS);
      p.comp = p.comp || randomString(24, KEYCHARS);
      p.admin = p.admin || randomString(24, KEYCHARS);
      localStorage.setItem(PAIR_KEY, JSON.stringify(p));
    }
    return p;
  }

  // Which link the QR code shows: a controller, or a view-only display
  const LINK_MODE_KEY = 'remote_link_mode';
  const LINK_MODES = {
    control:   { label: 'Control',   hint: 'Phones scanning this code can <b>control</b> the timer.' },
    countdown: { label: 'Countdown', hint: '<b>View only</b>: a countdown display. Can’t control the timer.' },
    runsheet:  { label: 'Run sheet', hint: '<b>View only</b>: run sheet status, e.g. for a green room. Can’t control the timer.' },
    admin:     { label: 'Admin',     hint: '<b>Admin</b>: can control the timer, use every view, and set up other computers as remotes or displays. Keep this one to yourself.' },
    companion: { label: 'Companion', hint: '<b>Bitfocus Companion</b> (or other automation): paste this link into the Companion connection’s settings. It gets every timer command and all the timer’s variables. It can’t set up other devices. No Presentation Timer connection in Companion yet? <a href="https://github.com/jonathan-annett/companion-module-sophtwhere-presentationtimer/releases" target="_blank" rel="noopener">Download the module</a> (the .tgz), then in Companion: Modules → Import module package.' },
  };
  const SHARE_MODES = ['control', 'editor', 'countdown', 'runsheet'];   // what an admin phone can set another computer up as
  const MIN_PROTOCOL = { control: 1, editor: 1, countdown: 2, runsheet: 2, admin: 3, companion: 4, overlay: 2, code: 6, offer: 7 };   // pairing server needed for each link (code: pairing by code)
  // 'editor' is the control link with m=runsheet: a computer opening it starts in the run sheet editor
  const linkFields = (p, mode) => mode === 'control' ? { r: p.room, k: p.key }
    : mode === 'editor' ? { r: p.room, k: p.key, m: 'runsheet' }
    : mode === 'admin' ? { r: p.room, a: p.admin }
    : mode === 'companion' ? { r: p.room, c: p.comp } : { r: p.room, v: p.view, m: mode };   // (countdown, runsheet, overlay: view only)
  const PASTE_MODES = ['companion'];                  // links to copy, not codes to scan
  // On a phone or tablet (the timer itself run on one), the panel is a simple sheet: a friend's
  // phone as a remote control or a countdown display. No run sheet or admin links there.
  const TOUCH = 'ontouchstart' in window;
  const TOUCH_MODES = ['control', 'countdown'];
  const linkMode = () => {
    const m = localStorage.getItem(LINK_MODE_KEY);
    if (TOUCH && !TOUCH_MODES.includes(m)) return 'control';
    return LINK_MODES[m] ? m : 'control';
  };
  const serverUrl = () => localStorage.getItem(SERVER_KEY) || defaultServer();
  function phoneLink(mode = linkMode()) {
    const p = pairing();
    const u = new URL('remote.html', location.href);
    u.search = '';
    // Short names, and the server only when it isn't the default (the phone page works that
    // out from its own address): a shorter link makes a simpler, easier-to-scan QR code.
    // A view-only link carries only the view key, so it can never be turned into a controller.
    const h = linkFields(p, mode);
    if (serverUrl() !== defaultServer()) h.s = serverUrl();
    u.hash = new URLSearchParams(h).toString();
    return u.toString();
  }
  // The same link for an admin phone to pass on to another computer: always names the server,
  // since that computer may get its default from a different address.
  function shareFragment(mode) {
    const p = pairing();
    const h = linkFields(p, mode);
    h.s = serverUrl();
    return new URLSearchParams(h).toString();
  }

  // ─── Connection to the pairing server ────────────────────────────────────

  function connect() {
    clearTimeout(retryTimer);
    if (!enabled) return;
    setStatus('Connecting to ' + serverUrl() + ' …', 'idle');
    try { ws = new WebSocket(RemotePeer.socketUrl(serverUrl(), { room: pairing().room })); } catch (err) { setStatus('Bad server address: ' + err.message, 'error'); return; }
    const sock = ws;
    RemotePeer.keepAlive(sock);
    sock.onopen = () => {
      retryDelay = 1000;
      const p = pairing();
      sock.send(JSON.stringify({ type: 'host', room: p.room, key: p.key, viewKey: p.view, adminKey: p.admin, compKey: p.comp }));
    };
    sock.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
      switch (m.type) {
        case 'hosted':
          hosted = true;
          serverProtocol = m.protocol || 1;   // servers from before view-only keys don't say
          if (pair.on && serverProtocol >= MIN_PROTOCOL.code) sock.send(JSON.stringify({ type: 'pair', on: true }));
          setStatus('Ready — scan the code with a phone', 'ok');
          break;
        case 'pair-code': pair.code = m.code; pair.ms = m.ms || 30000; pair.at = Date.now(); renderPanel(); break;
        case 'claim': grantClaim(m.id); break;
        case 'took': glassesTook(m); break;
        case 'given': glassesGiven(m); break;
        case 'take-error': glassesTakeError(m); break;
        case 'peer-join': addPeer(m.id, m.role); break;
        case 'peer-leave': removePeer(m.id); break;
        case 'from': { const p = peers.get(m.id); if (p) p.peer.receive(m.msg); break; }
        case 'error':
          if (m.reason === 'room-taken') { pairing(true); renderPanel(); }    // code clash: new code, retry
          else setStatus('Server said: ' + m.reason, 'error');
          break;
      }
    };
    sock.onclose = () => {
      if (sock !== ws) return;
      hosted = false;
      pair.code = null;                      // asked for again when the server is back
      for (const id of [...peers.keys()]) removePeer(id);
      if (!enabled) { setStatus('Paused', 'idle'); return; }
      setStatus(`Can't reach ${serverUrl()} — retrying…`, 'error');
      retryTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15000);
    };
    sock.onerror = () => {};
  }

  // ─── Pairing a computer by code (pairing server protocol 6) ──────────────
  // "Pair a computer" asks the server for a 6-digit code (a new one every 30 s) and shows it. Typed
  // on another computer's overlay page, the server tells us; we answer with that computer's link
  // (the view-only overlay link); it then passes the proximity check like any device. Then the code
  // goes away. Only while the panel is open.
  // On a phone or tablet (TOUCH) the panel shows a code by default instead of the QR code (kind
  // 'phone'): a friend types it on <host>/control (control.html) and gets the link the QR code
  // would have given (linkMode(): remote control or countdown display). "Show QR code instead"
  // remembers the choice (TOUCH_QR_KEY).
  const pair = { on: false, kind: 'overlay', code: null, ms: 30000, at: 0, note: '' };
  const TOUCH_QR_KEY = 'remote_touch_qr';
  const codeOk = () => !hosted || serverProtocol >= MIN_PROTOCOL.code;   // (not known until hosted)
  const codeMode = () => TOUCH && localStorage.getItem(TOUCH_QR_KEY) !== '1' && codeOk();
  function sendServer(obj) { if (ws && ws.readyState === WebSocket.OPEN && hosted) ws.send(JSON.stringify(obj)); }
  function startPairing(kind = 'overlay') {
    if (!hosted || serverProtocol < MIN_PROTOCOL.code) return;
    pair.on = true; pair.kind = kind; pair.code = null; pair.note = '';
    sendServer({ type: 'pair', on: true });
    renderPanel();
  }
  function stopPairing() {
    if (!pair.on) return;
    pair.on = false; pair.code = null;
    sendServer({ type: 'pair', on: false });
    renderPanel();
  }
  function grantClaim(id) {
    if (typeof id !== 'string') return;
    if (!pair.on) { sendServer({ type: 'deny', id }); return; }
    const mode = pair.kind === 'phone' ? linkMode() : 'overlay';
    sendServer({ type: 'grant', id, frag: shareFragment(mode) });   // it then passes the proximity check like any device
    pair.on = false; pair.code = null;      // the server has dropped the code too
    const d = new Date(), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    pair.note = pair.kind === 'phone' ? `A phone typed the code at ${hm} (${mode === 'control' ? 'remote control' : 'countdown display'}). When it shows a number, type it below.`
      : `A computer was paired as an overlay at ${hm}`;
    renderPanel();
  }
  // The overlay page's address, to type on the other computer: short (<host>/o) on the Cloudflare site, whose Worker redirects it
  const overlayPage = () => {
    if (RemotePeer.defaultServer().endsWith('/ws')) return location.host + '/o';
    const u = new URL('overlay.html', location.href); u.search = ''; u.hash = ''; return u.toString();
  };
  // The page a friend's phone opens to type the code: <host>/control on the Cloudflare site
  const controlPage = () => {
    if (RemotePeer.defaultServer().endsWith('/ws')) return location.host + '/control';
    const u = new URL('control.html', location.href); u.search = ''; u.hash = ''; return u.toString();
  };

  // ─── A device's own code (pairing server protocol 7): Even G2 glasses ─────
  // The glasses show a 6-digit code that only their wearer can read; typed in the share panel's
  // Glasses box (take), the server gives us their public key and we send their link (the view-only
  // one, as by the code route; an Operator gets control by {t:'role'} as usual) sealed for it (give).
  // Typing the code proves the operator can see the glasses, so the link carries an approval token
  // (t=) and there's no proximity number: one person with only a phone can pair their own glasses,
  // which a back-and-forth between two apps on one phone kept breaking. That's a presenter on their
  // own, so it's always as a presenter's (the device list's Make operator still works afterwards).
  // The server holds the sealed link until the glasses (perhaps in the background) collect it.
  const GLASSES = !!(window.TimerFeatures && TimerFeatures.glasses);
  const ASSIST = !!(window.TimerFeatures && TimerFeatures.assist);
  const STINGS = !!(window.TimerFeatures && TimerFeatures.stings);   // walk-up stings: an alpha-only trial (features.js)
  const PLAYOUT = !!(window.TimerFeatures && TimerFeatures.playout); // playout computers (playout.html): a trial, alpha and beta   // the assist station: an alpha-only trial (features.js)
  const MANAGE = !!(window.TimerFeatures && TimerFeatures.manage);   // the management console (manage.html): alpha only until fully tested
  const gl = { code: '', token: '', note: '', bad: false };
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
  // ECDH (P-256) with a key made for this one message, then AES-GCM: "<our public key>.<iv>.<ciphertext>"
  async function seal(pub, text) {
    const S = crypto.subtle, curve = { name: 'ECDH', namedCurve: 'P-256' };
    const theirs = await S.importKey('raw', unb64u(pub), curve, false, []);
    const ours = await S.generateKey(curve, true, ['deriveKey']);
    const key = await S.deriveKey({ name: 'ECDH', public: theirs }, ours.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await S.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
    return [b64u(await S.exportKey('raw', ours.publicKey)), b64u(iv), b64u(ct)].join('.');
  }
  function glassesNote(text, bad) { gl.note = text; gl.bad = !!bad; renderPanel(); }
  function takeGlasses(code) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) { glassesNote('Type the 6 digits on the glasses.', true); return; }
    if (!hosted || serverProtocol < MIN_PROTOCOL.offer) { glassesNote('The pairing server is out of date (it needs protocol 7).', true); return; }
    gl.code = code; gl.token = '';
    sendServer({ type: 'take', code });
    glassesNote('Checking the code…');
  }
  async function glassesTook(m) {
    if (!m || m.code !== gl.code) return;
    const token = randomString(24, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
    const now = Date.now();
    gl.token = token;
    saveApproved(approvedList().concat({ t: token, name: cleanName(m.name) || 'Even G2 glasses', role: 'view', added: now, seen: now, g2: 'presenter' }));
    const frag = shareFragment('countdown') + '&t=' + token;
    let msg;
    try { msg = m.pub ? { type: 'give', code: m.code, sealed: await seal(m.pub, frag) } : { type: 'give', code: m.code, frag }; }
    catch (_) { glassesNote('This browser couldn’t seal the link for the glasses.', true); return; }
    sendServer(msg);
  }
  function glassesGiven(m) {
    if (!m || m.code !== gl.code) return;
    gl.code = '';
    glassesNote(m.delivered ? 'Glasses paired. They’re connecting…' : 'Glasses paired. They’ll connect when the Even app is open again.');
  }
  const TAKE_ERRORS = { 'bad-code': 'That code didn’t work. Check the glasses and type it again.', 'too-many': 'Too many wrong codes. Wait a minute, then try again.',
    gone: 'The glasses’ code ran out. Pair again on the glasses.' };
  function glassesTakeError(m) {
    if (!m || (m.code && m.code !== gl.code)) return;
    if (gl.token) saveApproved(approvedList().filter(x => x.t !== gl.token));   // never used
    gl.code = ''; gl.token = '';
    glassesNote(TAKE_ERRORS[m.reason] || 'The glasses couldn’t be paired (' + String(m.reason || 'error') + ').', true);
  }
  function renderGlasses(el) {
    const box = el.querySelector('.pp-gl');
    if (!box) return;
    box.style.display = GLASSES && enabled && hosted && serverProtocol >= MIN_PROTOCOL.offer ? '' : 'none';
    const note = box.querySelector('.pp-glnote');
    note.textContent = gl.note;
    note.classList.toggle('pp-warn', gl.bad);
  }

  function relayTo(id) {
    return msg => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'to', id, msg })); };
  }

  function addPeer(id, role) {
    removePeer(id);
    // 'view' only when the server says so; servers from before view-only keys send no role
    // (and reject view keys), so their phones joined with the control key.
    // (A 'pptx' role, the PowerPoint computers' key from before they were dropped: view only, the least it could be)
    const entry = { id, n: ++phoneCounter, role: ['view', 'admin', 'companion'].includes(role) ? role : role === 'pptx' ? 'view' : 'control', sent: {}, peer: null, deck: false, faces: [],
      varsSent: {},                              // companion peers: the raw bus variables already sent
      join: RemotePeer.joiner(), rsSub: false, rsSent: {}, upload: null,
      approved: false, pin: null, rejected: false };   // until it passes the proximity check (or brings a token from one)
    entry.peer = RemotePeer.create({
      initiator: true,
      relay: relayTo(id),
      onMessage: (msg, via) => onPhoneMessage(id, msg, via),
      onBinary: buf => onPhoneBinary(id, buf),
      onModeChange: mode => { if (mode !== 'lan') dropUpload(entry, 'The direct link was lost'); renderPanel(); },
    });
    peers.set(id, entry);
    renderPanel();
  }

  function removePeer(id) {
    const e = peers.get(id);
    if (!e) return;
    dropUpload(e, null);
    e.peer.close();
    peers.delete(id);
    renderPanel();
  }

  // ─── Messages from phones ────────────────────────────────────────────────

  const num = (v, min, max) => (typeof v === 'number' && isFinite(v) && v >= min && v <= max) ? v : null;
  const HOUR = 3600000;

  // Phone command → timer API command. Anything not listed here is ignored.
  const ALLOWED = {
    restart:       () => ({ cmd: 'start' }),                                   // default duration
    start:         m => num(m.msecs, 1000, 24 * HOUR) && { cmd: 'start', msecs: m.msecs },
    pause:         () => ({ cmd: 'pause' }),                                   // toggles
    undopause:     () => ({ cmd: 'undopause' }),
    adjust:        m => num(m.msecs, 1000, HOUR) && { cmd: 'adjust', addtime: !!m.addtime, msecs: m.msecs },
    catchup:       () => ({ cmd: 'catchup' }),
    nudge:         m => num(m.msecs, 1000, HOUR) && { cmd: 'nudge', addtime: !!m.addtime, msecs: m.msecs },   // eases; catch up snaps
    custommessage: m => typeof m.text === 'string' && { cmd: 'custommessage', text: m.text.slice(0, 200) },
    quiet:         m => ({ cmd: 'quiet', on: typeof m.on === 'boolean' ? m.on : undefined }),   // no `on`: toggles
    runsheetnext:  () => ({ cmd: 'runsheetnext' }),
    runsheetprev:  () => ({ cmd: 'runsheetprev' }),
  };

  function onPhoneMessage(id, m, via) {
    const e = peers.get(id);
    if (!e || !m || typeof m !== 'object' || e.rejected) return;
    // Proximity check: a device is accepted only once someone types the number it shows (or it
    // brings back the token it was given when it passed before, under this code). Until then
    // nothing is sent to it and nothing else from it is acted on.
    // Even G2 glasses (the glasses/ app) say so in their hello, with the role they'd like. The
    // operator decides (approvePeer, setGlassesRole); the glasses' wish is only shown.
    if (m.t === 'hello' && m.client === 'g2') { e.client = 'g2'; e.wants = m.mode === 'operator' ? 'operator' : 'presenter'; }
    if (m.t === 'hello' && m.client === 'playout' && PLAYOUT) e.client = 'playout';   // a playout computer (playout.html): a view-only device that gets the run sheet
    if (m.t === 'hello' && m.client === 'assist' && ASSIST) e.client = 'assist';   // the assist station (assist.html); without the trial, a plain view-only device
    if (m.t === 'hello' && m.client === 'adopter') e.client = 'adopter';   // another timer's admin phone, here once to hand over a link (adopt): checked, not kept
    if (m.t === 'hello' && m.client === 'mgr-phone' && MANAGE) e.client = 'mgr-phone';   // an admin phone of a management console, asking to add this timer (manageAsk)
    // A management console comes back only with the token a grant gave it (answerManage), never through
    // the proximity check: without one it's told it was revoked, and gets nothing
    if (!e.approved && m.t === 'hello' && (m.client === 'manage' || (typeof m.token === 'string' && (approvedEntry(m.token) || {}).manage))) {
      const known = typeof m.token === 'string' ? approvedEntry(m.token) : null;
      if (!MANAGE || !known || !known.manage) { e.rejected = true; e.peer.send({ t: 'mg-revoked' }); setTimeout(() => sendServer({ type: 'kick', id: e.id }), 400); return; }
      e.client = 'manage';
    }
    if (!e.approved) {
      const known = m.t === 'hello' && typeof m.token === 'string' ? approvedEntry(m.token) : null;
      if (known) {
        e.approved = true; e.token = m.token; e.name = known.name || '';
        e.edit = known.edit ? 'yes' : 'no';      // allowed to edit the run sheet (kept with its approval)
        if (e.client === 'g2') e.g2 = known.g2 === 'operator' ? 'operator' : 'presenter';
        e.assist = known.assist ? 'yes' : 'no';   // may move the start (assist station; kept with its approval)
        if (known.manage) e.manage = Object.assign({}, known.manage);   // a management console: the room's name and the event
        updateApproved(m.token, { seen: Date.now(), role: e.role });
      } else if (m.t === 'hello') {
        e.peer.send({ t: 'pin-required' });
        return;
      } else if (m.t === 'pin' && typeof m.code === 'string' && /^\d{3,4}$/.test(m.code)) {   // 3 digits (4 from older devices and Companion)
        e.pin = m.code;
        e.suggest = cleanName(m.name);           // the device's own idea of a name ("iPhone · Safari")
        openPanel();                             // the operator has to see the request
        renderPanel();
        return;
      } else return;
    }
    // A device on the server asks for another go at a direct link (its badge tapped, a new network);
    // any role, at most every 5 s. The link itself is the timer's to start (it's the initiator).
    if (m.t === 'relink') {
      const now = Date.now();
      if (e.peer.mode === 'server' && now - (e.relinkAt || 0) > 5000) { e.relinkAt = now; e.peer.restart(); }
      return;
    }
    if (e.client === 'mgr-phone') {            // only ever asks to add this timer to a console
      if (m.t === 'manage-ask') manageAsk(e, m);
      return;
    }
    if (m.t === 'hello' || m.t === 'deck') deckFaces = null;   // outside a push: work them out afresh
    if (m.t === 'hello') {
      e.sent = {}; e.faces = []; e.varsSent = {};
      e.clock = m.clock === 1;                   // counts the countdown itself (remote-clock.js)
      pushTo(e, true);
      if (e.client === 'g2') sendGlassesRole(e);
      else if (e.client === 'assist') { e.peer.send({ t: 'assist', state: e.assist || 'no' }); e.startSent = e.rsSent = undefined; sendAssistStart(e); }
      else if (e.client === 'playout') { e.poSent = undefined; playoutWatch(); playoutPush(e); }
      else if (e.client === 'manage') e.peer.send({ t: 'mg-room', name: e.manage.name });
      else if (e.role === 'control' || e.role === 'admin') e.peer.send({ t: 'rs-edit', state: e.edit || 'no' });
      panelConnected();
    } else if (e.client === 'assist') {
      assistMessage(e, m);                     // only its own messages, whatever key it holds
      return;
    } else if (e.client === 'manage') {
      manageMessage(e, m);                     // its own allow-list (MANAGE_ALLOWED), whatever key it holds
      return;
    } else if (e.client === 'g2') {
      // Glasses: an Operator's may work the show (three taps = Next; the glasses' menu: Back, Pause /
      // resume, Reset show, auto start), and nothing else; a Presenter's nothing. Checked against the
      // timer's own record, not what the glasses claim: a pair changed back to Presenter still holds
      // the control key until it reconnects
      if (e.g2 === 'operator' && m.t === 'cmd') glassesCommand(m);
      return;
    } else if (e.role === 'companion' && m.t === 'api') {
      apiFromCompanion(e, m);
    } else if (e.role !== 'control' && e.role !== 'admin' && e.role !== 'companion') {
      return;                                  // view-only display: nothing else is accepted
    } else if (m.t === 'deck') {               // phone switched its virtual Stream Deck on/off (model: mini, mk2 or xl; older phones: the XL)
      e.deck = !!m.on; e.faces = [];
      e.deckModel = ['mini', 'mk2', 'xl'].includes(m.model) ? m.model : 'xl';
      pushTo(e, false);
    } else if (m.t === 'key') {                // virtual deck key pressed: index only, never a command
      const model = e.deckModel || 'xl', keys = window.StreamDeck && window.StreamDeck.model(model) ? window.StreamDeck.model(model).keyCount : 32;
      const i = num(m.i, 0, keys - 1);
      if (e.deck && i !== null && i === Math.floor(i) && window.StreamDeck) window.StreamDeck.press(i, model);
    } else if (m.t === 'kbd') {                // a key typed on the remote's keyboard: allow-listed (RemotePeer.remoteKeyOk)
      remoteKey(m);
    } else if (m.t === 'cmd' && Object.prototype.hasOwnProperty.call(ALLOWED, m.cmd)) {
      const apiMsg = ALLOWED[m.cmd](m);
      if (apiMsg && typeof processTimerApiMessage === 'function') processTimerApiMessage(apiMsg);
    } else if (m.t === 'share') {
      // An admin phone wants a link to hand to another computer. Admins only: a controller can
      // control the timer but not set up other devices.
      if (e.role !== 'admin') { e.peer.send({ t: 'share-link', req: String(m.req || '').slice(0, 40), error: 'not-admin' }); return; }
      const mode = SHARE_MODES.includes(m.mode) ? m.mode : null;
      if (!mode) return;
      if (serverProtocol < MIN_PROTOCOL[mode]) {         // an old pairing server refuses view-only keys
        e.peer.send({ t: 'share-link', req: String(m.req || '').slice(0, 40), mode, error: 'old-server' });
        return;
      }
      e.peer.send({ t: 'share-link', req: String(m.req || '').slice(0, 40), mode, frag: shareFragment(mode) });
      const d = new Date();
      shareNote = `Phone ${e.n} passed the ${mode === 'control' ? 'control' : mode === 'editor' ? 'run sheet editor' : LINK_MODES[mode].label.toLowerCase() + ' display'} link to another computer at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      renderPanel();
    } else if (m.t === 'adopt') {
      adopt(e, m);                             // this computer is the "other computer"
    } else if (m.t === 'part') {               // a piece of a big message (the run sheet)
      const whole = e.join(m);
      if (whole && whole.t === 'rs-save' && mayEdit(e)) rsSave(e, whole);
    } else if (m.t === 'rs-sub') {
      rsSubscribe(e, !!m.on);
    } else if (m.t === 'rs-edit') {
      editRequest(e, !!m.on);
    } else if (m.t === 'rs-save') {
      if (mayEdit(e)) rsSave(e, m);
    } else if (m.t === 'rs-cmd') {
      if (!EDIT_CMDS.has(m.cmd) || mayEdit(e)) rsCommand(m);
    } else if (m.t === 'vup-start') {
      if (mayEdit(e)) uploadStart(e, m, via);
    } else if (m.t === 'vup-cancel') {
      if (e.upload && e.upload.up === m.up) dropUpload(e, null);
    }
  }

  // The timer only learns Ctrl/Shift from key events (onDocKeyUp sets them from the event's flags),
  // so a remote key is replayed as: a keyup carrying its modifiers, the keydown, then a keyup with
  // none, leaving them as they were (not held) rather than stuck down for the operator.
  function remoteKey(m) {
    if (typeof m.key !== 'string' || !RemotePeer.remoteKeyOk(m.key, !!m.ctrl)) return;
    const ev = (type, key, mods) => document.dispatchEvent(new KeyboardEvent(type, { key, ctrlKey: mods && !!m.ctrl, shiftKey: mods && !!m.shift, bubbles: true, cancelable: true }));
    ev('keyup', 'Unidentified', true);
    ev('keydown', m.key, true);
    ev('keyup', m.key, false);
  }

  // ─── Bitfocus Companion (role 'companion') ──────────────────────────────
  // Automation gets the whole timer API, not the phones' allow-list: {t:'api', req, msg} runs
  // processTimerApiMessage(msg) and answers {t:'api-result', req, result} (snapshot returns the
  // timer state; most commands return nothing). Only `redirect` is refused: a Companion rig
  // shouldn't be able to send the operator's browser elsewhere. It also receives the bus itself:
  // every timerAPI setVariableValues field, as diffs ({t:'vars', full, v}), which is exactly
  // Companion's own variable format (the bus was designed for it).
  const API_DENY = new Set(['redirect']);
  function apiFromCompanion(e, m) {
    const req = typeof m.req === 'string' ? m.req.slice(0, 40) : undefined;
    const msg = m.msg;
    const reply = (extra) => e.peer.send(Object.assign({ t: 'api-result', req }, extra));
    if (!msg || typeof msg !== 'object' || typeof msg.cmd !== 'string') return reply({ error: 'bad' });
    if (API_DENY.has(msg.cmd)) return reply({ error: 'refused' });
    if (typeof processTimerApiMessage !== 'function') return reply({ error: 'no-timer' });
    let result;
    try { result = processTimerApiMessage(msg); } catch (err) { return reply({ error: 'failed', detail: String(err && err.message || err).slice(0, 200) }); }
    if (result !== undefined) { try { JSON.stringify(result); } catch (_) { result = undefined; } }
    reply(result === undefined ? {} : { result });
  }
  const rawVars = {};                           // everything the bus has said, latest value per field
  function pushVars(e, full) {
    const diff = {};
    let any = false;
    for (const [k, v] of Object.entries(rawVars)) {
      if (full || e.varsSent[k] !== v) { diff[k] = v; e.varsSent[k] = v; any = true; }
    }
    if (any || full) e.peer.send({ t: 'vars', full: !!full, v: diff });
  }

  // ─── The assist station (assist.html, on another computer) ──────────────────
  // It records the room (a transcript now; video and audio later) and tells the timer when the
  // speaker actually started: {t:'shift', msecs, whole} moves the start (the shiftstart command).
  // It pairs like an overlay (view only) and says client:'assist' in its hello; moving the start
  // needs the operator's say-so first, as editing the run sheet does: {t:'assist', on} asks, the
  // share panel shows Allow / Refuse, the answer {t:'assist', state} (no, asked, yes, refused,
  // stopped) is kept with its approval (remote_approved .assist). It's sent the timer's start as a
  // time with the timer's clock beside it ({t:'assist-start', at, now}), so it can place its own
  // recordings against the timer's start whatever either computer's clock says. Every move shows
  // a notice on the timer with Undo.
  // In run sheet mode it's also sent {t:'assist-rs', shift, log, now}: how a move moves the timer
  // (bus rs_shift; the station's own switch is off then) and the show's actual starts (rs_log), to
  // mark them in its transcript.
  function sendAssistStart(e) {
    const now = typeof timeProvider !== 'undefined' ? timeProvider.now() : Date.now();
    const rs = [rawVars.rs_shift || '', rawVars.rs_log || ''];
    if (e.rsSent !== rs.join('\n')) {
      e.rsSent = rs.join('\n');
      e.peer.send({ t: 'assist-rs', shift: rs[0], log: rs[1], now });
    }
    const at = rawVars.started_ms;
    if (typeof at !== 'number' || e.startSent === at) return;
    e.startSent = at;
    e.peer.send({ t: 'assist-start', at, now });
  }
  function assistMessage(e, m) {
    if (m.t === 'assist') {
      if (m.on && e.assist !== 'yes' && e.assist !== 'asked') { e.assist = 'asked'; openPanel(); }
      else if (!m.on && e.assist === 'asked') e.assist = 'no';
      e.peer.send({ t: 'assist', state: e.assist || 'no' });
      renderPanel();
    } else if (m.t === 'shift') {
      const req = typeof m.req === 'string' ? m.req.slice(0, 40) : undefined;
      if (e.assist !== 'yes') { e.peer.send({ t: 'assist', state: e.assist || 'no' }); return; }
      const ms = num(m.msecs, -HOUR, HOUR);
      if (ms === null || !Math.round(ms) || typeof processTimerApiMessage !== 'function') return e.peer.send({ t: 'shift-result', req, error: 'bad' });
      const r = processTimerApiMessage({ cmd: 'shiftstart', msecs: Math.round(ms), whole: m.whole !== false });
      const whole = !(r && r.whole === false);       // the run sheet may have decided
      e.peer.send({ t: 'shift-result', req, msecs: Math.round(ms), whole });
      shiftNotice(deviceLabel(e), Math.round(ms), whole);
    }
  }
  function answerAssist(e, yes) {
    if (!e || e.assist !== 'asked') return;
    e.assist = yes ? 'yes' : 'no';
    if (yes && e.token) updateApproved(e.token, { assist: true });
    e.peer.send({ t: 'assist', state: yes ? 'yes' : 'refused' });
    renderPanel();
  }
  function stopAssist(token) {
    updateApproved(token, { assist: false });
    for (const e of peers.values()) {
      if (e.token !== token || e.assist !== 'yes') continue;
      e.assist = 'no';
      e.peer.send({ t: 'assist', state: 'stopped' });
    }
    renderPanel();
  }
  // "Start moved 0:42 later by Assist PC · Undo", for 20 s (styles in PANEL_CSS)
  let noticeTimer = null;
  function shiftNotice(who, ms, whole) {
    let box = document.getElementById('assist-notice');
    if (!box) { box = document.createElement('div'); box.id = 'assist-notice'; document.body.appendChild(box); }
    const s = Math.round(Math.abs(ms) / 1000), mmss = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    box.innerHTML = `Start moved <b>${mmss} ${ms > 0 ? 'later' : 'earlier'}</b>${whole ? '' : ' (end unchanged)'} by ${esc(who)} <button type="button">Undo</button>`;
    box.hidden = false;
    box.querySelector('button').addEventListener('click', ev => {
      ev.currentTarget.blur();
      processTimerApiMessage({ cmd: 'shiftstart', msecs: -ms, whole });
      box.textContent = 'Start put back';
      clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { box.hidden = true; }, 3000);
    });
    clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { box.hidden = true; }, 20000);
  }

  // ─── Run sheet editing from another computer ─────────────────────────────
  // A controller on a desktop shows the run sheet editor (runsheet.html) for THIS timer. It
  // gets the sheet, the show state and the live status when they change (polled here: this
  // window's own writes give no storage events), and sends back a whole edited sheet or an
  // editor command. Everything is checked: the sheet is rebuilt field by field, and videos can
  // only be ones already on the sheet or uploaded below.

  // Editing needs the operator's say-so: a device asks ({t:'rs-edit', on}), the share panel shows
  // Allow / Refuse, and the answer is kept with the device's approval (remote_approved .edit) until
  // the operator clicks Stop editing (or revokes the device). Without it the editor is view only:
  // the sheet, uploads and the commands that change the sheet or the show are refused here.
  // Next, Back, Pause, Restart, ▶ and run sheet mode are control, not editing.
  const EDIT_CMDS = new Set(['reset', 'autostart', 'curdur', 'curend', 'livename']);
  function mayEdit(e) {
    if (e.edit === 'yes') return true;
    e.peer.send({ t: 'rs-edit', state: e.edit || 'no' });
    return false;
  }
  function editRequest(e, on) {
    if (e.role !== 'control' && e.role !== 'admin') return;
    if (on && e.edit !== 'yes' && e.edit !== 'asked') { e.edit = 'asked'; openPanel(); }
    else if (!on && e.edit === 'asked') e.edit = 'no';
    e.peer.send({ t: 'rs-edit', state: e.edit || 'no' });
    renderPanel();
  }
  function answerEdit(e, yes) {
    if (!e || e.edit !== 'asked') return;
    e.edit = yes ? 'yes' : 'no';
    if (yes && e.token) updateApproved(e.token, { edit: true });
    e.peer.send({ t: 'rs-edit', state: yes ? 'yes' : 'refused' });
    if (yes && e.rsSub) rsPush(e, true);
    renderPanel();
  }
  function stopEditing(token) {
    updateApproved(token, { edit: false });
    for (const e of peers.values()) {
      if (e.token !== token || e.edit !== 'yes') continue;
      e.edit = 'no';
      e.peer.send({ t: 'rs-edit', state: 'stopped' });
    }
    renderPanel();
  }

  let rsTimer = null;
  const rsRaw = () => ({
    sheet: localStorage.getItem('runsheet') || '',
    state: localStorage.getItem('runsheet_state') || '',
    live: localStorage.getItem('runsheet_live') || '',
  });
  const parseOr = (text, def) => { try { const v = JSON.parse(text); return v == null ? def : v; } catch (_) { return def; } };
  function trimState(text) {
    const st = parseOr(text, {});
    // The undo history holds whole timer snapshots: the editor only needs to know there is one
    return { active: !!st.active, index: st.index, currentId: st.currentId || null, finished: !!st.finished,
      log: Array.isArray(st.log) ? st.log : [], dayBase: st.dayBase == null ? null : st.dayBase,
      historyLen: Array.isArray(st.history) ? st.history.length : 0 };
  }
  function rsPush(e, force) {
    const raw = rsRaw();
    const out = { t: 'rs-data' };
    let any = false;
    if (force || raw.sheet !== e.rsSent.sheet) { out.sheet = parseOr(raw.sheet, { title: '', perItem: 20, items: [] }); any = true; }
    if (force || raw.state !== e.rsSent.state) { out.state = trimState(raw.state); any = true; }
    if (force || raw.live !== e.rsSent.live) { out.live = parseOr(raw.live, {}); any = true; }
    if (!any) return;
    e.rsSent = raw;
    RemotePeer.sendBig(e.peer, out);
  }
  // ─── Playout computers (playout.html; a trial: TimerFeatures.playout) ───────
  // View-only devices that say client:'playout'. Besides the countdown (like any device) they get the
  // run sheet with its ids, {t:'playout', items:[{id, n, d | e, c}], cur, run, at, on, fin, now} (c: 1 = cancelled; run =
  // the log's length: Next adds one, Back takes one off; at = the live item's actual start; now = this
  // clock as it's sent, so they can tell how long ago that was). Sent when it changes: at once for
  // Next and Back (the run sheet's bus variables), and on a slow poll for edits. What they do with it
  // (play stings, videos, graphics) the timer neither knows nor controls.
  let poTimer = null, poQueued = false;
  function playoutData() {
    const sheet = parseOr(localStorage.getItem('runsheet'), { items: [] });
    const st = parseOr(localStorage.getItem('runsheet_state'), {});
    const norm = window.RunsheetCore ? RunsheetCore.normalise(sheet) : { items: [] };
    const tm = window.runsheet && window.runsheet.times ? window.runsheet.times() : {};   // its start: planned s, expected x, actual a (ms)
    const items = norm.items.filter(it => !it.hidden).map(it => it.isEnd
      ? { id: it.id, n: String(it.name || '').slice(0, 120), e: 1 }
      : Object.assign({ id: it.id, n: String(it.name || '').slice(0, 120), d: it.len }, it.cancelled ? { c: 1 } : tm[it.id]));
    const log = Array.isArray(st.log) ? st.log : [], last = log[log.length - 1];
    const cur = st.active && !st.finished && typeof st.currentId === 'string' ? st.currentId : null;
    return { items, cur, run: log.length, at: cur && last && last.id === cur ? last.actual : null, on: !!st.active, fin: !!st.finished };
  }
  function playoutPush(e) {
    if (!e.approved || !e.peer) return;
    const d = playoutData(), text = JSON.stringify(d);
    if (text === e.poSent) return;
    e.poSent = text;
    RemotePeer.sendBig(e.peer, Object.assign({ t: 'playout', now: typeof timeProvider !== 'undefined' ? timeProvider.now() : Date.now() }, d));
  }
  const playoutPeers = () => [...peers.values()].filter(p => p.client === 'playout');
  function playoutAll() { poQueued = false; playoutPeers().forEach(playoutPush); }
  function playoutWatch() {
    if (poTimer) return;
    poTimer = setInterval(() => { if (playoutPeers().length) playoutAll(); else { clearInterval(poTimer); poTimer = null; } }, 1000);
  }

  function rsSubscribe(e, on) {
    e.rsSub = on;
    if (!on) return;
    rsPush(e, true);
    if (!rsTimer) rsTimer = setInterval(() => {
      let n = 0;
      for (const p of peers.values()) if (p.rsSub && p.approved) { rsPush(p, false); n++; }
      if (!n) { clearInterval(rsTimer); rsTimer = null; }
    }, 700);
  }

  const ID_RE = /^[\w-]{1,40}$/;
  // A sting clip's loop (sting-clip.js; audio only). The player builds it only within its memory limit
  const stingLoop = (l, media) => (media !== 'video' && window.StingClip ? StingClip.cleanLoop(l) : null);
  function cleanSheet(s, current) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.items) || s.items.length > 500) return null;
    const known = new Map((current.items || []).filter(it => it && it.video && it.video.key).map(it => [it.video.key, it.video]));
    const knownStings = new Map((current.items || []).filter(it => it && it.sting && (it.sting.key || it.sting.url)).map(it => [it.sting.key || it.sting.url, it.sting]));
    const ids = new Set();
    const items = [];
    const secs = (v, max) => (v == null ? null : num(v, 0, max));
    for (const it of s.items) {
      if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !ID_RE.test(it.id) || ids.has(it.id)) return null;
      ids.add(it.id);
      const out = { id: it.id, name: typeof it.name === 'string' ? it.name.slice(0, 300) : '',
        start: secs(it.start, 2 * 86400), duration: secs(it.duration, 86400) };
      if (it.hidden === true) out.hidden = true;    // deleted after it ran: kept for the log
      if (it.auto === true) out.auto = true;        // a hard start (starts by itself at its start time)
      if (it.cancelled === true) out.cancelled = true;   // kept, dimmed, never run (runsheet-core.js)
      // A video can stay (or move to another row), never be made up: only keys already on the sheet
      if (it.video && typeof it.video === 'object' && known.has(it.video.key)) {
        out.video = known.get(it.video.key);
        out.videoIdle = it.videoIdle === 'hide' ? 'hide' : 'show';
      }
      // A walk-up sting: one already on the sheet (a file can't be made up), or a new link or stock sting (https only)
      const st = STINGS && !out.video && it.sting && typeof it.sting === 'object' ? it.sting : null;
      if (st && knownStings.has(st.key || st.url)) out.sting = Object.assign({}, knownStings.get(st.key || st.url), { name: typeof st.name === 'string' && st.name ? st.name.slice(0, 200) : knownStings.get(st.key || st.url).name });
      else if (st && (st.src === 'link' || st.src === 'stock') && typeof st.url === 'string' && st.url.length <= 2048 && /^https:\/\//.test(st.url))
        out.sting = { src: st.src, media: st.media === 'video' ? 'video' : 'audio', name: typeof st.name === 'string' ? st.name.slice(0, 200) : 'sting', url: st.url, duration: secs(st.duration, 36000) };
      if (out.sting) {                          // a clip (sting-clip.js): the part to play, as sent
        for (const k of ['start', 'end', 'fadeIn', 'fadeOut', 'loop', 'lufs', 'volume', 'fadeDb']) delete out.sting[k];
        const r = { start: secs(st.start, 36000), end: secs(st.end, 36000), fadeIn: num(st.fadeIn, 0, 60000), fadeOut: num(st.fadeOut, 0, 60000), loop: stingLoop(st.loop, out.sting.media),
          lufs: num(st.lufs, -70, 0), volume: num(st.volume, 0.0001, 0.9999), fadeDb: st.fadeDb === true || null };   // its level, its fades' curve (sting-clip.js)
        for (const k of Object.keys(r)) if (r[k] != null && r[k] !== 0) out.sting[k] = r[k];
        if (typeof st.lib === 'string' && st.lib) out.sting.lib = st.lib.slice(0, 200); else delete out.sting.lib;   // the sender's library clip it came from
        if (st.rolled === true) out.sting.rolled = true; else delete out.sting.rolled;   // picked at random (the editor's 🎲): as sent
      }
      items.push(out);
    }
    return { title: typeof s.title === 'string' ? s.title.slice(0, 200) : '', perItem: num(s.perItem, 1, 600) || 20, items };
  }
  function writeSheet(sheet) {
    const before = parseOr(localStorage.getItem('runsheet'), { items: [] });
    const text = JSON.stringify(sheet);
    localStorage.setItem('runsheet', text);
    if (window.runsheet && window.runsheet.sheetChanged) window.runsheet.sheetChanged();
    // Videos no longer on the sheet (or in Recent videos) are removed from this browser
    const keep = new Set(sheet.items.filter(it => it.video).map(it => it.video.key));
    sheet.items.forEach(it => { if (it.sting && it.sting.key) keep.add(it.sting.key); });
    parseOr(localStorage.getItem('video_history'), []).forEach(h => { if (h && h.key) keep.add(h.key); });
    (before.items || []).forEach(it => {
      if (it && it.video && !keep.has(it.video.key) && window.videoStore) window.videoStore.remove(it.video.key).catch(() => {});
      for (const k of ['deck', 'holding']) if (it && it[k] && it[k].key && window.videoStore) window.videoStore.remove(it[k].key).catch(() => {});   // slides, from before they were dropped
      if (it && it.sting && it.sting.key && !keep.has(it.sting.key) && window.videoStore) window.videoStore.remove(it.sting.key).catch(() => {});
    });
    return text;
  }
  // Items that have run, and the one running now, stay as the timer has them: a remote save can only
  // hide a finished one (its ✕). The editor shows them read-only; this holds whatever it sends.
  // (The live item changes through its own commands: curdur, curend, livename.)
  function keepRun(sheet, current) {
    const st = parseOr(localStorage.getItem('runsheet_state'), {});
    const old = Array.isArray(current.items) ? current.items : [];
    if (!st.active || !old.length) return sheet;
    const ran = new Set((Array.isArray(st.log) ? st.log : []).map(x => x && x.id));
    const cur = st.finished ? old.length : old.findIndex(it => it.id === st.currentId);
    if (cur < 0) return sheet;
    const fixed = new Map();
    old.forEach((it, i) => { if ((i < cur && ran.has(it.id)) || (i === cur && !st.finished)) fixed.set(it.id, { it, i, now: i === cur }); });
    if (!fixed.size) return sheet;
    const items = sheet.items.map(it => {
      const f = fixed.get(it.id);
      if (!f) return it;
      const out = Object.assign({}, f.it);
      if (!f.now && it.hidden === true) out.hidden = true;
      return out;
    });
    for (const [id, f] of fixed) if (!items.some(it => it.id === id)) items.splice(Math.min(f.i, items.length), 0, Object.assign({}, f.it, f.now ? {} : { hidden: true }));
    return Object.assign({}, sheet, { items });
  }
  function rsSave(e, m) {
    const current = parseOr(localStorage.getItem('runsheet'), { items: [] });
    let sheet = cleanSheet(m.sheet, current);
    if (!sheet) { e.peer.send({ t: 'rs-refused' }); return; }
    const asSent = JSON.stringify(sheet);
    sheet = keepRun(sheet, current);
    const text = writeSheet(sheet);
    // The sender has it already: don't echo it back mid-typing (unless run items were put back)
    e.rsSent.sheet = JSON.stringify(sheet) === asSent ? text : '';
  }
  function rsCommand(m) {
    const rs = window.runsheet;
    if (!rs) return;
    switch (m.cmd) {
      case 'next':   processTimerApiMessage({ cmd: 'runsheetnext' }); break;
      case 'back':   processTimerApiMessage({ cmd: 'runsheetprev' }); break;
      case 'goto':   if (typeof m.id === 'string' && ID_RE.test(m.id)) rs.goTo(m.id); break;
      case 'reset':  rs.reset(); break;
      case 'active': rs.setActive(!!m.on); break;
      case 'autostart': if (rs.setAutostart) rs.setAutostart(!!m.on); break;
      case 'pause':  processTimerApiMessage({ cmd: 'pause' }); break;
      case 'restart': if (rs.restart) rs.restart(); break;
      case 'fadeout': processTimerApiMessage({ cmd: 'fadeout', msecs: num(m.msecs, 100, 20000) || undefined }); break;   // what's playing fades out (the playing bar, Esc)
      case 'tone':   processTimerApiMessage({ cmd: 'tone', on: typeof m.on === 'boolean' ? m.on : undefined }); break;   // the line-up tone
      // The item running now: a new duration, a new end (with the next item's start), its name on screen
      case 'curdur':
        if (rs.curDuration && typeof m.id === 'string' && ID_RE.test(m.id) && (m.duration === null || num(m.duration, 1, 86400) !== null))
          rs.curDuration(m.id, m.duration);
        break;
      case 'curend':
        if (rs.curEnd && typeof m.id === 'string' && ID_RE.test(m.id) && num(m.endClock, 0, 2 * 86400) !== null &&
            (m.nextId == null || (typeof m.nextId === 'string' && ID_RE.test(m.nextId))))
          rs.curEnd(m.id, m.endClock, m.nextId || null);
        break;
      case 'livename':
        if (rs.liveName && typeof m.id === 'string' && ID_RE.test(m.id) && typeof m.name === 'string' && m.name.length <= 300)
          rs.liveName(m.id, m.name);
        break;
    }
  }

  // ─── Videos from the remote editor: LAN only ──────────────────────────────
  // A video file is sent straight over the data channel (never through the pairing server,
  // which wouldn't take it anyway): 'vup-start' must arrive on the data channel while the
  // link is direct, then the file follows as binary messages, each starting with the upload's
  // number (4 bytes). Stored like a video added in the editor here (video-store.js).

  const MAX_VIDEO = 20e9;
  async function uploadStart(e, m, via) {
    const up = num(m.up, 1, 1e9);
    const fail = reason => e.peer.send({ t: 'vup-error', up: m.up, reason });
    if (up === null) return;
    if (via !== 'lan' || e.peer.mode !== 'lan') return fail('not-lan');
    if (e.upload) return fail('busy');
    const sheet = parseOr(localStorage.getItem('runsheet'), { items: [] });
    const norm = window.RunsheetCore ? RunsheetCore.normalise(sheet) : null;
    const row = norm && norm.items.find(it => it.id === m.id);
    const size = num(m.size, 1, MAX_VIDEO);
    if (m.kind && m.kind !== 'sting' && m.kind !== 'video') return fail('bad');   // (decks and holding slides: gone with the PowerPoint computers)
    const kind = m.kind === 'sting' ? 'sting' : 'video';
    if (kind === 'sting' && !STINGS) return fail('bad');
    const typeOk = kind === 'sting' ? typeof m.type === 'string' && /^(audio|video)\//.test(m.type)
                 : typeof m.type === 'string' && /^video\//.test(m.type);
    if (!row || row.isEnd || size === null || !typeOk || !window.videoStore) return fail('bad');
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        if (est.quota && (est.usage || 0) + size > est.quota * 0.9) return fail('no-space');
      }
    } catch (_) { /* go ahead */ }
    if (e.upload) return fail('busy');
    e.upload = { up, id: m.id, size, kind, type: String(m.type || '').slice(0, 100),
      name: typeof m.name === 'string' ? m.name.slice(0, 200) : 'video',
      duration: num(m.duration, 0, 86400), got: 0, chunks: [], blobs: [], chunkBytes: 0,
      label: typeof m.label === 'string' ? m.label.slice(0, 200) : null,              // a sting from the sender's library: its name
      lib: typeof m.lib === 'string' ? m.lib.slice(0, 200) : null,                    // … and which library clip it came from
      clip: m.clip && typeof m.clip === 'object' ? { start: num(m.clip.start, 0, 36000), end: num(m.clip.end, 0, 36000), fadeIn: num(m.clip.fadeIn, 0, 60000), fadeOut: num(m.clip.fadeOut, 0, 60000), loop: stingLoop(m.clip.loop, /^video\//.test(String(m.type || '')) ? 'video' : 'audio'), lufs: num(m.clip.lufs, -70, 0), volume: num(m.clip.volume, 0.0001, 0.9999), fadeDb: m.clip.fadeDb === true || null } : null };
    e.upload.step = Math.max(256 << 10, Math.ceil(size / 50));    // progress reports: about every 2 %
    e.upload.nextProg = e.upload.step;
    e.peer.send({ t: 'vup-ok', up });
  }

  function onPhoneBinary(id, buf) {
    const e = peers.get(id);
    if (!e || (e.role !== 'control' && e.role !== 'admin' && e.role !== 'companion') || !e.upload || !(buf instanceof ArrayBuffer) || buf.byteLength < 5) return;
    const u = e.upload;
    if (new DataView(buf).getUint32(0, true) !== u.up) return;
    const data = buf.slice(4);
    u.got += data.byteLength;
    if (u.got > u.size) return dropUpload(e, 'too-big');
    u.chunks.push(data); u.chunkBytes += data.byteLength;
    if (u.chunkBytes >= 16 << 20) {             // let the browser keep big files on disk
      u.blobs.push(new Blob(u.chunks)); u.chunks = []; u.chunkBytes = 0;
    }
    if (u.got >= u.nextProg) { u.nextProg += u.step; e.peer.send({ t: 'vup-prog', up: u.up, got: u.got }); }
    if (u.got === u.size) uploadFinish(e, u);
  }

  async function uploadFinish(e, u) {
    e.upload = null;
    const blob = new Blob(u.blobs.concat(u.chunks.length ? [new Blob(u.chunks)] : []), { type: u.type });
    const key = (u.kind === 'sting' ? 'rssting:' : 'rsvideo:') + u.id + ':' + Date.now();
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      await window.videoStore.put(key, blob);
    } catch (_) { e.peer.send({ t: 'vup-error', up: u.up, reason: 'store' }); return; }
    const sheet = parseOr(localStorage.getItem('runsheet'), { title: '', perItem: 20, items: [] });
    const it = (sheet.items || []).find(x => x && x.id === u.id);
    if (!it) { window.videoStore.remove(key).catch(() => {}); e.peer.send({ t: 'vup-error', up: u.up, reason: 'gone' }); return; }
    if (u.kind === 'sting') {                                // a walk-up sting: the item keeps its own time
      if (it.video) { window.videoStore.remove(key).catch(() => {}); e.peer.send({ t: 'vup-error', up: u.up, reason: 'bad' }); return; }
      it.sting = { src: 'file', media: /^video\//.test(u.type) ? 'video' : 'audio', name: u.label || u.name.replace(/\.[A-Za-z0-9]{1,5}$/, ''), size: u.size, duration: u.duration ? Math.round(u.duration) : null, key };
      if (u.clip) for (const k of Object.keys(u.clip)) if (u.clip[k] != null && u.clip[k] !== 0) it.sting[k] = u.clip[k];   // a clip: just its part
      if (u.lib) it.sting.lib = u.lib;
      if (!it.name) it.name = it.sting.name;
      writeSheet(sheet);                                      // removes the item's old sting file too
      e.peer.send({ t: 'vup-done', up: u.up, key });
      return;
    }
    delete it.sting;                                          // a video or a walk-up sting, not both (writeSheet removes its file)
    const secs = u.duration ? Math.max(1, Math.floor(u.duration + 0.25)) : null;
    it.video = { key, name: u.name, size: u.size, duration: secs };
    if (!it.videoIdle) it.videoIdle = 'show';
    if (!it.name) it.name = u.name;
    if (it.duration == null && secs) it.duration = secs;      // the item runs as long as the video
    writeSheet(sheet);                                        // removes the item's old video too
    e.peer.send({ t: 'vup-done', up: u.up, key });
  }

  function dropUpload(e, reason) {
    if (!e || !e.upload) return;
    const up = e.upload.up;
    e.upload = null;
    if (reason) try { e.peer.send({ t: 'vup-error', up, reason }); } catch (_) { /* gone */ }
  }

  // ─── Becoming a remote or display of another timer (admin phone) ──────────
  // A controller of THIS timer (it scanned our Control code) passes on another timer's link.
  // We check it's a well-formed link, say what's about to happen, and after a few seconds open
  // it here, unless someone at this computer cancels.
  let shareNote = '';
  function adopt(e, m) {
    const req = String(m.req || '').slice(0, 40);
    const f = Object.fromEntries(new URLSearchParams(typeof m.frag === 'string' ? m.frag.slice(0, 600) : ''));
    const okRoom = /^[A-Za-z0-9]{6,32}$/.test(f.r || '');
    const okKey = k => typeof k === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(k);
    const isControl = okKey(f.k) && !f.v && !f.p, isView = okKey(f.v) && !f.k && !f.p && (f.m === 'countdown' || f.m === 'runsheet');
    const okServer = /^wss:\/\/[^\s#?]+$/i.test(f.s || '');
    if (!okRoom || !okServer || !(isControl || isView) || f.r === pairing().room) {
      e.peer.send({ t: 'adopt-refused', req });
      return;
    }
    const h = isControl ? { r: f.r, k: f.k, s: f.s } : { r: f.r, v: f.v, m: f.m, s: f.s };
    if (isControl && f.m === 'runsheet') h.m = 'runsheet';          // open straight into the run sheet editor
    const url = new URL('remote.html', location.href);
    url.search = '';
    url.hash = new URLSearchParams(h).toString();
    const what = isControl ? (f.m === 'runsheet' ? 'a run sheet editor' : 'a remote control') : f.m === 'runsheet' ? 'a run sheet display' : 'a countdown display';
    e.peer.send({ t: 'adopt-ok', req });
    showAdoptNotice(what, url.toString(), () => { const p = peers.get(e.id); if (p) p.peer.send({ t: 'adopt-cancelled', req }); });
  }

  function showAdoptNotice(what, url, onCancel) {
    injectStyles();
    let el = document.getElementById('adopt-notice');
    if (el) el.remove();
    el = document.createElement('div');
    el.id = 'adopt-notice';
    el.innerHTML = `<div class="an-box">
        <div class="an-title">This computer is being set up as ${what} for another timer</div>
        <div class="an-text">Sent from a phone with control of this timer. Opening in <b class="an-n">8</b> s…</div>
        <div class="an-row"><button class="an-open">Open now</button><button class="an-cancel">Cancel</button></div>
      </div>`;
    document.body.appendChild(el);
    let n = 8;
    const go = () => { clearInterval(t); location.href = url; };
    const t = setInterval(() => { n -= 1; el.querySelector('.an-n').textContent = n; if (n <= 0) go(); }, 1000);
    el.querySelector('.an-open').addEventListener('click', go);
    el.querySelector('.an-cancel').addEventListener('click', () => { clearInterval(t); el.remove(); onCancel(); });
  }

  // ─── The management console (manage.html; TimerFeatures.manage, alpha only) ───
  // A console for big events watches several rooms' timers (docs/manage-plan.md). Its admin phone scans
  // this timer's share code, passes the proximity check as any device, and asks (manageAsk). The
  // operator must allow it explicitly and type a name for the room (the owner, 15 Nov 2026: no "what
  // was room 3 again?"). The phone may edit the name; the console checks it's unique and sends back
  // the one it kept (mg-name). The grant is an approval of its own (remote_approved .manage {name,
  // event}): the console joins with the view-only key and that token, and the room shows its name on
  // the operator's screen. Revoke (Stop management) takes it away. The admin phone's own approval
  // isn't kept: it only ever asks.
  const mgClean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : '');
  function manageAsk(e, m) {
    if (e.mgAsk) return;
    e.mgAsk = { event: mgClean(m.event, 80) || 'an event' };
    e.peer.send({ t: 'manage-asked' });
    openPanel();
    renderPanel();
  }
  function answerManage(e, yes, name) {
    if (!e || !e.mgAsk) return;
    if (!yes) { e.mgAsk = null; e.peer.send({ t: 'manage-refused' }); renderPanel(); return; }
    name = cleanName(name);
    if (!name) return;                           // (Allow waits for a name)
    const token = randomString(24, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'), now = Date.now();
    saveApproved(approvedList().concat({ t: token, name: 'Management console', role: 'view', added: now, seen: now, manage: { name, event: e.mgAsk.event } }));
    e.peer.send({ t: 'manage-grant', frag: shareFragment('countdown'), token, name });
    e.mgAsk = null;
    renderPanel();
  }
  // From a console: its name for the room (kept unique there), or leaving (Remove on the console)
  const MANAGE_ALLOWED = new Set(['mg-name', 'mg-leave']);
  function manageMessage(e, m) {
    if (!MANAGE_ALLOWED.has(m.t)) return;
    if (m.t === 'mg-name') {
      const name = cleanName(m.name);
      if (!name || !e.token) return;
      e.manage.name = name;
      updateApproved(e.token, { manage: Object.assign({}, e.manage) });
      e.peer.send({ t: 'mg-room', name });
      renderPanel();
    } else if (m.t === 'mg-leave') {
      saveApproved(approvedList().filter(x => x.t !== e.token));
      e.rejected = true; e.approved = false;
      setTimeout(() => sendServer({ type: 'kick', id: e.id }), 400);
      renderPanel();
    }
  }
  // "Monitored as …" in the button bar (the operator's screen only: the presenter window doesn't run this)
  function renderManageTag() {
    const names = [...new Set(approvedList().filter(x => x.manage && x.manage.name).map(x => x.manage.name))];
    const html = document.documentElement;
    let tag = document.getElementById('manage-tag');
    if (!names.length) { if (window.clearHtmlClass) clearHtmlClass('manage-on'); else html.classList.remove('manage-on'); return; }
    if (!tag) {
      const bar = document.querySelector('div.buttons');
      if (!bar) return;
      tag = document.createElement('span');
      tag.id = 'manage-tag';
      tag.title = 'A management console watches this timer under this name (share panel: Stop management)';
      bar.appendChild(tag);
    }
    tag.textContent = 'Monitored as ' + names.join(' · ') + (enabled ? '' : ' (sharing is off)');
    if (window.setHtmlClass) setHtmlClass('manage-on'); else html.classList.add('manage-on');
  }

  // ─── State for phones (from the timerAPI bus) ────────────────────────────

  const truthy = v => v === true || v === 'true' || v === '1' || v === 1;
  const MAP = {      // timerAPI variable -> [phone field, convert]
    remain: ['remain', String], expired: ['over', truthy], impending: ['impending', truthy],
    pausing: ['paused', truthy], adjusting_up: ['adjUp', truthy], adjusting_down: ['adjDown', truthy],
    custommsg: ['msg', String], default: ['def', String],
    // The message's layers (msg is the one on screen: the operator's, else the item's), and quiet mode
    item_msg: ['itemMsg', String], operator_msg: ['opMsg', String], msg_kind: ['msgKind', String], quiet: ['quiet', truthy],
    rs_active: ['rsOn', truthy], rs_current: ['rsNow', String], rs_next: ['rsNext', String],
    rs_can_back: ['rsBack', truthy], rs_status: ['rsStatus', String], rs_late: ['rsLate', v => (v === '' ? null : Number(v))],
    rs_title: ['rsTitle', String], rs_text: ['rsText', String], rs_list: ['rsList', String],
    rs_auto: ['rsAuto', String],         // "on 09:00" / "off 09:00" while an auto start can be set, else ''
    // The timer's B / T / M switches and the progress bar, for the phone's countdown display
    showbar: ['bar', truthy], showtimenow: ['clock', truthy], showmessages: ['msgs', truthy], barpct: ['pct', Number],
    htmlclass: ['cls', String],          // the timer's class list, for desktop displays (display.html)
    startedAt: ['started', String], endsAt: ['ends', String],   // the times on the operator's screen (the glasses' Operator layout)
    clock: ['clk', v => (v && typeof v === 'object' ? v : null)],   // the countdown anchor (timer.js announceClock)
    notice_words: ['words', String],     // the operator's notice words, JSON (notices.js; devices word their own notices)
  };
  // A device that says {t:'hello', clock: 1} works the countdown out itself from clk (remote-clock.js):
  // it isn't sent these, which change every second; older devices get them and not clk
  const CLOCK_FIELDS = new Set(['remain', 'over', 'impending', 'pct']);

  function installBus() {
    const prev = window.timerAPI;
    window.timerAPI = {
      send(msg) {
        if (prev && prev.send) prev.send(msg);
        const v = msg && msg.setVariableValues;
        if (!v) return;
        let changed = false;
        for (const k of Object.keys(v)) {
          const raw = v[k];
          if ((typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' || raw === null) && rawVars[k] !== raw) { rawVars[k] = raw; changed = true; }
          if (!MAP[k]) continue;
          const val = MAP[k][1](v[k]);
          if (state[MAP[k][0]] !== val) { state[MAP[k][0]] = val; changed = true; }
        }
        if ((changed || deckPhones()) && peers.size) schedulePush();   // deck keys follow more variables
        if (poTimer && !poQueued && Object.keys(v).some(k => k.startsWith('rs_'))) { poQueued = true; Promise.resolve().then(playoutAll); }   // Next, Back: playout computers hear at once
      },
    };
    if (window.StreamDeck) window.StreamDeck.onChange(() => { if (deckPhones()) schedulePush(); });
  }
  const deckPhones = () => [...peers.values()].some(e => e.deck);

  function schedulePush() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {          // coalesce bursts into one small message
      pushTimer = null;
      deckFaces = null;
      for (const e of peers.values()) if (e.approved) pushTo(e, false);
    }, 60);
  }

  // Virtual XL key faces (colours + text from streamdeck.js), worked out once per push.
  // Only keys whose face changed are sent: usually just the two countdown keys each second.
  let deckFaces = null;
  function pushDeck(e) {
    if (!window.StreamDeck) { if (!e.faces.none) { e.faces = { none: true }; e.peer.send({ t: 'deck', none: true }); } return; }
    const model = e.deckModel || 'xl', g = window.StreamDeck.model(model);
    if (!deckFaces) deckFaces = {};                    // per model, worked out once per push
    if (!deckFaces[model]) deckFaces[model] = window.StreamDeck.faces(model).map(f => [f, JSON.stringify(f)]);
    const k = {};
    let any = false;
    const full = !e.faces.length;
    deckFaces[model].forEach(([f, json], i) => { if (e.faces[i] !== json) { k[i] = f; e.faces[i] = json; any = true; } });
    const bl = window.StreamDeck.brightness;           // the backlight: the virtual deck dims with the real one
    const blNew = full || e.blSent !== bl;
    if (any || blNew) { e.blSent = bl; e.peer.send({ t: 'deck', full, model, cols: g.cols, rows: g.rows, k, bl }); }
  }

  // The anchor as of now: a running countdown makes no new anchors (that's the point), so the last
  // one can be minutes old when a device connects. Worked forward to this moment (its rates say
  // how), it leaves with age 0; the device only allows for the trip (it caps the age at 5 s).
  function currentAnchor(c) {
    const dt = Math.max(0, performance.now() - c.t);
    return { ...c, r: Math.round(c.r + c.rr * dt), e: Math.round(c.e + c.er * dt),
      sa: c.sa >= 0 ? Math.max(0, Math.round(c.sa - dt)) : c.sa, a: 0, t: undefined };
  }

  // Sends only the fields that changed since the last message to this phone (low bandwidth)
  function pushTo(e, full) {
    const diff = {};
    let any = false;
    for (const [k, v] of Object.entries(state)) {
      if (e.clock ? CLOCK_FIELDS.has(k) : k === 'clk') continue;
      if (full || e.sent[k] !== v) { diff[k] = v; e.sent[k] = v; any = true; }
    }
    if (diff.clk) diff.clk = currentAnchor(diff.clk);
    if (any || full) e.peer.send({ t: 'state', full: !!full, s: diff });
    if (e.role === 'companion') pushVars(e, full);
    if (e.client === 'assist') sendAssistStart(e);
    if (e.deck && e.role !== 'view') pushDeck(e);
  }

  // ─── Panel ───────────────────────────────────────────────────────────────

  // The panel's styles live here, not in timer.css, so they always match this script.
  // (A browser holding a cached timer.css from before this feature showed the panel unstyled,
  // in the page flow underneath the button bar.)
  const PANEL_CSS = `

#phone-panel {
  /* Below the button bar (which grows when zoomed buttons wrap), above everything else except the
     full-screen QR and help; scrolls if the window is short */
  position: fixed; top: calc(var(--buttons-bottom, 48px) + 8px); right: 16px; width: 440px; max-width: calc(100vw - 32px); z-index: 2147481000;   /* room for all six link buttons */
  max-height: calc(100vh - var(--buttons-bottom, 48px) - 16px); overflow-y: auto; box-sizing: border-box;
  background: #111; border: 1px solid #333; border-radius: 8px; box-shadow: 0 4px 24px rgba(0,0,0,.6);
  color: #ddd; font: 13px/1.4 "Helvetica Neue", Arial, sans-serif; padding: 10px 12px 12px; cursor: auto;
}
#phone-panel[hidden] { display: none; }
#assist-notice { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 2147481001; background: #10243a; border: 1px solid #2a5a7a;
  border-radius: 8px; padding: 8px 12px; color: #dde; font: 14px/1.4 "Helvetica Neue", Arial, sans-serif; box-shadow: 0 4px 24px rgba(0,0,0,.6); }
#assist-notice[hidden] { display: none; }
#assist-notice button { margin-left: 10px; font: inherit; color: #fff; background: #2a5a7a; border: 1px solid #4a8ab0; border-radius: 5px; padding: 2px 10px; cursor: pointer; }
#phone-panel .pp-head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; color: #fff; }
#phone-panel .pp-exp { font-size: 10px; color: #ffcc33; border: 1px solid #665200; border-radius: 3px; padding: 0 4px; }
#phone-panel .pp-close { margin-left: auto; background: none; border: 0; color: #888; font-size: 15px; cursor: pointer; }
#phone-panel .pp-status { font-size: 12px; color: #888; margin-bottom: 8px; }
#phone-panel .pp-status[data-kind="ok"] { color: #7fdc7f; }
#phone-panel .pp-status[data-kind="error"] { color: #ff8080; }
#phone-panel .pp-qr { display: flex; justify-content: center; min-height: 40px; color: #888; cursor: zoom-in; }
#phone-panel .pp-qr[hidden] { display: none; }
#phone-panel .pp-modehint a { color: #4aa8ff; }
#phone-panel .pp-qr canvas { display: block; border-radius: 4px;
  /* shrink (keeping it square) when the window is too short for the whole panel */
  width: auto !important; height: auto !important; max-width: 100%;
  max-height: max(120px, calc(100vh - var(--buttons-bottom, 48px) - 230px)); }   /* white quiet zone is part of the image */
/* Topmost layer: above everything else on the page, including the video-assist canvases (999999) */
#phone-qr-big { position: fixed; inset: 0; z-index: 2147483000; background: #000; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 16px; cursor: zoom-out; color: #aaa; font: 16px "Helvetica Neue", Arial, sans-serif; }
#phone-qr-big canvas { border-radius: 8px; }
#phone-panel .pp-link { font-size: 9px; color: #555; word-break: break-all; margin: 6px 0; max-height: 3.2em; overflow: hidden; }
#phone-panel .pp-link.pp-paste { font-size: 11px; color: #bbb; max-height: none; user-select: text; cursor: text; background: #000; border: 1px solid #333; border-radius: 4px; padding: 6px; }
#phone-panel .pp-row { display: flex; gap: 6px; margin-top: 6px; }
#phone-panel button { flex: 1; padding: 5px 4px; font-size: 12px; background: #222; border: 1px solid #444; color: #ccc; border-radius: 4px; cursor: pointer; }
#phone-panel button:hover { background: #333; color: #fff; }
#phone-panel .pp-peers { margin-top: 8px; font-size: 12px; }
#phone-panel .pp-dev { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin: 3px 0; }
#phone-panel .pp-devbtns { flex: none; white-space: nowrap; }
#phone-panel .pp-devbtns button { font-size: 11px; padding: 1px 6px; margin-left: 4px; }
#phone-panel .pp-devbtns button.pp-armed, #phone-panel .pp-renew.pp-armed { background: #5a1a1a; border-color: #a33; color: #fff; }
#phone-panel .pp-rename { margin-top: 8px; font-size: 12px; color: #ccc; }
#phone-panel .pp-rename .pp-askrow input.pp-newname { flex: 1 1 auto; min-width: 0; width: auto; font-size: 15px; letter-spacing: normal; text-align: left; }
#phone-panel .pp-serr { color: #ff8080; }
#phone-panel .pp-known summary { cursor: pointer; color: #aaa; margin-top: 6px; }
#phone-panel .pp-pin { display: block; font-size: 12px; color: #bbb; margin: 6px 0 2px; cursor: pointer; }
#phone-panel .pp-pin input { vertical-align: middle; margin: 0 4px 0 0; }
#phone-panel .pp-ask { background: #2a2200; border: 1px solid #665200; border-radius: 6px; padding: 8px; margin: 6px 0; font-size: 13px; color: #ffe08a; }
#phone-panel .pp-askrow { display: flex; gap: 6px; margin-top: 6px; }
#phone-panel .pp-g2 { display: block; margin-top: 6px; color: #bbb; }
#phone-panel .pp-g2 label { margin-left: 8px; cursor: pointer; white-space: nowrap; }
#phone-panel .pp-g2 i { color: #888; }
#phone-panel .pp-askrow input { width: 5em; flex: none; font: 18px "Helvetica Neue", Arial, sans-serif; letter-spacing: .2em; text-align: center;
  background: #111; color: #fff; border: 1px solid #665200; border-radius: 4px; padding: 4px; }
#phone-panel .pp-askrow button { flex: 1; }
#phone-panel .pp-gl { border: 1px solid #444; border-radius: 6px; padding: 8px; margin: 6px 0; font-size: 13px; color: #ccc; }
#phone-panel .pp-gl .pp-askrow input { width: 6.5em; }
#phone-panel .pp-glnote { margin-top: 6px; color: #9bd; }
#phone-panel .pp-glnote.pp-warn { color: #f88; }
#phone-panel .pp-glnote:empty { display: none; }
#phone-panel.pp-touch .pp-gl { font-size: 15px; }
#phone-panel.pp-touch .pp-gl .pp-askrow input { width: 6.5em; }
#phone-panel.pp-touch .pp-code .pp-digits { font-size: 48px; }
#phone-panel.pp-touch .pp-code .pp-codehint { font-size: 14px; }
#phone-panel.pp-touch .pp-pin { font-size: 14px; margin: 8px 0 4px; }
#phone-panel.pp-touch .pp-ask { font-size: 15px; }
#phone-panel.pp-touch .pp-askrow input { font-size: 24px; width: 4.2em; }
/* A management console's request: the room's name, not a number (answerManage) */
#phone-panel .pp-mgask .pp-askrow { flex-wrap: wrap; }
#phone-panel .pp-mgask .pp-askrow input.pp-mgname { flex: 1 1 100%; width: auto; font-size: 15px; letter-spacing: normal; text-align: left; }
/* On a phone/tablet: a bottom sheet (the button bar isn't shown there) */
#phone-panel.pp-touch { top: auto; right: 0; left: 0; bottom: 0; width: auto; max-height: calc(100vh - 16px); max-height: calc(100dvh - 16px);
  border-radius: 16px 16px 0 0; padding: 14px 16px calc(16px + env(safe-area-inset-bottom)); font-size: 15px; z-index: 2147481500; }
#phone-panel.pp-touch .pp-head { font-size: 17px; }
#phone-panel.pp-touch .pp-close { font-size: 22px; padding: 4px 8px; }
#phone-panel.pp-touch .pp-intro { color: #aaa; font-size: 14px; margin-bottom: 8px; }
#phone-panel.pp-touch .pp-status { font-size: 13px; }
#phone-panel.pp-touch .pp-modes button { font-size: 15px; padding: 10px 6px; }
#phone-panel.pp-touch .pp-modehint { font-size: 14px; margin: 6px 0 10px; }
#phone-panel.pp-touch .pp-qr canvas { max-height: min(60vw, calc(100vh - 360px)); }
#phone-panel.pp-touch .pp-link { display: none; }
#phone-panel.pp-touch .pp-row button { font-size: 15px; padding: 10px 6px; }
#phone-panel.pp-touch .pp-peers { font-size: 14px; }
#phone-panel.pp-touch .pp-adv[hidden] { display: none; }
/* Sideways: the code on the right, everything else on the left */
@media (max-height: 500px) {
  #phone-panel.pp-touch { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; align-content: start; }
  #phone-panel.pp-touch[hidden] { display: none; }
  #phone-panel.pp-touch > * { grid-column: 1; }
  #phone-panel.pp-touch .pp-qr { grid-column: 2; grid-row: 1 / span 8; align-self: start; }
  #phone-panel.pp-touch .pp-qr canvas { max-height: calc(100vh - 44px); }
}
#phone-panel .pp-modes { display: flex; gap: 0; margin: 2px 0 6px; }
#phone-panel .pp-modes button { border-radius: 0; margin: 0; }
#phone-panel .pp-modes button:first-child { border-radius: 4px 0 0 4px; }
#phone-panel .pp-modes button:last-child { border-radius: 0 4px 4px 0; }
#phone-panel .pp-modes button + button { border-left: 0; }
#phone-panel .pp-modes button.on { background: #0b3d5c; border-color: #2a6a9a; color: #fff; }
#phone-panel .pp-modehint { font-size: 11px; color: #999; margin-bottom: 6px; }
#phone-panel .pp-modehint b { color: #fff; }
#phone-panel .pp-view { color: #9ab; }
#phone-panel .pp-admin { color: #e0a0ff; }
#phone-panel .pp-modes button.on[data-mode="admin"] { background: #4a2060; border-color: #8a4aaa; }
#phone-panel .pp-warn { color: #ff9a6a; }
#adopt-notice { position: fixed; inset: 0; z-index: 2147483100; background: rgba(0,0,0,.85); display: flex;
  align-items: center; justify-content: center; font: 18px/1.4 "Helvetica Neue", Arial, sans-serif; color: #ddd; }
#adopt-notice .an-box { background: #111; border: 1px solid #2a6a9a; border-radius: 12px; padding: 24px 28px; max-width: 560px; }
#adopt-notice .an-title { font-size: 22px; color: #fff; font-weight: bold; margin-bottom: 8px; }
#adopt-notice .an-row { display: flex; gap: 10px; margin-top: 18px; }
#adopt-notice button { flex: 1; padding: 10px; font-size: 16px; border-radius: 6px; border: 1px solid #444; background: #222; color: #eee; cursor: pointer; }
#adopt-notice .an-open { background: #0b3d5c; border-color: #2a6a9a; }
#phone-panel .pp-code { margin: 8px 0 4px; padding: 8px; border: 1px solid #2a6a9a; border-radius: 6px; background: #0b1a26; }
#phone-panel .pp-code[hidden] { display: none; }
#phone-panel .pp-code .pp-digits { font: bold 40px/1.1 "Helvetica Neue", Arial, sans-serif; letter-spacing: .12em; text-align: center; color: #fff; font-variant-numeric: tabular-nums; }
#phone-panel .pp-code .pp-ttl { height: 3px; background: #2a6a9a; margin: 6px 0; transform-origin: left; }
#phone-panel .pp-code .pp-codehint { font-size: 12px; color: #9ab; }
#phone-panel .pp-code .pp-codehint b { color: #fff; user-select: all; }
@keyframes pp-ttl { from { transform: scaleX(1); } to { transform: scaleX(0); } }
#phone-panel .pp-lan { color: #7fdc7f; } #phone-panel .pp-srv { color: #ffcc33; }
#phone-panel .pp-hint { font-size: 11px; color: #666; margin-top: 4px; }
#phone-panel .pp-adv { margin-top: 8px; font-size: 12px; color: #888; }
#phone-panel .pp-adv summary { cursor: pointer; }
#phone-panel .pp-server { flex: 3; background: #1a1a1a; border: 1px solid #333; color: #ddd; padding: 4px 6px; font-size: 11px; border-radius: 3px; }
`;
  function injectStyles() {
    if (document.getElementById('phone-panel-css')) return;
    const st = document.createElement('style');
    st.id = 'phone-panel-css';
    st.textContent = PANEL_CSS;
    document.head.appendChild(st);
  }


  let statusText = 'Paused', statusKind = 'idle';
  function setStatus(text, kind) { statusText = text; statusKind = kind; renderPanel(); }

  function panel() {
    let el = document.getElementById('phone-panel');
    if (el) return el;
    injectStyles();
    el = document.createElement('div');
    el.id = 'phone-panel';
    el.hidden = true;
    if (TOUCH) el.classList.add('pp-touch');
    el.innerHTML = `
      <div class="pp-head"><b>${TOUCH ? 'Let a friend control this timer' : 'Share this timer'}</b> <span class="pp-exp">experimental</span><button class="pp-close" aria-label="Close">✕</button></div>
      ${TOUCH ? '<div class="pp-intro"></div>' : ''}
      <div class="pp-status"></div>
      <div class="pp-modes" role="group" aria-label="What the QR code is for">
        <button data-mode="control">${TOUCH ? 'Remote control' : 'Control'}</button><button data-mode="countdown">${TOUCH ? 'Countdown display' : 'Countdown'}</button>${TOUCH ? '' : '<button data-mode="runsheet">Run sheet</button><button data-mode="admin">Admin</button><button data-mode="companion">Companion</button>'}
      </div>
      <div class="pp-modehint"></div>
      <div class="pp-qr"></div>
      <div class="pp-link"></div>
      <div class="pp-code" hidden></div>
      ${TOUCH ? '<div class="pp-row pp-qrrow"><button class="pp-qrswitch"></button></div>' : ''}
      <div class="pp-pending"></div>
      ${GLASSES ? `<div class="pp-gl" style="display:none"><b>Your glasses</b> showing a pairing code? Type it here for the countdown on them:
        <span class="pp-askrow"><input class="pp-glcode" inputmode="numeric" pattern="[0-9]*" maxlength="7" autocomplete="off" placeholder="######"><button class="pp-glgo">Pair glasses</button></span><div class="pp-glnote"></div></div>` : ''}
      <div class="pp-row"><button class="pp-pair" title="Show a 6-digit code to type on another computer on this network (no QR code or link needed)">Pair a computer</button></div>
      <div class="pp-row"><button class="pp-copy">Copy link</button><button class="pp-renew" title="Sign out every phone, display and Companion: the QR code changes, and each device must scan the new one and pass the number check again (click twice)">Stop sharing</button><button class="pp-toggle"></button></div>
      <div class="pp-peers"></div>
      <div class="pp-rename" hidden><b>Name for this device</b> (e.g. “Sam’s phone”, “FOH overlay”):
        <span class="pp-askrow"><input class="pp-newname" maxlength="40" autocomplete="off"><button class="pp-nameok">Save</button><button class="pp-nameno">Cancel</button></span></div>
      <details class="pp-adv"${TOUCH ? ' hidden' : ''}><summary>Server</summary>
        <div class="pp-row"><input class="pp-server" spellcheck="false"><button class="pp-apply">Apply</button></div>
        <div class="pp-hint pp-serr" hidden>The server address must start with wss://</div>
        <div class="pp-hint">Default: ${RemotePeer.defaultServer()}. Phones on the same Wi-Fi connect directly; otherwise through the server.</div>
      </details>`;
    document.body.appendChild(el);
    el.querySelector('.pp-close').addEventListener('click', () => { el.hidden = true; stopPairing(); });
    el.querySelector('.pp-pair').addEventListener('click', () => (pair.on ? stopPairing() : startPairing()));
    el.querySelector('.pp-qrswitch')?.addEventListener('click', () => {
      if (codeMode()) { localStorage.setItem(TOUCH_QR_KEY, '1'); stopPairing(); }
      else { localStorage.removeItem(TOUCH_QR_KEY); pair.note = ''; }
      renderPanel();
    });
    el.querySelector('.pp-pending').addEventListener('click', ev => {
      const b = ev.target.closest('button[data-act]');
      if (!b) return;
      const row = b.closest('[data-id]');
      const e = peers.get(row.dataset.id);
      if (b.dataset.act === 'edit-ok' || b.dataset.act === 'edit-no') answerEdit(e, b.dataset.act === 'edit-ok');
      else if (b.dataset.act === 'assist-ok' || b.dataset.act === 'assist-no') answerAssist(e, b.dataset.act === 'assist-ok');
      else if (b.dataset.act === 'mg-ok' || b.dataset.act === 'mg-no') answerManage(e, b.dataset.act === 'mg-ok', row.querySelector('input').value);
      else if (b.dataset.act === 'ok') approvePeer(e, row.querySelector('input').value.trim(), row.querySelector('input[type=radio]:checked')?.value);
      else rejectPeer(e);
    });
    const glGo = () => takeGlasses(el.querySelector('.pp-glcode').value);
    el.querySelector('.pp-glgo')?.addEventListener('click', glGo);
    el.querySelector('.pp-glcode')?.addEventListener('keydown', ev => { if (ev.key === 'Enter') glGo(); });
    // Allow waits for the room's name
    el.querySelector('.pp-pending').addEventListener('input', ev => {
      if (!ev.target.classList.contains('pp-mgname')) return;
      ev.target.closest('[data-id]').querySelector('button[data-act=mg-ok]').disabled = !ev.target.value.trim();
    });
    el.querySelector('.pp-pending').addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT' || ev.target.type === 'radio') return;
      const row = ev.target.closest('[data-id]');
      if (row.dataset.kind === 'mg') { if (ev.target.value.trim()) answerManage(peers.get(row.dataset.id), true, ev.target.value); return; }
      if (!row.querySelector('input')) return;
      approvePeer(peers.get(row.dataset.id), ev.target.value.trim(), row.querySelector('input[type=radio]:checked')?.value);
    });
    el.querySelector('.pp-peers').addEventListener('click', ev => {
      const b = ev.target.closest('button[data-dev]');
      if (!b) return;
      const token = b.dataset.token;
      if (b.dataset.dev === 'rename') renameDevice(token);
      else if (b.dataset.dev === 'g2role') setGlassesRole(token, b.dataset.role);
      else if (b.dataset.dev === 'noedit') stopEditing(token);
      else if (b.dataset.dev === 'noassist') stopAssist(token);
      else if (armed(token)) { armedRevoke.delete(token); revokeDevice(token); }
      else { armedRevoke.set(token, Date.now()); renderPanel(); setTimeout(renderPanel, 3100); }
    });
    el.querySelector('.pp-peers').addEventListener('toggle', ev => { if (ev.target.classList.contains('pp-known')) knownOpen = ev.target.open; }, true);
    el.querySelector('.pp-qr').addEventListener('click', showBigQR);
    el.querySelectorAll('.pp-modes button').forEach(b => b.addEventListener('click', () => {
      localStorage.setItem(LINK_MODE_KEY, b.dataset.mode);
      renderPanel();
    }));
    el.querySelector('.pp-copy').addEventListener('click', () => navigator.clipboard && navigator.clipboard.writeText(phoneLink()));
    // Two clicks, like Revoke: a confirm() would stop the timer's page until it's answered (Dec 2026).
    // Called "New code" until Dec 2026: a revoked phone was told to "ask for a new code" (meaning
    // the 6-digit one), and an operator could take that for this button and sign everyone out.
    let renewArmed = 0;
    el.querySelector('.pp-renew').addEventListener('click', ev => {
      const b = ev.currentTarget;
      if (Date.now() - renewArmed > 3000) {
        renewArmed = Date.now(); b.textContent = 'Sure? Every device must scan again'; b.classList.add('pp-armed');
        setTimeout(() => { if (Date.now() - renewArmed >= 3000) { b.textContent = 'Stop sharing'; b.classList.remove('pp-armed'); } }, 3100);
        return;
      }
      renewArmed = 0; b.textContent = 'Stop sharing'; b.classList.remove('pp-armed');
      pairing(true); restart(); renderPanel(true);
    });
    el.querySelector('.pp-nameok').addEventListener('click', () => saveRename());
    el.querySelector('.pp-nameno').addEventListener('click', () => endRename());
    el.querySelector('.pp-newname').addEventListener('keydown', ev => {
      if (ev.key === 'Enter') saveRename(); else if (ev.key === 'Escape') endRename();
    });
    el.querySelector('.pp-toggle').addEventListener('click', () => (enabled ? disable() : enable()));
    el.querySelector('.pp-apply').addEventListener('click', () => {
      const v = el.querySelector('.pp-server').value.trim();
      const bad = !!v && !/^wss?:\/\//i.test(v);
      el.querySelector('.pp-serr').hidden = !bad;    // (not an alert(): that would stop the timer's page)
      if (bad) return;
      if (v && v !== defaultServer()) localStorage.setItem(SERVER_KEY, v); else localStorage.removeItem(SERVER_KEY);
      restart(); renderPanel(true);
    });
    // typing in the panel must not trigger timer shortcuts
    ['keydown', 'keyup'].forEach(t => el.addEventListener(t, e => { if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) e.stopPropagation(); }));
    return el;
  }

  // The QR library only computes the code; we draw it ourselves so every module lands on
  // whole device pixels (no seams) with the standard 4-module white quiet zone around it.
  function qrCanvas(text, cssSize) {
    const tmp = document.createElement('div');
    const q = new window.QRCode(tmp, { text, width: 64, height: 64, correctLevel: window.QRCode.CorrectLevel.M });
    const m = q._oQRCode, n = m.getModuleCount(), quiet = 4, total = n + 2 * quiet;
    const dpr = window.devicePixelRatio || 1;
    const scale = Math.max(1, Math.round(cssSize * dpr / total));        // whole device pixels per module
    const c = document.createElement('canvas');
    c.width = c.height = total * scale;
    c.style.width = c.style.height = (total * scale / dpr) + 'px';
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) {
      if (m.isDark(r, col)) ctx.fillRect((col + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
    return c;
  }

  // Click the code to show it full-screen (easier to scan from a distance)
  function showBigQR() {
    if (!window.QRCode || !qrFor) return;
    injectStyles();
    const ov = document.createElement('div');
    ov.id = 'phone-qr-big';
    ov.title = 'Click to close';
    ov.appendChild(qrCanvas(qrFor, Math.min(window.innerWidth, window.innerHeight) * 0.8));
    const cap = document.createElement('div');
    const lm = linkMode();
    cap.textContent = (lm === 'control' ? 'Scan with a phone to control the timer' :
      lm === 'admin' ? 'Admin code: control, every view, and setting up other computers' :
      'Scan for a view-only ' + (lm === 'runsheet' ? 'run sheet' : 'countdown') + ' display') + ' · click to close';
    ov.appendChild(cap);
    const close = () => { ov.remove(); window.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    ov.addEventListener('click', close);
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
  }

  let qrFor = null, qrLib = null;
  function drawQR(text) {
    const box = panel().querySelector('.pp-qr');
    if (qrFor === text && box.firstChild) return;
    qrFor = text;
    const render = () => {
      box.innerHTML = '';
      try { box.appendChild(qrCanvas(text, 280)); }
      catch (_) { box.textContent = 'QR code unavailable — use Copy link'; }
    };
    if (window.QRCode) return render();
    if (!qrLib) {
      qrLib = document.createElement('script');
      qrLib.src = 'qrcode.min.js';               // qrcodejs 1.0.0 (MIT, qrcode-LICENSE.txt), bundled: no internet needed
      qrLib.onerror = () => { box.textContent = 'QR code unavailable — use Copy link'; };
      document.head.appendChild(qrLib);
    }
    qrLib.addEventListener('load', render, { once: true });
  }

  function renderPanel(force) {
    const el = document.getElementById('phone-panel');
    const btn = document.getElementById('btnshare');
    const lanCount = [...peers.values()].filter(e => e.peer.mode !== 'server').length;   // direct, either way
    if (btn) { btn.textContent = !enabled ? 'share' : peers.size ? `share ${peers.size}` : 'share ·'; btn.classList.toggle('on', enabled); }
    if (MANAGE) renderManageTag();
    if (!el) return;
    const st = el.querySelector('.pp-status');
    st.textContent = statusText; st.dataset.kind = statusKind;
    el.querySelector('.pp-toggle').textContent = enabled ? 'Pause sharing' : 'Resume sharing';   // (Turn off / on until Dec 2026)
    el.querySelector('.pp-toggle').title = enabled ? 'Disconnect every device for now: they keep their access and come back by themselves on Resume' : 'Devices let in before reconnect by themselves';
    el.querySelector('.pp-qr').style.display = enabled ? '' : 'none';
    const mode = linkMode();
    el.querySelectorAll('.pp-modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
    el.querySelector('.pp-modes').style.display = enabled ? '' : 'none';
    // View-only links need pairing server protocol 2; an older server rejects their key
    const oldServer = hosted && serverProtocol < MIN_PROTOCOL[mode];
    el.querySelector('.pp-modehint').innerHTML = !enabled ? '' : oldServer
      ? `<span class="pp-warn">The pairing server is out of date and will refuse ${mode === 'admin' ? 'admin' : mode === 'companion' ? 'Companion' : 'view-only'} links. Update remote-server.js on the server and restart it.</span>`
      : TOUCH ? (mode === 'control'
          ? 'Their phone gets <b>Start</b>, <b>Pause</b>, ±1 min, presets and messages, a virtual Stream Deck, or a countdown display: they choose with ☰ View on their phone.'
          : '<b>View only</b>: a big countdown and messages on their phone. It can’t change the timer.')
      : LINK_MODES[mode].hint;
    el.querySelector('.pp-link').textContent = enabled ? phoneLink() : '';
    const paste = PASTE_MODES.includes(mode);               // meant to be copied, not scanned
    el.querySelector('.pp-link').classList.toggle('pp-paste', paste);
    el.querySelector('.pp-qr').hidden = paste;
    if (enabled && !paste) drawQR(phoneLink());
    renderPairing(el);
    renderGlasses(el);
    const pend = el.querySelector('.pp-pending');
    const rows = pending();
    // Rebuilt only when the requests change (a rebuild loses focus and the caret mid-typing). A new
    // request, or the panel being opened with one waiting, puts the caret in its box (touch too),
    // unless someone is typing in another field.
    const asks = [...peers.values()].filter(e => e.approved && !e.rejected && e.edit === 'asked');   // want to edit the run sheet
    const assists = [...peers.values()].filter(e => e.approved && !e.rejected && e.assist === 'asked');   // want to move the start (assist station)
    const mgAsks = [...peers.values()].filter(e => e.approved && !e.rejected && e.mgAsk);   // a management console's admin phone (manageAsk)
    const sig = rows.map(e => e.id + '|' + (e.suggest || '') + '|' + e.role + '|' + (e.client || '')).join(',') + '/' + asks.map(e => e.id + '|' + deviceLabel(e)).join(',') + '/' + assists.map(e => e.id + '|' + deviceLabel(e)).join(',') + '/' + mgAsks.map(e => e.id + '|' + e.mgAsk.event).join(',');
    const opened = !el.hidden && el.dataset.shown !== '1';
    el.dataset.shown = el.hidden ? '' : '1';
    const changed = pend.dataset.sig !== sig;
    if (changed) {
      const keep = {}, had = pend.contains(document.activeElement) ? document.activeElement.closest('[data-id]')?.dataset.id : null;
      pend.querySelectorAll('[data-id]').forEach(r => { const i = r.querySelector('input'); if (i) keep[r.dataset.id] = i.value; });
      pend.dataset.sig = sig;
      pend.innerHTML = rows.map(e => `<div class="pp-ask" data-id="${e.id}"><b>${e.suggest ? esc(e.suggest) + (e.role === 'view' ? ' (a display)' : '') : e.role === 'view' ? 'A display' : e.role === 'companion' ? 'Companion' : 'A phone'} wants to connect.</b> Type the number it shows${e.role === 'companion' ? ' (in its connection log)' : ''}. A wrong number disconnects it:
        <span class="pp-askrow"><input inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" placeholder="###" value="${esc(keep[e.id] || '')}">
        <button data-act="ok">Let it in</button><button data-act="no">Refuse</button></span>${e.client === 'g2' ? glassesChoice(e) : ''}</div>`).join('') +
        asks.map(e => `<div class="pp-ask" data-id="${e.id}"><b>${esc(deviceLabel(e))} wants to edit the run sheet.</b> You can stop it later (Stop editing, below).
        <span class="pp-askrow"><button data-act="edit-ok">Allow</button><button data-act="edit-no">Refuse</button></span></div>`).join('') +
        assists.map(e => `<div class="pp-ask" data-id="${e.id}"><b>${esc(deviceLabel(e))} wants to move the start time</b> when it hears the speaker begin. Every move shows here with Undo; you can stop it later (Stop moving starts, below).
        <span class="pp-askrow"><button data-act="assist-ok">Allow</button><button data-act="assist-no">Refuse</button></span></div>`).join('') +
        mgAsks.map(e => `<div class="pp-ask pp-mgask" data-id="${e.id}" data-kind="mg"><b>A management console (“${esc(e.mgAsk.event)}”) wants to monitor this timer.</b> It will see the run sheet and the countdown, can chat with you, and can change items after the next one (you're told of each change). It can't control the timer. Name this room so they know which it is:
        <span class="pp-askrow"><input class="pp-mgname" maxlength="40" autocomplete="off" placeholder="Room name, e.g. Room 104" value="${esc(keep[e.id] || '')}">
        <button data-act="mg-ok"${keep[e.id] && keep[e.id].trim() ? '' : ' disabled'}>Allow</button><button data-act="mg-no">Refuse</button></span></div>`).join('');
      const back = had && pend.querySelector(`[data-id="${had}"] input`);
      if (back) { back.focus(); back.setSelectionRange(back.value.length, back.value.length); }
    }
    if ((rows.length || mgAsks.length) && !el.hidden && (changed || opened) && !pend.contains(document.activeElement)) {
      const a = document.activeElement, typing = a && a !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || (a && a.isContentEditable);
      const box = [...pend.querySelectorAll('input')].find(i => !i.value) || pend.querySelector('input');
      if (!typing && box) box.focus();
    }
    const srv = el.querySelector('.pp-server');
    if (force || document.activeElement !== srv) srv.value = serverUrl();
    const live = [...peers.values()].filter(e => !e.rejected);
    const here = new Set([...peers.values()].filter(e => e.approved && e.token).map(e => e.token));
    const away = enabled ? approvedList().filter(x => !here.has(x.t)) : [];
    el.querySelector('.pp-peers').innerHTML = (!peers.size ? (enabled ? '<i>No devices connected</i>' : '') :
      live.map(e => `<div class="pp-dev"><span><b>${esc(deviceLabel(e))}</b> · ` +
        (!e.approved ? '<span class="pp-warn">waiting for its number</span> · ' : '') +
        (e.client === 'manage' && e.approved ? `<span class="pp-admin">monitors this room as “${esc(e.manage.name)}”</span> · `
          : e.client === 'mgr-phone' ? '<span class="pp-view">a management console’s phone</span> · '
          : e.client === 'g2' && e.approved ? `<span class="${e.g2 === 'operator' ? 'pp-admin' : 'pp-view'}">glasses · ${e.g2 === 'operator' ? 'operator' : 'presenter'}</span> · `
          : e.client === 'assist' && e.approved ? (e.assist === 'yes' ? '<span class="pp-admin">assist · moves starts</span> · ' : '<span class="pp-view">assist</span> · ')
          : e.role === 'view' ? '<span class="pp-view">view only</span> · ' : e.role === 'admin' ? '<span class="pp-admin">admin</span> · ' : e.role === 'companion' ? 'Companion · ' : '') +
        (e.edit === 'yes' ? '<span class="pp-admin">editing</span> · ' : '') +
        `${e.peer.mode === 'lan' ? '<b class="pp-lan">LAN direct</b>' : e.peer.mode === 'p2p' ? '<b class="pp-lan" title="A direct link over the internet: not the same network">direct</b>' : '<b class="pp-srv">via server</b>'}</span>` +
        (e.approved && e.token && e.client !== 'mgr-phone' && e.client !== 'adopter' ? deviceButtons(e.token, e.edit === 'yes', e.client === 'g2' ? e.g2 : null, e.assist === 'yes', e.client === 'manage') : '') + '</div>').join('') +
      (lanCount < peers.size ? '<div class="pp-hint">"via server": no direct link could be made (a network in between blocks it).</div>' : '') +
      (shareNote ? `<div class="pp-hint">${shareNote}</div>` : '')) +
      (away.length ? `<details class="pp-known"${knownOpen ? ' open' : ''}><summary>Known devices, not connected (${away.length})</summary>` +
        away.map(x => `<div class="pp-dev"><span><b>${esc(x.name || 'Unnamed device')}</b>${x.manage ? ' · monitors this room as “' + esc(x.manage.name) + '”' : x.role ? ' · ' + esc(deviceKind(x.role)) : ''}${x.edit ? ' · can edit' : ''}${x.assist ? ' · moves starts' : ''}${x.g2 ? ' · glasses, ' + esc(x.g2) : ''}${x.seen ? ' · last seen ' + when(x.seen) : ''}</span>${deviceButtons(x.t, !!x.edit, x.g2 || null, !!x.assist, !!x.manage)}</div>`).join('') +
        '</details>' : '');
  }

  function renderPairing(el) {
    const btn = el.querySelector('.pp-pair'), box = el.querySelector('.pp-code');
    const ok = hosted && serverProtocol >= MIN_PROTOCOL.code;
    const touchCode = enabled && codeMode();
    // On a phone/tablet in code mode: a code whenever the panel is open (after one is used, the
    // note stays up until the panel is opened again)
    if (touchCode && ok && !pair.on && !pair.note && !el.hidden) { startPairing('phone'); return; }
    btn.parentElement.style.display = enabled && !TOUCH ? '' : 'none';
    btn.disabled = !ok;
    btn.textContent = pair.on ? 'Cancel pairing' : 'Pair a computer';
    btn.title = ok || !hosted ? btn.title : 'The pairing server is out of date: update remote-server.js (protocol 6) to pair by code';
    const sw = el.querySelector('.pp-qrswitch');
    if (sw) {
      sw.parentElement.style.display = enabled && codeOk() ? '' : 'none';
      sw.textContent = codeMode() ? 'Show QR code instead' : 'Use a code instead';
    }
    const intro = el.querySelector('.pp-intro');
    if (intro) intro.textContent = touchCode ? 'Your friend types this code on their phone. Choose what their phone becomes:' : 'They scan this code with their phone. Choose what their phone becomes:';
    const codeUp = pair.on || touchCode;                 // a code (or "Getting a code…") in the QR code's place
    box.hidden = !enabled || !(codeUp || pair.note);
    el.querySelector('.pp-qr').style.display = enabled && !codeUp && !PASTE_MODES.includes(linkMode()) ? '' : 'none';   // (a link to copy: no QR code)
    el.querySelector('.pp-link').style.display = codeUp ? 'none' : '';
    const desktopCode = pair.on && pair.kind !== 'phone';  // the overlay code isn't one of the links; the phone code gives the chosen one
    el.querySelector('.pp-modes').style.display = enabled && !desktopCode ? '' : 'none';
    el.querySelector('.pp-modehint').style.display = desktopCode ? 'none' : '';
    if (pair.on && statusKind === 'ok') el.querySelector('.pp-status').textContent = pair.kind === 'phone' ? 'Ready — your friend types this code' : 'Ready — type this code on the other computer';   // not "scan the code"
    if (!pair.on && !(touchCode && !pair.note)) { box.dataset.code = ''; box.innerHTML = pair.note ? `<div class="pp-codehint">${pair.note}</div>` : ''; return; }
    if (box.dataset.code === (pair.code || '-')) return;          // keep the countdown bar running
    box.dataset.code = pair.code || '-';
    const left = pair.code ? Math.max(0, pair.ms - (Date.now() - pair.at)) : 0;
    box.innerHTML = !pair.code ? '<div class="pp-codehint">Getting a code…</div>' :
      `<div class="pp-digits">${pair.code.slice(0, 3)} ${pair.code.slice(3)}</div>` +
      `<div class="pp-ttl" style="animation: pp-ttl ${left}ms linear forwards"></div>` +
      (pair.kind === 'phone'
        ? `<div class="pp-codehint">On your friend’s phone, open <b>${esc(controlPage())}</b> and type this code. The code changes every 30 s and works once.</div>`
        : `<div class="pp-codehint">On the other computer, open <b>${esc(overlayPage())}</b> and type this code. ` +
          'It becomes a countdown overlay. The code changes every 30 s and works once.</div>');
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ─── Proximity check ─────────────────────────────────────────────────────
  // Every new device shows a 3-digit number (not large: readable at arm's length, or read out over
  // the phone) and someone types it here. Only then does it get anything; one wrong number drops it
  // (rejectPeer: 'kick' closes its connection at the server). It keeps a token for next time.
  // The devices that passed: [{t: token, name, role, added, seen}] (older lists held bare tokens)
  function approvedList() {
    try {
      const v = JSON.parse(localStorage.getItem(APPROVED_KEY) || '[]');
      return Array.isArray(v) ? v.map(x => typeof x === 'string' ? { t: x } : x).filter(x => x && typeof x.t === 'string') : [];
    } catch (_) { return []; }
  }
  function saveApproved(list) { localStorage.setItem(APPROVED_KEY, JSON.stringify(list.slice(-64))); }
  function approvedEntry(token) { return approvedList().find(x => x.t === token) || null; }
  function updateApproved(token, fields) {
    const list = approvedList(), x = list.find(y => y.t === token);
    if (x) { Object.assign(x, fields); saveApproved(list); }
  }
  // (function declarations and var here: renderPanel() may run before this part of the file has)
  function cleanName(s) { return typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) : ''; }
  var KIND = { view: 'Display', companion: 'Companion', admin: 'Phone', control: 'Phone' };
  function deviceKind(role) { return (KIND || {})[role] || 'Phone'; }
  function deviceLabel(e) { return e.name || e.suggest || `${deviceKind(e.role)} ${e.n}`; }

  // ─── Devices: names and revoking one ─────────────────────────────────────
  // Each approved device is known by its token, so its name follows it across reconnects. Revoke
  // takes one device out (its approval goes, it's told and disconnected) without Stop sharing's
  // starting everyone again; to come back it has to pass the proximity check.
  // The name is typed in a box under the list (outside .pp-peers, which every renderPanel() redraws),
  // not a prompt(): a prompt stops the timer's page, so the countdown, the deck and the phones froze
  // while it was open (Dec 2026).
  var renaming = null;                           // the token of the device being renamed
  function renameDevice(token) {
    const x = approvedEntry(token);
    if (!x) return;
    const live = [...peers.values()].find(e => e.token === token);
    const box = panel().querySelector('.pp-rename'), input = box.querySelector('.pp-newname');
    renaming = token;
    input.value = x.name || (live ? deviceLabel(live) : '');
    box.hidden = false;
    input.focus(); input.select();
  }
  function saveRename() {
    const token = renaming, name = cleanName(panel().querySelector('.pp-newname').value);
    endRename();
    if (!token || !approvedEntry(token)) return;  // (revoked meanwhile)
    updateApproved(token, { name });
    for (const e of peers.values()) if (e.token === token) e.name = name;
    renderPanel();
  }
  function endRename() { renaming = null; panel().querySelector('.pp-rename').hidden = true; }
  function revokeDevice(token) {
    saveApproved(approvedList().filter(x => x.t !== token));
    for (const e of peers.values()) {
      if (e.token !== token) continue;
      e.rejected = true; e.approved = false;
      try { e.peer.send({ t: 'revoked' }); } catch (_) { /* gone */ }
      setTimeout(() => sendServer({ type: 'kick', id: e.id }), 400);
    }
    renderPanel();
  }
  var armedRevoke = new Map();                   // token -> time the first click armed it (two clicks)
  var knownOpen = false;                         // the "known devices" list is open
  function armed(token) { return !!armedRevoke && armedRevoke.has(token) && Date.now() - armedRevoke.get(token) < 3000; }
  function when(t) {
    if (!t) return '';
    const d = new Date(t), hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ' + hm;
  }
  function deviceButtons(token, editing, g2, assist, mg) {
    return `<span class="pp-devbtns">` +
      (g2 ? `<button data-dev="g2role" data-role="${g2 === 'operator' ? 'presenter' : 'operator'}" data-token="${esc(token)}" title="${g2 === 'operator'
        ? 'Countdown only, in a corner; it can no longer fire Next' : 'Messages and times too, and three taps fire Next'}">${g2 === 'operator' ? 'Make presenter' : 'Make operator'}</button>` : '') +
      (assist ? `<button data-dev="noassist" data-token="${esc(token)}" title="It keeps listening, but can't move the start until you allow it again">Stop moving starts</button>` : '') +
      (editing ? `<button data-dev="noedit" data-token="${esc(token)}" title="It can still see the run sheet; to edit again it has to ask">Stop editing</button>` : '') +
      (mg ? '' : `<button data-dev="rename" data-token="${esc(token)}" title="Give this device a name">Rename</button>`) +
      `<button data-dev="revoke" data-token="${esc(token)}" title="${mg ? 'The console stops seeing this timer and can no longer chat or change items (click twice)' : 'Disconnect this device and remove its approval (click twice)'}"${armed(token) ? ' class="pp-armed"' : ''}>${armed(token) ? 'Sure?' : mg ? 'Stop management' : 'Revoke'}</button></span>`;
  }
  const pending = () => [...peers.values()].filter(e => !e.approved && e.pin && !e.rejected);
  function approvePeer(e, entered, g2) {
    if (!e || e.approved || e.rejected) return;
    if (entered !== e.pin) { rejectPeer(e); return; }
    const token = randomString(24, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
    const now = Date.now();
    const entry = { t: token, name: e.suggest || '', role: e.role, added: now, seen: now };
    if (e.client === 'g2') entry.g2 = e.g2 = g2 === 'operator' ? 'operator' : 'presenter';   // Presenter unless the operator picked otherwise
    if (e.client !== 'mgr-phone' && e.client !== 'adopter') saveApproved(approvedList().concat(entry));   // (an admin phone, a console's or another timer's handing over a link, only asks once: not kept)
    e.approved = true; e.pin = null; e.token = token; e.name = e.suggest || ''; e.edit = 'no'; e.assist = 'no';
    e.peer.send({ t: 'pin-ok', token });       // the phone says hello again and gets its state
    renderPanel();
  }
  // ─── Even G2 glasses: the role is the timer's to give ──────────────────────
  // Presenter (the default): the countdown in a corner; the glasses hold only the view-only link
  // they paired with. Operator: the operator's screen in miniature (messages, times) and three taps
  // fire Next; only then does the timer send them the control link. The record is kept with the
  // approval (remote_approved .g2) and enforced here (onPhoneMessage), whatever the glasses send.
  function glassesChoice(e) {
    return `<span class="pp-g2">Show as: <label><input type="radio" name="g2-${e.id}" value="presenter" checked> Presenter</label>
      <label><input type="radio" name="g2-${e.id}" value="operator"> Operator</label>${e.wants === 'operator' ? ' <i>(asks to be the operator’s)</i>' : ''}</span>`;
  }
  function sendGlassesRole(e) {
    if (e.g2 === 'operator') e.peer.send(e.role === 'view' ? { t: 'role', role: 'operator', frag: shareFragment('control') } : { t: 'role', role: 'operator' });
    else e.peer.send({ t: 'role', role: 'presenter' });
  }
  function glassesCommand(m) {
    const rs = window.runsheet, api = typeof processTimerApiMessage === 'function' ? processTimerApiMessage : null;
    if (!api) return;
    if (m.cmd === 'runsheetnext' || m.cmd === 'runsheetprev' || m.cmd === 'pause' || m.cmd === 'quiet') api(ALLOWED[m.cmd](m));
    else if (m.cmd === 'reset' && rs && rs.reset) rs.reset();
    else if (m.cmd === 'autostart' && rs && rs.setAutostart) rs.setAutostart(m.on === true);
  }
  function setGlassesRole(token, role) {
    role = role === 'operator' ? 'operator' : 'presenter';
    updateApproved(token, { g2: role });
    for (const e of peers.values()) if (e.token === token && e.client === 'g2') { e.g2 = role; sendGlassesRole(e); }
    renderPanel();
  }
  function rejectPeer(e) {
    if (!e) return;
    e.rejected = true; e.pin = null;
    try { e.peer.send({ t: 'pin-rejected' }); } catch (_) { /* gone */ }
    setTimeout(() => sendServer({ type: 'kick', id: e.id }), 400);   // after it has seen why
    renderPanel();
  }

  // Once a phone is connected (and approved), the code is put away: it needn't stay on screen
  // for anyone walking past to scan. Opened again with the share button when wanted.
  function panelConnected() {
    const el = document.getElementById('phone-panel');
    if (!el || el.hidden || pending().length) return;
    const big = document.getElementById('phone-qr-big');
    if (big) big.remove();
    el.hidden = true;
    stopPairing();
    renderPanel();
  }

  // ─── On / off ────────────────────────────────────────────────────────────

  // On a phone or tablet, sharing keeps the screen on: a locked screen (or the browser in the
  // background) freezes the page, and its devices, glasses most of all on one phone, lose the timer.
  // A wake lock goes when the page is hidden, so it's asked for again when it's back.
  let wakeLock = null;
  async function keepAwake() {
    if (!TOUCH || !enabled || wakeLock || document.hidden || !('wakeLock' in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; }
    catch (_) { /* not allowed right now (no user gesture yet, low battery) */ }
    if (wakeLock && !enabled) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  if (TOUCH) {
    document.addEventListener('visibilitychange', keepAwake);
    document.addEventListener('pointerdown', keepAwake, true);   // Safari wants a user gesture for the first one
  }

  function enable() {
    enabled = true;
    localStorage.setItem(ENABLED_KEY, '1');
    if (typeof processTimerApiMessage === 'function') processTimerApiMessage({ cmd: 'opened' });   // fill `state`
    connect();
    renderPanel();
    keepAwake();
  }
  function disable() {
    enabled = false;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    localStorage.removeItem(ENABLED_KEY);
    clearTimeout(retryTimer);
    if (ws) { const s = ws; ws = null; s.close(); }
    for (const id of [...peers.keys()]) removePeer(id);
    setStatus('Paused', 'idle');
  }
  function restart() {
    if (!enabled) return;
    if (ws) { const s = ws; ws = null; s.close(); }
    for (const id of [...peers.keys()]) removePeer(id);
    connect();
  }

  function togglePanel() {
    const el = panel();
    el.hidden = !el.hidden;
    if (el.hidden) stopPairing();
    if (!el.hidden) {
      if (TOUCH && !pair.on) pair.note = '';      // a fresh code each time it's opened
      document.dispatchEvent(new CustomEvent('timer-panel', { detail: 'phone' }));   // one panel at a time
      if (!enabled) enable();
      renderPanel(true);
    }
  }

  function init() {
    installBus();
    document.getElementById('btnshare')?.addEventListener('click', togglePanel);
    document.addEventListener('timer-panel', e => { const el = document.getElementById('phone-panel'); if (e.detail !== 'phone' && el) { el.hidden = true; stopPairing(); } });
    if (localStorage.getItem(ENABLED_KEY) === '1') { panel(); enable(); }
    renderPanel();
  }

  // "Take back control" (the touch ⋯ menu, once a friend has been let in): every device is told and
  // dropped at once, the approvals go, new keys make their saved links useless, and sharing turns
  // off. "Let a friend control this timer" starts again from scratch.
  function shared() { return enabled && (peers.size > 0 || approvedList().length > 0); }
  function takeBack() {
    for (const e of peers.values()) {
      e.rejected = true; e.approved = false;
      try { e.peer.send({ t: e.token ? 'revoked' : 'pin-rejected' }); } catch (_) { /* gone */ }
      setTimeout(() => sendServer({ type: 'kick', id: e.id }), 400);   // after it has seen why
    }
    saveApproved([]);
    const el = document.getElementById('phone-panel');
    if (el) { el.hidden = true; stopPairing(); }
    setTimeout(() => { pairing(true); disable(); }, 600);
  }

  function openPanel() { const el = panel(); if (el.hidden) togglePanel(); }
  // The phone's Back button closes the panel (and the full-screen code) before anything else
  if (typeof BackGuard !== 'undefined') BackGuard.register(() => {
    const big = document.getElementById('phone-qr-big');
    if (big) { big.click(); return true; }
    const el = document.getElementById('phone-panel');
    if (el && !el.hidden) { el.hidden = true; stopPairing(); return true; }
    return false;
  });

  // linkFor(mode, extra): a phone link (extra fields added, e.g. {m: 'deck', dm: 'mini'} = straight to that
  // deck size); approve(id, number): the proximity check from elsewhere (the pop-up virtual deck's Show on a phone)
  function linkFor(mode, extra) {
    const u = new URL(phoneLink(mode));
    const h = new URLSearchParams(u.hash.slice(1));
    for (const [k, v] of Object.entries(extra || {})) if (/^[a-z]{1,3}$/.test(k) && /^[\w-]{1,20}$/.test(String(v))) h.set(k, v);
    u.hash = h.toString();
    return u.toString();
  }
  function approveFrom(id, entered) { const e = peers.get(id); if (e) { approvePeer(e, String(entered || '').trim()); renderPanel(); } }
  // …and refuse(id) (a device waiting for its number), revoke(token) (an approved one: told, disconnected,
  // forgotten), newCode() (every device out, new keys: Stop sharing without its second click, which the caller asks)
  function refuseFrom(id) { const e = peers.get(id); if (e && !e.approved) { rejectPeer(e); renderPanel(); } }
  function newCodeFrom() { pairing(true); restart(); renderPanel(true); }
  window.remoteControl = { open: openPanel, toggle: togglePanel, enable, disable, takeBack, linkFor, approve: approveFrom, refuse: refuseFrom, revoke: revokeDevice, newCode: newCodeFrom, get enabled() { return enabled; }, get shared() { return shared(); }, refresh: () => renderPanel(), get peers() { return peers; }, get state() { return state; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
