/*!
 * runsheet.js
 * Run sheet controller for the Presentation Timer (controller window only).
 *
 *  - Next (Page Down, Stream Deck, editor) logs the actual start, sets the message to
 *    the item name, sets the default duration and starts the timer.
 *  - Back (Page Up, Stream Deck, editor) undoes the last Next exactly, by restoring
 *    the timer snapshot taken just before it.
 *  - Draws the previous / now / next dashboard and works out ahead / behind.
 *
 * Storage (shared with the editor window, runsheet.html):
 *   runsheet        the sheet (written by the editor)
 *   runsheet_state  show state: active, index, history, log (written only here)
 *   runsheet_cmd    commands from the editor (read and removed here)
 *   runsheet_live   status text for the editor (written here, ~1/s on change)
 * MIT Licensed
 */

/* global RunsheetCore, processTimerApiMessage, timeProvider, setHtmlClass, clearHtmlClass */

(function () {
  'use strict';

  const params = new URLSearchParams(location.search);
  if (params.has('presenter')) return;   // controller only
  if (typeof RunsheetCore === 'undefined') return;

  const C = RunsheetCore;
  const STINGS = !!(window.TimerFeatures && TimerFeatures.stings);   // walk-up stings: an alpha-only trial (features.js, sting-player.js)
  const SHEET_KEY = 'runsheet', STATE_KEY = 'runsheet_state', CMD_KEY = 'runsheet_cmd', LIVE_KEY = 'runsheet_live';
  const ON_TIME_SEC = 30;        // within this many seconds counts as "on time"
  const MAX_HISTORY = 200;

  const readJSON = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (_) { return def; } };
  const emptyState = () => ({ active: false, index: -1, currentId: null, finished: false, history: [], log: [], dayBase: null });

  let sheet = readJSON(SHEET_KEY, { title: '', perItem: 20, items: [] });
  const savedState = readJSON(STATE_KEY, null);
  let state = Object.assign(emptyState(), savedState || {});
  let norm = C.normalise(sheet);
  if (!savedState && norm.items.length) state.active = true;   // first run with a sheet already loaded

  const api = msg => (typeof processTimerApiMessage === 'function' ? processTimerApiMessage(msg) : undefined);
  const now = () => timeProvider.now();
  const isActive = () => !!state.active && norm.items.length > 0;
  const idxOf = id => norm.items.findIndex(it => it.id === id);

  function dayBaseNow() {
    const d = timeProvider.date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  // First item to run after index `from` (skips the finish marker and cancelled items); -1 if none.
  const runs = j => j !== norm.endIdx && !norm.items[j].hidden && !norm.items[j].cancelled;
  function nextIndex(from) {
    for (let j = from + 1; j < norm.items.length; j++) if (runs(j)) return j;
    return -1;
  }

  // Planned start of item i as a timestamp (ms), or null if not yet known.
  function plannedMs(plannedSec) {
    if (plannedSec == null) return null;
    if (norm.anchored) return (state.dayBase != null ? state.dayBase : dayBaseNow()) + plannedSec * 1000;
    // Unanchored: pinned to the actual start of the first item run in this show
    const first = state.log.find(e => e.id !== 'end');
    const fi = first ? idxOf(first.id) : -1;
    if (!first || fi < 0) return null;
    return (first.orig != null ? first.orig : first.actual) + (plannedSec - norm.items[fi].planned) * 1000;   // orig: before a Restart
  }
  const plannedStartMs = i => (norm.items[i] ? plannedMs(norm.items[i].planned) : null);
  const plannedFinishMs = () => plannedMs(norm.finishPlanned);
  // A sheet without start times before its first Next: its times as if it started now. For showing
  // only (the phones' list, the status line); lateness and the log never use them.
  function provisionalMs(plannedSec) {
    if (plannedSec == null || norm.anchored || state.finished || state.log.some(e => e.id !== 'end')) return null;
    const f = nextIndex(-1);
    return f < 0 ? null : now() + (plannedSec - norm.items[f].planned) * 1000;
  }

  // ─── Actions ──────────────────────────────────────────────────────────────

  let lastAction = 0;
  function debounced() {               // a bouncing clicker shouldn't skip two items
    const t = Date.now();
    if (t - lastAction < 300) return true;
    lastAction = t;
    return false;
  }

  function pushHistory() {
    state.history.push({
      timer: api({ cmd: 'snapshot' }),
      index: state.index, currentId: state.currentId, finished: state.finished,
      logLen: state.log.length, dayBase: state.dayBase,
    });
    if (state.history.length > MAX_HISTORY) state.history.shift();
  }

  function startItem(i) {
    const it = norm.items[i];
    if (state.dayBase == null) state.dayBase = dayBaseNow();
    state.index = i; state.currentId = it.id; state.finished = false;
    state.standby = false;                        // (the timer's start below ends its standby)
    const entry = { id: it.id, name: it.name, planned: null, plannedDur: it.eff, actual: now() };
    state.log.push(entry);
    entry.planned = plannedStartMs(i);            // after push: an unanchored show is pinned to its first entry
    const ms = it.eff * 1000;
    itemDefault(ms);
    api({ cmd: 'start', msecs: ms });
    noteTimerStart();
    // The item's name is the item layer of the message; a new item also drops the operator's message
    // and quiet mode (what was said to the last speaker isn't for this one)
    api({ cmd: 'itemmessage', text: it.name });
    api({ cmd: 'custommessage', text: '' });
    api({ cmd: 'quiet', on: false });
    // A walk-up sting plays on into the items after it (an introduction over it, then the speaker's
    // countdown) until another sting or a video item starts (the owner's call), or the operator fades it
    if (it.video) { stopStings(); playItemVideo(it); }   // the player restarts the timer at the video's length
    else stopRunsheetVideo();                     // moving on from a video item stops its video
    if (STINGS && it.sting && !it.video) playSting(it);   // a walk-up sting: plays over the start, the item keeps its time (it stops the last one)
  }

  // The editor's Restart: the countdown again from the current item's full time (or the default
  // duration outside the run sheet). Only the timer: no log entry, message or video.
  // The item gets its full time from now (a long introduction, a late walk-on), so its start in
  // the log moves to now and everything after it runs that much later (see lateness()).
  function restartCountdown() {
    const it = isActive() && !state.finished ? norm.items.find(x => x.id === state.currentId) : null;
    if (!it) { api({ cmd: 'start' }); return; }
    api({ cmd: 'start', msecs: it.eff * 1000 });
    noteTimerStart();
    api({ cmd: 'quiet', on: false });
    const e = state.log[state.log.length - 1];
    if (e && e.id === it.id) {
      if (e.orig == null) e.orig = e.actual;      // keeps an unanchored sheet pinned to the first start
      e.actual = now();
      e.restarts = (e.restarts || 0) + 1;
    }
    commit();
  }

  // The clock was corrected (inettime.js; timer.js moves the countdown): what happened stays what
  // happened, so the log and Back's snapshots move with it. Planned clock times don't, except an
  // unanchored sheet's, which are counted from the first actual start.
  document.addEventListener('clock-moved', ev => {
    const ms = ev.detail;
    if (state.timerStart != null) state.timerStart += ms;
    for (const e of state.log) {
      e.actual += ms;
      if (e.orig != null) e.orig += ms;
      if (e.planned != null && !norm.anchored) e.planned += ms;
    }
    for (const h of state.history) {
      if (!h.timer) continue;
      for (const k of ['startedAt', 'endsAt', 'seekEndsAt', 'pausedAt']) if (Number.isFinite(h.timer[k])) h.timer[k] += ms;
    }
    commit();
  });

  // The timer's start was moved by ms (the shiftstart command: the assist station's "started
  // here"). If it's this item's countdown, the log's actual start moves with it (orig keeps the
  // first, as for a restart) and syncFromTimer keeps following it.
  // whole: the end moved too (shiftPolicy), so the start times written on later rows move with it.
  function startShifted(was, ms, whole) {
    if (!isActive() || state.finished || state.timerStart == null || was !== state.timerStart) return;
    state.timerStart += ms;
    const e = state.log[state.log.length - 1];
    if (e && e.id === state.currentId) {
      if (e.orig == null) e.orig = e.actual;
      e.actual += ms;
    }
    const src = liveItem();
    if (whole && src) {
      const sec = Math.sign(ms) * Math.round(Math.abs(ms) / 1000);   // so an Undo puts them back exactly
      C.shiftStarts(sheet, sheet.items.indexOf(src), sec);
      writeSheet();
    }
    commit();
  }
  // In run sheet mode the sheet decides how a moved start (shiftstart) moves the timer, for the
  // item running now (the timer's start, `startedAt`, is the item's): if the next item starts by
  // itself at a set time (its auto tick), only the start moves and the end stays; otherwise the
  // whole timer moves and the later start times follow. null: not the run sheet's decision.
  function shiftPolicy(startedAt) {
    if (!liveItem() || state.timerStart == null || startedAt !== state.timerStart) return null;
    const nj = nextIndex(state.index), nx = nj >= 0 ? norm.items[nj] : null;
    if (nx && nx.auto && nx.start != null) {
      const at = plannedStartMs(nj);
      return { whole: false, why: `${nx.name || 'The next item'} starts by itself${at != null ? ' at ' + clockOf(at) : ''}, so only the start moves: the end stays.` };
    }
    return { whole: true, why: 'The whole timer moves: the speaker keeps their full time, and the later start times in the run sheet move with it.' };
  }

  function finishShow() {
    state.finished = true;
    const end = norm.endIdx >= 0 ? norm.items[norm.endIdx] : null;
    state.log.push({ id: 'end', name: end ? end.name : 'Finish', planned: plannedFinishMs(), plannedDur: 0, actual: now() });
    api({ cmd: 'itemmessage', text: '' });
  }

  function next() {
    if (!isActive()) return false;
    if (debounced()) return false;
    if (state.finished) { flash('End of run sheet — Back to undo'); return false; }
    const j = nextIndex(state.index);
    pushHistory();
    if (j < 0) finishShow(); else startItem(j);
    commit();
    return true;
  }

  function goTo(id) {
    if (!isActive()) return false;
    const i = idxOf(id);
    if (i < 0 || !runs(i)) return false;          // a cancelled item is reinstated first
    pushHistory();
    startItem(i);
    commit();
    return true;
  }

  function back() {
    if (!isActive()) return false;
    if (debounced()) return false;
    const undone = state.currentId;
    const h = state.history.pop();
    if (!h) { flash('Nothing to go back to'); return false; }
    stopRunsheetVideo();                          // undoing a video item stops it (it's then cued again)
    stopStings(undone);                           // and its walk-up sting stops at once (one from an earlier item plays on)
    if (h.timer) api({ cmd: 'restore', state: h.timer });
    if (h.timer && h.timer.standby && h.index < 0) { state.standby = true; sendStandby(); }   // back to before the show: standing by again
    state.index = h.index; state.currentId = h.currentId; state.finished = h.finished;
    state.log.length = Math.min(state.log.length, h.logLen);
    state.dayBase = h.dayBase;
    state.timerStart = h.timer ? h.timer.startedAt : null;
    // Back onto an item that was hidden after it ran: it's live again, so it shows again
    const back = !state.finished && state.index >= 0 ? sheet.items.find(x => x.id === state.currentId) : null;
    if (back && back.hidden) { delete back.hidden; writeSheet(); }
    commit();
    return true;
  }

  function resetShow() {
    const wasStandby = state.standby;
    state = Object.assign(emptyState(), { active: state.active });
    hardMiss.clear(); armedAt.clear();
    // Hidden items were deleted after they ran; kept only for the log, which a reset clears
    if (sheet.items.some(x => x.hidden)) { sheet.items = sheet.items.filter(x => !x.hidden); writeSheet(); }
    if (isActive() && nextIndex(-1) >= 0) enterStandby();
    else nothingToRun(wasStandby);
    commit();
  }
  // No item to stand by with (the sheet cleared, or only the finish left): the last item's name
  // goes from the screen, and standby with it. Until Dec 2026 the name stayed after Clear and
  // Reset show, and nothing on the timer could take it away.
  function nothingToRun(wasStandby) {
    state.standby = false;
    if (wasStandby) api({ cmd: 'standby', on: false });
    api({ cmd: 'itemmessage', text: '' });
  }

  // ─── Standby and auto start ───────────────────────────────────────────────
  // After Reset show the timer stands by: paused at the first item's full time with its name as
  // the message, the notice "Standing by." (timer.js). Resume or restart on the timer (keys, phones,
  // Companion) then starts the show like Next (standbyStart). With a start time typed for the first
  // item and auto start ticked, the notice counts down ("Standing by to start in 5:23…") and the
  // show starts on its own at that time: checked from a worker tick, so a hidden or minimized timer
  // window still does it on time. It doesn't start late: if the timer wasn't open at the time, it
  // waits for Next.
  // The first item's start, when an auto start can be offered for it (before the show, still ahead)
  function autostartOffer() {
    if (!isActive() || state.index >= 0 || state.finished) return null;
    const p0 = firstStartMs();
    return p0 != null && p0 > now() ? p0 : null;
  }
  function firstStartMs() {
    const first = nextIndex(-1);
    return norm.anchored && first >= 0 ? plannedStartMs(first) : null;
  }
  // The first item's tick in the editor (its `auto`, a hard start) is the auto start: the dashboard's and
  // editor header's "Auto start at …" boxes set the same thing
  function firstAuto() {
    const f = nextIndex(-1);
    return f >= 0 && !!norm.items[f].auto;
  }
  function autostartAt() {
    const p0 = firstAuto() ? firstStartMs() : null;
    return p0 != null && p0 > now() ? p0 : null;
  }
  let sentStandby = '', armedFor = null;
  const standbyArgs = () => ({ at: autostartAt(), start: autostartOffer() });   // start: the first item's start, still ahead
  function sendStandby() {
    const a = standbyArgs();
    sentStandby = JSON.stringify(a);
    api({ cmd: 'standby', on: true, at: a.at, start: a.start });
  }
  function enterStandby() {
    const first = nextIndex(-1);
    if (first < 0) return;
    const it = norm.items[first], ms = it.eff * 1000;
    itemDefault(ms);
    api({ cmd: 'start', msecs: ms });
    // paused a moment after the start: paused at exactly N.000 s the display reads N+1 (as dropPlayer's rewind)
    setTimeout(() => { const s = api({ cmd: 'snapshot' }); if (state.standby && s && s.pausedAt == null) api({ cmd: 'pause' }); }, 60);
    api({ cmd: 'itemmessage', text: it.name });
    api({ cmd: 'custommessage', text: '' });
    api({ cmd: 'quiet', on: false });
    state.standby = true;
    sendStandby();
  }
  function standbyStart() {
    if (!isActive() || !state.standby || state.index >= 0 || state.finished) return false;
    next();
    return true;
  }
  function setAutostart(on) {
    const f = nextIndex(-1);
    if (f < 0) return;
    if (on) sheet.items[f].auto = true; else delete sheet.items[f].auto;
    writeSheet();
    if (state.standby) sendStandby();
    commit();
  }
  // Hard starts during the show: an upcoming item ticked in the editor (auto, with its own start time)
  // starts by itself when its time comes, whatever is running, but only if it's the next item. If items
  // before it haven't run yet it doesn't jump: its row flashes red in the editor (hardMiss) and the
  // dashboard says why. Like the first item's auto start it arms while counting down to its time and
  // fires once, so it never starts late (a timer opened after the time) or again after Back.
  const armedAt = new Map(), hardMiss = new Set();
  function hardStartTick() {
    for (const id of hardMiss) { const j = idxOf(id); if (j < 0 || j <= state.index || state.finished || !norm.items[j].auto) hardMiss.delete(id); }
    if (!isActive() || state.index < 0 || state.finished || !norm.anchored) return;
    const t = now(), nx = nextIndex(state.index);
    for (let j = state.index + 1; j < norm.items.length; j++) {
      const it = norm.items[j];
      if (!it.auto || !runs(j) || it.startDerived) continue;
      const p = plannedStartMs(j);
      if (p == null) continue;
      if (t < p) { armedAt.set(it.id, p); continue; }
      if (armedAt.get(it.id) !== p) continue;      // not counted down to here, or already handled
      armedAt.delete(it.id);
      if (j === nx) { lastAction = 0; next(); return; }
      hardMiss.add(it.id);
      flash(`${it.name || 'An item'} was due to start at ${clockOf(p)}, but the items before it haven't run`);
      commit();
    }
  }
  function standbyTick() {
    if (!state.standby) { hardStartTick(); return; }
    const s = api({ cmd: 'snapshot' });
    if (s && !s.standby) { state.standby = false; commit(); return; }   // started some other way (a preset, the API)
    // Armed while it counts down to the start time; fires once when it gets there. So it never starts
    // late (a timer opened after the time) and Back to before the show doesn't start it again.
    const p0 = firstAuto() ? firstStartMs() : null, t = now();
    if (p0 != null && t < p0) armedFor = p0;
    else if (p0 != null && armedFor === p0 && isActive() && state.index < 0 && !state.finished) { armedFor = null; lastAction = 0; next(); return; }
    if (JSON.stringify(standbyArgs()) !== sentStandby) sendStandby();     // the start time was edited, or auto start ticked
  }
  (function ticker(fn, ms) {                     // a worker's tick: not slowed in a hidden window
    try {
      const w = new Worker(URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},' + ms + ');'], { type: 'text/javascript' })));
      w.onmessage = fn; w.onerror = () => { w.terminate(); setInterval(fn, ms); };
      return;
    } catch (_) { /* no workers */ }
    setInterval(fn, ms);
  })(standbyTick, 500);

  // ─── Changing the current item's time ─────────────────────────────────────
  // The run sheet and the countdown are kept in step: a new duration (or end) for the item
  // running now moves the timer's end, and time added or taken off on the timer (Ctrl+arrows,
  // ↑/↓, a phone, Companion) becomes the item's duration. A pause is neither: it doesn't change
  // the time allotted (seekEndsAt − startedAt − pauseAcum), it makes the show late.

  function writeSheet() {
    localStorage.setItem(SHEET_KEY, JSON.stringify(sheet));
    norm = C.normalise(sheet);
  }
  function noteTimerStart() {
    const s = api({ cmd: 'snapshot' });
    state.timerStart = s ? s.startedAt : null;
  }
  const allottedMs = s => s.seekEndsAt - s.startedAt - (s.pauseAcum || 0);
  const timerEndMs = s => s.seekEndsAt + (s.pausedAt != null ? now() - s.pausedAt : 0);
  function liveItem(id) {
    if (!isActive() || state.finished || state.index < 0 || (id && id !== state.currentId)) return null;
    return sheet.items.find(x => x.id === state.currentId) || null;
  }
  // The item's new duration; the start times written on later rows move by the same amount
  // (shift), so the rest of the day follows. curEnd (a new end time) leaves them alone: the
  // editor has just set the next start itself.
  function setLiveDuration(src, sec, shift) {
    const i = sheet.items.indexOf(src);
    const oldEff = norm.items[i] ? norm.items[i].eff : sec;
    src.duration = sec;
    if (shift) C.shiftStarts(sheet, i, sec - oldEff);
    writeSheet();
  }
  function bumpTimer(ms) {
    if (Math.abs(ms) >= 1) api({ cmd: 'adjust', addtime: ms > 0, msecs: Math.abs(ms) });
  }
  // A new duration for the item running now (null: back to the planned one)
  function curDuration(id, sec) {
    const src = liveItem(id);
    const s = api({ cmd: 'snapshot' });
    if (!src || !s) return false;
    if (sec == null) {                              // cleared: what the sheet would give it
      const copy = JSON.parse(JSON.stringify(sheet));
      copy.items.find(x => x.id === src.id).duration = null;
      sec = C.normalise(copy).items[sheet.items.indexOf(src)].eff;
    }
    const bump = sec * 1000 - allottedMs(s);
    if (timerEndMs(s) + bump <= now() + 1000) { flash('Too late for that duration: more of it has already gone'); return false; }
    bumpTimer(bump);
    setLiveDuration(src, Math.round(sec), true);
    syncSeen = null;
    commit();
    return true;
  }
  // The item running now ends at endClock (a time of day, on this computer's clock). With nextId,
  // that's the next item's new start (its start time from the editor), and everything after the
  // next item moves by as much; without, everything after the live item moves.
  // A time of day (seconds) as a timestamp: the one nearest the item running now (past midnight too)
  function clockToMs(sec) {
    const DAY = 86400e3, e = state.log[state.log.length - 1];
    const ref = e ? e.actual : now();
    let t = (state.dayBase != null ? state.dayBase : dayBaseNow()) + (sec % 86400) * 1000;
    while (t < ref - DAY / 4) t += DAY;
    while (t > ref + DAY * 3 / 4) t -= DAY;
    return t;
  }
  function curEnd(id, endClock, nextId) {
    const src = liveItem(id);
    const s = api({ cmd: 'snapshot' });
    if (!src || !s || endClock == null || !isFinite(endClock)) return false;
    const endMs = clockToMs(endClock);
    if (!(endMs > now() + 1000)) { flash('That end time has already passed'); return false; }
    const bump = endMs - timerEndMs(s);
    bumpTimer(bump);
    const sec = Math.max(1, Math.round((allottedMs(s) + bump) / 1000));
    const ni = nextId ? sheet.items.findIndex(x => x.id === nextId) : -1;
    if (ni > sheet.items.indexOf(src) && !sheet.items[ni].hidden && !sheet.items[ni].cancelled) {
      const oldStart = norm.items[ni].planned;
      setLiveDuration(src, sec, false);
      sheet.items[ni].start = endClock % 86400;
      C.shiftStarts(sheet, ni, C.dayDelta(oldStart, endClock));
      writeSheet();
    } else {
      setLiveDuration(src, sec, true);
    }
    syncSeen = null;
    commit();
    return true;
  }
  // The live item's new name on the presenter's screen, if its name is what's showing there
  function liveName(id, name) {
    const src = liveItem(id);
    if (!src || typeof name !== 'string') return false;
    name = name.trim().slice(0, 300);
    const e = state.log[state.log.length - 1];
    const s = api({ cmd: 'snapshot' });
    const shown = s ? ('itemMessage' in s ? s.itemMessage : s.message) : null;
    if (e && e.id === src.id && (shown === e.name || shown === src.name)) api({ cmd: 'itemmessage', text: name });
    if (e && e.id === src.id) e.name = name;
    if (src.name !== name) { src.name = name; writeSheet(); }
    commit();
    return true;
  }
  // Time changed on the timer → the item's duration. Only for the countdown this run sheet
  // started (a new one typed on the timer isn't the item's), not for video items (their timer is
  // the video's length), and once the value has held for two checks (keys held down).
  let syncSeen = null;
  function syncFromTimer() {
    const src = liveItem();
    const s = src ? api({ cmd: 'snapshot' }) : null;
    if (!src || !s || src.video || state.timerStart == null || s.startedAt !== state.timerStart) { syncSeen = null; return; }
    const sec = Math.round(allottedMs(s) / 1000);
    const it = norm.items[sheet.items.indexOf(src)];
    if (!it || Math.abs(sec - it.eff) < 1 || sec < 1) { syncSeen = null; return; }
    if (syncSeen !== sec) { syncSeen = sec; return; }
    syncSeen = null;
    setLiveDuration(src, sec, true);
    commit();
  }

  // Items set the timer's default (their length). The operator's own default is kept in
  // state.ownDefault the first time, and put back when run sheet mode goes off.
  function itemDefault(ms) {
    if (state.ownDefault == null) { const s = api({ cmd: 'snapshot' }); if (s && s.defaultDuration > 0) state.ownDefault = s.defaultDuration; }
    api({ cmd: 'default', msecs: ms });
  }

  // Turning run sheet mode off leaves the timer as a plain timer: the item's name goes (the
  // operator's own message stays), any run sheet video stops, the operator's own default comes
  // back, and it's paused at the start of that countdown, ready for Space.
  function setActive(on) {
    const was = isActive();
    state.active = !!on;
    if (!state.active && state.standby) { state.standby = false; api({ cmd: 'standby', on: false }); }
    if (!state.active) api({ cmd: 'itemmessage', text: '' });   // even with an empty sheet (was false): a name left up goes
    if (was && !state.active) {
      stopRunsheetVideo();
      stopStings();
      if (state.ownDefault > 0) api({ cmd: 'default', msecs: state.ownDefault });
      state.ownDefault = null;
      api({ cmd: 'start' });
      // paused a moment after the start: paused at exactly N.000 s the display reads N+1 (as enterStandby)
      setTimeout(() => { const s = api({ cmd: 'snapshot' }); if (!isActive() && s && s.pausedAt == null) api({ cmd: 'pause' }); }, 60);
    }
    commit();
  }

  function commit() {
    keepStings();
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
    render();
    preloadNext();
  }

  // ─── Videos ───────────────────────────────────────────────────────────────
  // An item can carry a video (item.video {key, name, duration}, stored by the editor in the
  // browser: video-store.js) and a before-play setting (item.videoIdle 'show' | 'hide').
  // Next on such an item plays it at once; to make that instant, the NEXT item's video is
  // cued in the player while the current item runs. The item's name is the message. When
  // the video ends the sheet stays on the item (player back to before-play, timer 0:00).

  const vp = () => window.videoPlayer || null;

  async function cueItemVideo(it) {
    const p = vp();
    if (!p || !p.isOpen() || !window.videoStore) return false;
    let blob = null;
    try { blob = await window.videoStore.get(it.video.key); } catch (_) { /* missing */ }
    if (!blob) { flash(`The video for "${it.name}" isn't stored in this browser. Add it again in the run sheet editor.`); return false; }
    return p.load(URL.createObjectURL(blob), {
      name: it.video.name, idle: it.videoIdle, controls: false, message: it.name,
      revoke: true, tag: it.id, onEnd: 'recue',
      history: { kind: 'runsheet', key: it.video.key, size: it.video.size },
    });
  }

  function playItemVideo(it) {
    const p = vp();
    if (!p) return;
    // Opening the player needs a key press or click; Next from the keyboard or a clicker is one
    if (!p.isOpen() && !p.open()) { flash('Click "video" to open the player window, then press Next again'); return; }
    const st = p.state();
    if (st.cued && st.cued.tag === it.id) { p.play(); return; }   // preloaded: starts at once
    // Not preloaded: fetch it, then play. Hold the next preload meanwhile, or it could take
    // this video's place in the player.
    pendingPlay = it.id;
    cueItemVideo(it).then(ok => {
      const c = p.state().cued;
      if (ok && state.currentId === it.id && c && c.tag === it.id) p.play();
    }).finally(() => { if (pendingPlay === it.id) pendingPlay = null; preloadNext(); });
  }
  let pendingPlay = null;

  // Stops a run sheet video that's playing (not a dropped one), leaving the timer to the sheet
  function stopRunsheetVideo() {
    const p = vp();
    const st = p && p.state();
    if (st && st.playing && st.playing.tag && !st.playing.sting) p.stop({ quiet: true });   // (a sting plays on: stopStings)
  }

  // ─── Walk-up stings (sting-player.js) ──────────────────────────────────────
  function playSting(it) {
    const sp = window.stingPlayer;
    if (!sp) return;
    sp.play(it).then(r => {
      if (r === 'no-player') flash(`"${it.name}" has a video sting: click "video" to open the player window`);
      else if (r === 'missing') flash(`The walk-up sting for "${it.name}" isn't stored in this browser. Add it again in the run sheet editor.`);
      else if (r === 'no-output') flash(`The walk-up sting for "${it.name}" didn't play: the show's sound card isn't connected`);
    });
  }
  function stopStings(itemId) { if (STINGS && window.stingPlayer) window.stingPlayer.stop(itemId); }   // itemId: only that item's

  // Link and stock stings are copied into this browser, so the show doesn't need the internet.
  // Their server has to allow it (CORS); if it doesn't, the sting plays from its link while online.
  const stingFetches = new Set();
  function keepStings() {
    if (!STINGS || !window.videoStore) return;
    for (const it of sheet.items) {
      const s = it.sting;
      if (!s || s.key || !s.url || stingFetches.has(s.url)) continue;
      const url = s.url;
      stingFetches.add(url);
      fetch(url, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); }).then(async blob => {
        const key = 'rssting:' + it.id + ':' + Date.now();
        await window.videoStore.put(key, blob);
        sheet = readJSON(SHEET_KEY, sheet);                // the editor may have saved meanwhile
        const now = sheet.items.find(x => x.id === it.id);
        if (!now || !now.sting || now.sting.url !== url || now.sting.key) { window.videoStore.remove(key).catch(() => {}); return; }
        now.sting.key = key;
        if (!now.sting.size) now.sting.size = blob.size;
        writeSheet();
        stingFetches.delete(url);                          // (kept: if a later save loses the key, it's fetched again)
        commit();
      }).catch(err => console.warn('Walk-up sting not kept in this browser (it plays from its link):', url, err));
    }
  }

  // Cue the next item's video, or drop a run sheet video that's cued but no longer next.
  // Never replaces a dropped (ad hoc) video that's waiting to play.
  let preloadFor = null;
  function preloadNext() {
    const nj = !isActive() || state.finished ? -1 : nextIndex(state.index);
    const nit = nj >= 0 ? norm.items[nj] : null;
    const sting = STINGS && nit && nit.sting && !nit.video ? nit.sting : null;
    if (sting && sting.media !== 'video' && window.stingPlayer) window.stingPlayer.preload(nit);
    const p = vp();
    if (!p || !p.isOpen() || !isActive() || pendingPlay) return;
    const it = nit;
    const st = p.state();
    if (st.cued && !st.cued.tag) return;                        // a dropped video is cued
    if (sting && sting.media === 'video') {                    // the next item's video sting, cued in the player
      if ((st.cued && st.cued.tag === 'sting:' + it.id) || preloadFor === it.id) return;
      preloadFor = it.id;
      window.stingPlayer.preload(it).finally(() => { preloadFor = null; });
      return;
    }
    if (!it || !it.video) {
      if (st.cued && st.cued.tag && st.cued.tag !== state.currentId) p.unloadCued();
      preloadFor = null;
      return;
    }
    if ((st.cued && st.cued.tag === it.id) || preloadFor === it.id) return;
    preloadFor = it.id;
    cueItemVideo(it).finally(() => { preloadFor = null; });
  }

  // Shown in the dashboard status when the next item is a video and the player isn't open
  function videoHint() {
    const p = vp();
    if (!p || !isActive() || state.finished) return '';
    const nj = nextIndex(state.index);
    const it = nj >= 0 ? norm.items[nj] : null;
    return it && it.video && !p.isOpen() ? 'next is a video: click "video" to open the player' : '';
  }

  // ─── Sheet changes from the editor ────────────────────────────────────────

  function onSheetChanged() {
    const hadItems = norm.items.length > 0;
    sheet = readJSON(SHEET_KEY, { title: '', perItem: 20, items: [] });
    norm = C.normalise(sheet);
    if (!hadItems && norm.items.length > 0) state.active = true;      // loading a sheet switches it on
    if (state.currentId) {
      const i = idxOf(state.currentId);
      if (i >= 0) state.index = i;                                    // follow the item if rows moved
      else {
        state.index = Math.min(state.index, norm.items.length - 1); // deleted: stay near it
        if (!state.finished) api({ cmd: 'itemmessage', text: '' });  // and its name goes from the screen
      }
    }
    // Standing by: the name shown is the first item's, so it follows a change of first item, and goes
    // (with standby) when there's none left
    if (state.standby && state.index < 0) {
      const first = isActive() ? nextIndex(-1) : -1;
      if (first < 0) nothingToRun(true); else api({ cmd: 'itemmessage', text: norm.items[first].name });
    }
    commit();
  }

  // What's playing, for the editor's ■ Fade out (and its Esc): a video in the player, a sting, the tone
  function playingNow() {
    const vs = vp() && vp().state(), ss = window.stingPlayer && window.stingPlayer.state();
    if (vs && vs.playing && !vs.playing.sting) return { kind: 'video', name: vs.playing.name };
    if (ss && ss.video) return { kind: 'sting', name: ss.video.name };
    if (ss && ss.audio) return { kind: ss.audio.id === 'tone' ? 'tone' : 'sting', name: ss.audio.name };
    return null;
  }

  function onCommand() {
    const raw = localStorage.getItem(CMD_KEY);
    if (!raw) return;
    localStorage.removeItem(CMD_KEY);
    let c; try { c = JSON.parse(raw); } catch (_) { return; }
    switch (c.cmd) {
      case 'next':   lastAction = 0; next(); break;
      case 'back':   lastAction = 0; back(); break;
      case 'goto':   goTo(c.id); break;
      case 'reset':  resetShow(); break;
      case 'active': setActive(c.on); break;
      case 'pause':  api({ cmd: 'pause' }); break;                           // toggles
      case 'restart': restartCountdown(); break;
      case 'curdur': curDuration(c.id, c.duration == null ? null : Number(c.duration)); break;
      case 'curend': curEnd(c.id, Number(c.endClock), c.nextId || null); break;
      case 'livename': liveName(c.id, c.name); break;
      case 'autostart': setAutostart(c.on); break;
      case 'dock': if (window.runsheetDock) window.runsheetDock.dock(); break;   // the editor window's ⇲ Dock
      case 'tone': api({ cmd: 'tone', on: typeof c.on === 'boolean' ? c.on : undefined }); break;      // the editor's line-up tone
      case 'fadeout': api({ cmd: 'fadeout', msecs: Number.isFinite(c.msecs) ? c.msecs : undefined }); break;   // the editor's playing bar (and Esc): whatever is playing
    }
  }

  window.addEventListener('storage', ev => {
    if (ev.key === SHEET_KEY) onSheetChanged();
    else if (ev.key === CMD_KEY && ev.newValue) onCommand();
  });

  // ─── Status: ahead / behind ───────────────────────────────────────────────

  // Seconds behind schedule (+) or ahead (−); null when there's nothing to compare yet.
  function lateness() {
    const t = now();
    if (state.finished) {
      const e = state.log[state.log.length - 1], pf = plannedFinishMs();
      return (e && pf != null) ? (e.actual - pf) / 1000 : null;
    }
    const cur = norm.items[state.index];
    if (state.index < 0 || !cur) {
      const first = nextIndex(-1);
      const p0 = norm.anchored && first >= 0 ? plannedStartMs(first) : null;
      return p0 != null && t > p0 ? (t - p0) / 1000 : null;        // late start
    }
    const ps = plannedStartMs(state.index);
    if (ps == null) return null;
    const plannedEnd = ps + cur.eff * 1000;
    const s = api({ cmd: 'snapshot' });
    let projectedEnd = t;
    if (s) {
      const timerEnd = s.seekEndsAt + (s.pausedAt != null ? t - s.pausedAt : 0);
      projectedEnd = Math.max(t, timerEnd);
    }
    return (projectedEnd - plannedEnd) / 1000;
  }

  // Once the show is under way, when everything still to come should start: each item follows
  // on from the one before, starting from when the item running now is due to end (its countdown,
  // pauses and changes included; now, if it's over time). An item with its own start time waits
  // for it if that's later. The editor works it out the same way (RunsheetCore.project).
  function projections() {
    if (!isActive() || state.finished || state.index < 0 || !norm.items[state.index]) return null;
    const s = api({ cmd: 'snapshot' }), e = state.log[state.log.length - 1];
    const end = s ? Math.max(now(), timerEndMs(s)) : (e ? e.actual + norm.items[state.index].eff * 1000 : now());
    return C.project(norm, state.index, end, plannedMs);
  }
  function pausedFor() {
    const s = api({ cmd: 'snapshot' });
    return s && s.pausedAt != null ? Math.max(0, (now() - s.pausedAt) / 1000) : null;
  }

  function statusInfo() {
    const late = lateness();
    const pf = plannedFinishMs();
    const proj = projections();
    const finishEta = proj ? proj.finish : (pf != null && late != null) ? pf + late * 1000 : pf;
    let text = '', short = '', kind = 'none';
    if (!isActive()) return { text, short, kind, late: null };

    const first = nextIndex(-1);
    if (state.index < 0 && !state.finished) {
      const p0 = norm.anchored && first >= 0 ? plannedStartMs(first) : null;
      if (p0 == null) {
        const pf0 = provisionalMs(norm.finishPlanned);
        text = 'Ready — press Next (Page Down) to start' + (pf0 != null ? ` · finish ≈ ${clockOf(pf0)} if started now` : '');
        short = 'Ready';
      }
      else if (now() < p0) { text = `Starts ${clockOf(p0)} (in ${C.formatSpan((p0 - now()) / 1000)})`; short = clockOf(p0); }
      else { text = `Late start: ${C.formatSpan(late)}`; short = '+' + C.formatSpan(late); kind = 'behind'; }
      return { text, short, kind, late };
    }
    if (late == null) { text = ''; }
    else if (Math.abs(late) < ON_TIME_SEC) { text = 'On time'; short = 'On time'; kind = 'ontime'; }
    else if (late > 0) { text = `Running ${C.formatSpan(late)} behind`; short = '+' + C.formatSpan(late); kind = 'behind'; }
    else { text = `${C.formatSpan(late)} ahead`; short = '−' + C.formatSpan(late); kind = 'ahead'; }
    if (state.finished) {
      const e = state.log[state.log.length - 1];
      text = `Finished ${clockOf(e.actual)}` + (text ? ' · ' + text.replace('Running ', '') : '');
    } else {
      if (finishEta != null) text += (text ? ' · ' : '') + `finish ≈ ${clockOf(finishEta)}`;
      const pf2 = pausedFor();                    // every later time moves while the timer is paused
      if (pf2 != null) text = `Paused ${C.formatSpan(pf2)} · ` + text.replace(/^Running /, '');
    }
    return { text, short, kind, late };
  }

  function clockOf(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  // ─── Dashboard ────────────────────────────────────────────────────────────

  const $ = id => document.getElementById(id);
  let flashText = '', flashTimer = null;
  function flash(text) {
    flashText = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashText = ''; render(); }, 2500);
    render();
  }

  function setRow(row, name, meta) {
    const el = $('rs_' + row);
    if (!el) return;
    el.querySelector('.rs-name').textContent = name || '';
    el.querySelector('.rs-meta').textContent = meta || '';
    el.classList.toggle('rs-empty', !name);
  }

  function variance(sec) {
    if (sec == null || Math.abs(sec) < ON_TIME_SEC) return '';
    return (sec > 0 ? '+' : '−') + C.formatSpan(sec);
  }

  function render() {
    if (isActive()) setHtmlClass('runsheet'); else clearHtmlClass('runsheet');
    const dash = $('runsheet_dash');
    const info = statusInfo();

    if (dash && isActive()) {
      const log = state.log;
      // Previous: the item that ran before the current one, in the order they actually ran.
      // The last log entry is the current item (or the finish), so it's the one before that.
      const prev = log[log.length - 2];
      if (prev && prev.id !== 'end') {
        const following = log[log.length - 1];
        const ran = following ? (following.actual - prev.actual) / 1000 : null;
        setRow('prev', prev.name, `${clockOf(prev.actual)}` + (ran != null ? ` · ran ${C.formatSpan(ran)}` : '') +
               (ran != null ? ' ' + variance(ran - prev.plannedDur) : ''));
      } else setRow('prev', '', '');

      const cur = norm.items[state.index];
      const curLog = log[log.length - 1];
      if (state.finished) {
        setRow('cur', 'Show finished', curLog ? clockOf(curLog.actual) : '');
      } else if (state.index < 0 || !cur) {
        setRow('cur', 'Not started', 'Page Down / Next to begin');
      } else {
        const started = curLog && curLog.id === cur.id ? curLog : null;
        setRow('cur', cur.name, C.formatDuration(cur.eff) +
               (started ? ` · started ${clockOf(started.actual)}` + (started.planned != null ? ' ' + variance((started.actual - started.planned) / 1000) : '') : ''));
      }

      const nj = state.finished ? -1 : nextIndex(state.index);
      if (nj >= 0) {
        const it = norm.items[nj], p = plannedStartMs(nj), proj = projections(), x = proj && proj.get(nj);
        setRow('next', it.name, (it.auto && !it.startDerived && norm.anchored && p != null ? `starts by itself at ${clockOf(p)} · ` : '') + C.formatDuration(it.eff) + (x != null ? ` · ≈ ${clockOf(x)}` + (p != null && clockOf(p) !== clockOf(x) ? ` (planned ${clockOf(p)})` : '')
                                                                       : p != null ? ` · planned ${clockOf(p)}` : ''));
      } else if (!state.finished && norm.items.length) {
        const pf = plannedFinishMs(), proj = projections(), x = proj && proj.finish;
        setRow('next', norm.endIdx >= 0 ? norm.items[norm.endIdx].name : 'End of show',
               x != null ? `≈ ${clockOf(x)}` + (pf != null && clockOf(pf) !== clockOf(x) ? ` (planned ${clockOf(pf)})` : '') : pf != null ? `planned ${clockOf(pf)}` : '');
      } else setRow('next', '', '');

      // Standing by: the notice here on the operator's screen (the big one is for the presenter's)
      const sb = $('rs_standby');
      if (sb) {
        const t = state.standby && state.index < 0 ? (api({ cmd: 'snapshot' }) || {}).standbyText : '';
        sb.hidden = !t;
        sb.querySelector('.rs-name').textContent = t || '';
      }
      // "Auto start at 22:40": only before the show, and only with a start time typed for the first item
      const auto = $('rs_auto'), offer = autostartOffer();
      if (auto) {
        auto.hidden = offer == null;
        if (offer != null) { auto.querySelector('span').textContent = 'Auto start at ' + clockOf(offer); auto.querySelector('input').checked = firstAuto(); }
      }
      const pos = state.index >= 0 ? `${Math.min(state.index + 1, norm.timedCount)}/${norm.timedCount}` : `0/${norm.timedCount}`;
      const status = $('rs_status');
      if (status) {
        // A hard start whose time came while items before it hadn't run (hardStartTick): said until it starts
        const missed = [...hardMiss].map(id => norm.items[idxOf(id)]).filter(Boolean).map(it => `⚠ ${it.name} was due at ${clockOf(plannedStartMs(idxOf(it.id)))}`).join(' · ');
        status.textContent = flashText || [missed, sheet.title, pos, info.text, videoHint()].filter(Boolean).join(' · ');
        dash.classList.remove('rs-behind', 'rs-ahead', 'rs-ontime', 'rs-flash');
        dash.classList.add(flashText ? 'rs-flash' : missed ? 'rs-behind' : 'rs-' + (info.kind === 'none' ? 'ontime' : info.kind));
      }
    }
    announce(false, info);
  }

  // ─── Broadcast (Stream Deck, editor window) ───────────────────────────────

  let lastVars = '', lastLive = '';

  // The schedule as compact JSON, for display-only phones (e.g. a green room screen):
  // rows {n: name, p: planned clock, d: duration, s: 'done'|'now'|'next', a: actual start, e: 1 = finish row,
  // x: estimated clock for rows still to come, when it isn't the planned one, c: 1 = cancelled (its own length)}.
  // A few rows before the current one and up to 40 after, so a message stays small.
  function scheduleList() {
    if (!isActive()) return '';
    const proj = projections();
    const startedAt = new Map();
    state.log.forEach(e => { if (e.id !== 'end') startedAt.set(e.id, e.actual); });
    const endLog = state.finished ? state.log[state.log.length - 1] : null;
    let cur = state.finished ? -1 : state.index, nj = state.finished ? -1 : nextIndex(state.index);
    const rows = norm.items.map((it, i) => {
      if (it.hidden) return null;                 // deleted after it ran
      const isEnd = i === norm.endIdx;
      const p = isEnd ? plannedFinishMs() : plannedStartMs(i) ?? provisionalMs(it.planned);   // (provisional: before a sheet without times starts)
      const r = { n: String(it.name || '').slice(0, 80), p: p != null ? clockOf(p) : '' };
      if (isEnd) r.e = 1; else r.d = C.formatDuration(it.len);
      if (it.cancelled) r.c = 1;
      if (i === cur) r.s = 'now';
      else if (i === nj) r.s = 'next';
      else if (startedAt.has(it.id) || (isEnd && endLog)) r.s = 'done';
      const a = isEnd ? (endLog && endLog.actual) : startedAt.get(it.id);
      if (a) r.a = clockOf(a);
      const x = proj && (isEnd ? proj.finish : proj.get(i));
      if (x != null && i > cur && r.s !== 'done' && clockOf(x) !== r.p) { r.x = clockOf(x); if (p != null && x < p) r.xe = 1; }   // xe: earlier than planned
      return r;
    });
    if (!state.finished && nj < 0 && norm.endIdx >= 0 && rows[norm.endIdx]) rows[norm.endIdx].s = 'next';
    const shown = rows.filter(Boolean), curRow = rows[cur] ? shown.indexOf(rows[cur]) : -1;
    rows.length = 0; rows.push(...shown);
    cur = curRow;
    const from = Math.max(0, (cur >= 0 ? cur : 0) - 3), to = Math.min(rows.length, from + 44);
    return JSON.stringify({ rows: rows.slice(from, to), before: from, after: rows.length - to });
  }
  function announce(force, info) {
    info = info || statusInfo();
    // curEnd (below): when the item running now is due to end (the timer's end, pauses included), for the editor's checks
    const ts = isActive() && !state.finished && state.index >= 0 ? api({ cmd: 'snapshot' }) : null;
    const nj = state.finished ? -1 : nextIndex(state.index);
    const cur = norm.items[state.index];
    const vars = {
      rs_active: isActive() ? '1' : '0',
      rs_current: !state.finished && cur ? cur.name : '',
      // its time, as the dashboard's NOW row: "10 min · 21:11" (its duration · when it actually started), for the deck's Now key
      rs_current_time: !state.finished && cur ? (lg => C.formatDuration(cur.eff) + (lg && lg.id === cur.id ? ' · ' + clockOf(lg.actual) : ''))(state.log[state.log.length - 1]) : '',
      rs_next: !isActive() || state.finished ? '' : nj >= 0 ? norm.items[nj].name
             : (norm.endIdx >= 0 ? norm.items[norm.endIdx].name + ' (end)' : 'End of show'),
      rs_can_back: state.history.length > 0 ? '1' : '0',
      // where Back goes (the last history entry): an item's name, or before the show; for the deck's Back key
      rs_back: (h => !h || !isActive() ? '' : h.finished ? 'Show finished' : h.index < 0 ? 'Before the show'
               : ((sheet.items.find(x => x.id === h.currentId) || state.log.find(e => e.id === h.currentId) || {}).name || '—'))(state.history[state.history.length - 1]),
      rs_status: info.short,
      rs_late: info.late == null ? '' : String(Math.round(info.late)),
      rs_title: isActive() ? (sheet.title || '') : '',
      rs_text: info.text,
      rs_list: scheduleList(),
      // Auto start, while it can be offered (before the show, the first start still ahead): "on 09:00" / "off 09:00"
      rs_auto: (o => (o == null ? '' : (firstAuto() ? 'on ' : 'off ') + clockOf(o)))(autostartOffer()),
      // For the assist station: how a moved start moves the timer now (shiftPolicy; '' = its own choice),
      // and the show so far: [{n: name, p: planned start ms, a: actual start ms, e: 1 = the finish}], last 30
      rs_shift: (pol => (pol ? JSON.stringify({ w: pol.whole ? 1 : 0, why: pol.why }) : ''))(ts && shiftPolicy(ts.startedAt)),
      rs_log: isActive() ? JSON.stringify(state.log.slice(-30).map(e => (e.id === 'end'
        ? { n: String(e.name || 'Finish').slice(0, 80), p: e.planned, a: e.actual, e: 1 }
        : { n: String(e.name || '').slice(0, 80), p: e.planned != null ? e.planned : null, a: e.actual })))
        : '',
    };
    const v = JSON.stringify(vars);
    if ((force || v !== lastVars) && window.timerAPI) {
      lastVars = v;
      window.timerAPI.send({ setVariableValues: vars });
    }
    const autoP0 = autostartOffer();
    const live = JSON.stringify({ text: info.text, kind: info.kind, late: info.late == null ? null : Math.round(info.late),
      auto: firstAuto(), autoAt: autoP0, standby: !!state.standby, hardMiss: [...hardMiss],
      curId: ts ? state.currentId : null, curEnd: ts ? Math.round(timerEndMs(ts) / 1000) * 1000 : null, playing: playingNow() });
    if (live !== lastLive) { lastLive = live; localStorage.setItem(LIVE_KEY, live); }
  }

  // ─── Keys ─────────────────────────────────────────────────────────────────

  const isTyping = t => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

  // Capture phase, so Page Up/Down are handled here before timer.js sees them
  // (outside run sheet mode they fall through to the old PowerPoint mode).
  document.addEventListener('keydown', e => {
    if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
    if (!isActive() || isTyping(e.target) || document.documentElement.classList.contains('edit_custom_message')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.key === 'PageDown') next(); else back();
  }, true);

  // The editor: docked along the bottom of this screen (runsheet-dock.js; the default), or in its
  // own window if that's what the operator chose last (the dock's ⧉; the window's ⇲ Dock comes back)
  function openWindow() {
    const w = window.open('runsheet.html', 'runsheet_editor_window', 'width=1100,height=780');
    if (w) w.focus();
    return w;
  }
  function openEditor() {
    if (!(window.runsheetDock && window.runsheetDock.toggle())) openWindow();
    return false;
  }

  document.addEventListener('keydown', e => {
    if ((e.key === 'e' || e.key === 'E') && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)
        && !document.documentElement.classList.contains('edit_custom_message')) {
      openEditor();
    }
  });

  // ─── Boot ─────────────────────────────────────────────────────────────────

  // sheetChanged(): the sheet in localStorage was rewritten by this window (the remote editor,
  // remote-control.js); the storage event that the editor window's writes give doesn't fire then.
  // Each item's start, for the playout computers' feed (remote-control.js playoutData; the owner, 13 Nov 2026:
  // the start on their keys): planned (s; none for a sheet without times before its first Next), expected
  // (x: from the item running now, projections(); to the minute, and only when it isn't the planned one) and
  // actual (a: the log), as times on the timer's clock (ms). Steady: a list only changes with the show.
  function times() {
    const out = {}, proj = projections(), started = new Map();
    state.log.forEach(e => { if (e.id !== 'end') started.set(e.id, e.actual); });
    norm.items.forEach((it, i) => {
      if (it.hidden || i === norm.endIdx) return;
      const r = {}, s = plannedStartMs(i), x = proj && i > state.index ? proj.get(i) : null;
      if (s != null) r.s = s;
      if (x != null && (s == null || Math.abs(x - s) >= 60000)) r.x = Math.round(x / 60000) * 60000;
      if (started.has(it.id)) r.a = started.get(it.id);
      if (r.s != null || r.x != null || r.a != null) out[it.id] = r;
    });
    return out;
  }
  window.runsheet = { next, back, goTo, reset: resetShow, setActive, announce: f => announce(f), open: openEditor, openWindow, isActive, sheetChanged: onSheetChanged, flash, restart: restartCountdown,
    curDuration, curEnd, liveName, standbyStart, setAutostart, startShifted, shiftPolicy, times };
  // The dashboard's "Auto start at …" box; blurred after a click so Space goes back to the timer
  if ($('rs_auto')) $('rs_auto').addEventListener('change', e => { setAutostart(e.target.checked); e.target.blur(); });

  // The dashboard sits just below the button bar, whose height depends on zoom and
  // window width (buttons wrap). Publish its bottom edge for the CSS.
  function trackButtonBar() {
    const bar = document.querySelector('div.buttons');
    if (!bar || !window.ResizeObserver) return;
    const update = () => {
      const bottom = bar.offsetParent ? Math.ceil(bar.getBoundingClientRect().bottom) : 0;
      document.documentElement.style.setProperty('--buttons-bottom', bottom + 'px');
    };
    new ResizeObserver(update).observe(bar);
    update();
  }

  function init() {
    trackButtonBar();
    // The run sheet button opens (or closes) the editor; Shift+click turns run sheet mode on or off instead
    // (timer.css lights the button while it's on: html.runsheet)
    document.getElementById('btnrunsheet')?.addEventListener('click', ev => { if (ev.shiftKey) { if (!state.active && !norm.items.length) flash("The run sheet is empty: open it (click, or E) to add items"); else setActive(!state.active); } else openEditor(); });
    // When the player window opens (or anything about it changes), cue the next video if needed
    if (vp()) vp().onChange(() => preloadNext());
    // The auto start used to be its own setting; it's now the first item's hard start
    if (state.autostart) { const f = nextIndex(-1); if (f >= 0) { sheet.items[f].auto = true; writeSheet(); } delete state.autostart; }
    commit();
    // Heartbeat for the editor window, so it knows Next/Back will be handled. Written by
    // every timer window running this code, whether in controller or presenter (P) mode.
    const heartbeat = () => localStorage.setItem('runsheet_alive', String(Date.now()));
    heartbeat();
    setInterval(() => { heartbeat(); syncFromTimer(); render(); }, 1000);
    window.addEventListener('pagehide', () => localStorage.removeItem('runsheet_alive'));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
