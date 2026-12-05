/*!
 * streamdeck.js
 * Stream Deck WebHID integration for Presentation Timer
 * Supports: Mini (6), MK.II (15), XL (32)
 * The hardware itself (opening a deck, its keys, images, backlight; which page a deck belongs to on this
 * computer) is deck-hid.js (DeckHID), shared with the playout computer's soundboard; this is what the
 * timer's keys do and look like.
 * MIT Licensed
 */

/* global timerAPI, processTimerApiMessage, html, DeckHID */

(function () {
  'use strict';

  // ─── Device profiles (deck-hid.js) ──────────────────────────────────────

  const MODELS = DeckHID.MODELS;

  // ─── Action definitions ───────────────────────────────────────────────────

  // Preset keys: a duration each (presetMs), which a key may change in the editor (keyOverrides[...]
  // .msecs, labelled by itself unless given a label); dropping a preset from the palette on it puts the
  // palette's back. The phone's virtual XL presses them the same way.
  const MAX_PRESET_MS = 24 * 3600 * 1000;
  const presetMsFor = (i, m, ms) => { const v = (keyOverrides[m + ':' + i] || {}).msecs; return Number.isFinite(v) && v >= 1000 && v <= MAX_PRESET_MS ? v : ms; };
  const preset = (label, ms) => ({ label, group: 'Presets', presetMs: ms, cmd: (i, m) => _sendCmd({ cmd: 'preset', msecs: presetMsFor(i, m, ms) }) });
  // A key's label for a duration: "25 min", "1 hour", "1 h 15"; with seconds "4:30" or "1:05:30"
  function durationLabel(ms) {
    const s = Math.round(ms / 1000), h = Math.floor(s / 3600), mi = Math.floor(s / 60) % 60, sec = s % 60;
    if (h && !sec) return mi ? h + ' h ' + String(mi).padStart(2, '0') : h + (h === 1 ? ' hour' : ' hours');
    if (h) return h + ':' + String(mi).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
    return sec ? mi + ':' + String(sec).padStart(2, '0') : mi + ' min';
  }
  // What's typed in the editor's Duration box: minutes ("25", "7.5"), h:mm ("1:15", as typed into the
  // timer) or h:mm:ss; null when it isn't one (or isn't 1 s to 24 h)
  function parseDuration(text) {
    const t = String(text || '').trim();
    let ms = null;
    if (/^\d+(\.\d+)?$/.test(t)) ms = Number(t) * 60000;
    else if (/^\d+:\d{1,2}$/.test(t)) { const [h, m] = t.split(':').map(Number); ms = m < 60 ? (h * 60 + m) * 60000 : null; }
    else if (/^\d+:\d{1,2}:\d{1,2}$/.test(t)) { const [h, m, s] = t.split(':').map(Number); ms = m < 60 && s < 60 ? ((h * 60 + m) * 60 + s) * 1000 : null; }
    return ms != null && ms >= 1000 && ms <= MAX_PRESET_MS ? Math.round(ms) : null;
  }
  const typedDuration = ms => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
    return sec ? h + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0') : h ? h + ':' + String(m).padStart(2, '0') : String(m); };

  // The keypad: the Keypad key turns the deck into a number pad until Start, Set default or Cancel (or a
  // minute untouched). Its keys type into the timer as the keyboard does (the keys command): digits, ':'
  // (h:mm), '.' (decimals, '..' for seconds), Backspace, Enter = set default, Space = start. The typed
  // time comes back on the bus (entry, entry_typed): on the XL's preview keys, and on Start and Set default.
  // Not on the Mini (no room). Every page's deck and the phone's virtual XL show it while it's on.
  const KEYPAD = {
    mk2: ['kp_1', 'kp_2', 'kp_3', 'kp_colon', 'kp_cancelback',
          'kp_4', 'kp_5', 'kp_6', 'kp_0', 'kp_default',
          'kp_7', 'kp_8', 'kp_9', 'kp_dot', 'kp_start'],
    xl:  ['kp_1', 'kp_2', 'kp_3', 'kp_colon', 'empty', 'empty', 'empty', 'kp_cancel',
          'kp_4', 'kp_5', 'kp_6', 'kp_dot', 'kp_pv_h', 'kp_pv_m', 'kp_pv_s', 'kp_save',
          'kp_7', 'kp_8', 'kp_9', 'kp_back', 'empty', 'kp_pv_typed', 'empty', 'kp_default',
          'empty', 'kp_0', 'empty', 'empty', 'empty', 'empty', 'empty', 'kp_start'],
  };
  const KEYPAD_IDLE_MS = 60000;
  // The XL's Update preset (kp_save): the deck shows its own layout with only the preset keys, in blue;
  // pressing one saves the typed time to it (pickPress) and ends the keypad, any other key goes back to
  // the keypad (like clicking outside a dialog). While picking, every key read goes through pickPress.
  let keypad = false, keypadIdle = 0, picking = false;
  let entry = '', entryTyped = '';                 // the time being typed on the timer (bus entry, entry_typed)
  // Whether the deck typed it (its last change came while a keypad key was being sent: announceEntry runs in
  // the same call). The keypad left idle drops a time the deck typed and left, as Cancel would, so it can't
  // linger unseen on the timer (under the docked run sheet, say) and turn the next Space or Start into it;
  // one typed on the keyboard is someone else's and stays. Any change to it restarts the idle time.
  let entryByDeck = false, kpSending = false;
  let defaultMs = null, pauseTotalMs = 0;          // the default duration and every pause so far (bus default_ms, pause_total_ms)
  const kpDigit = d => ({ label: d, kp: 'digit', group: 'Keypad', cmd: () => kpKeys(d) });
  function kpKeys(k) { kpSending = true; try { _sendCmd({ cmd: 'keys', keys: [k] }); } finally { kpSending = false; } bumpKeypad(); }
  const idleMs = () => window.__keypadIdleMs || KEYPAD_IDLE_MS;   // (tests shorten it)
  function bumpKeypad() { clearTimeout(keypadIdle); if (keypad) keypadIdle = setTimeout(keypadIdleOut, idleMs()); }
  function keypadIdleOut() {
    if (entry && entryByDeck) _sendCmd({ cmd: 'keys', keys: ['Escape'] });
    setKeypad(false);
  }
  function setKeypad(on, m = modelKey) {
    if (on && !KEYPAD[m] && !KEYPAD[modelKey]) return;   // (a Mini: no room)
    if (keypad === !!on && !picking) { bumpKeypad(); return; }
    keypad = !!on;
    picking = false;
    bumpKeypad();
    countdownCache.clear();
    if (device) scheduleRedrawAll();
    notifyChange();
  }
  function redrawKeypad() { countdownCache.clear(); if (device) scheduleRedrawAll(); notifyChange(); }
  // The typed time (bus entry: "25:00", "1:25:00") in ms
  const entryMs = () => { const p = entry.split(':').map(Number); if (!entry || p.some(n => !Number.isFinite(n))) return null; return p.reduce((a, n) => a * 60 + n, 0) * 1000; };
  function startPick() {
    if (!entry) { bumpKeypad(); return; }            // nothing typed: nothing to save
    picking = true;
    bumpKeypad();
    redrawKeypad();
  }
  function pickPress(i, m) {
    const a = (layouts[m] || [])[i], act = ACTIONS[a] || {};
    picking = false;
    if (!act.presetMs) { bumpKeypad(); redrawKeypad(); return; }   // not a preset: back to the keypad
    const ms = entryMs();
    if (ms && ms >= 1000 && ms <= MAX_PRESET_MS) {
      const key = m + ':' + i, ov = Object.assign({}, keyOverrides[key]);
      if (ms === act.presetMs) delete ov.msecs; else ov.msecs = ms;
      delete ov.label;                               // it labels itself from its new time
      if (Object.values(ov).some(v => v !== undefined)) keyOverrides[key] = ov; else delete keyOverrides[key];
      saveLayouts();
    }
    if (entry) kpKeys('Escape');                     // the typed time is used up (Esc while typing only drops it)
    setKeypad(false);
  }
  // The layout a deck shows now: the keypad while it's on (its own while picking a preset), else its own
  const activeLayout = m => (keypad && KEYPAD[m] && !picking ? KEYPAD[m] : layouts[m]);

  const ACTIONS = {
    preset_10:       preset('10 min', 600000),
    preset_20:       preset('20 min', 1200000),
    preset_30:       preset('30 min', 1800000),
    preset_45:       preset('45 min', 2700000),
    preset_60:       preset('1 hour', 3600000),
    preset_90:       preset('90 min', 5400000),
    preset_120:      preset('2 hours', 7200000),
    preset_180:      preset('3 hours', 10800000),
    keypad:           { label: '🔢 Keypad', icon: '🔢', group: 'Presets', cmd: (i, m) => setKeypad(true, m) },   // the deck becomes a number pad (KEYPAD), for typing a duration
    kp_1: kpDigit('1'), kp_2: kpDigit('2'), kp_3: kpDigit('3'), kp_4: kpDigit('4'), kp_5: kpDigit('5'),
    kp_6: kpDigit('6'), kp_7: kpDigit('7'), kp_8: kpDigit('8'), kp_9: kpDigit('9'), kp_0: kpDigit('0'),
    kp_colon:  { label: ':', kp: 'big', group: 'Keypad', cmd: () => kpKeys(':') },
    kp_dot:    { label: '.', kp: 'big', group: 'Keypad', cmd: () => kpKeys('.') },
    kp_back:   { label: '⌫', kp: 'big', group: 'Keypad', cmd: () => kpKeys('Backspace') },
    // Cancel / Set default with nothing typed just leave (Esc would fade out what's playing; Enter with nothing typed does nothing useful)
    kp_cancel: { label: 'Cancel', kp: 'cancel', group: 'Keypad', cmd: () => { if (entry) kpKeys('Escape'); setKeypad(false); } },
    // The MK.2's top right (no room for both): Cancel until something is typed, then ⌫, back to Cancel once
    // the last character is gone, as on the keyboard (entry_typed decides)
    kp_cancelback: { label: 'Cancel', kp: 'cancelback', group: 'Keypad', cmd: () => { if (entryTyped) { kpKeys('Backspace'); return; } if (entry) kpKeys('Escape'); setKeypad(false); } },
    // Start and Set default act only on a typed time: with nothing typed they do nothing (drawn dim; Cancel
    // leaves). A typed time can vanish under the deck's operator (someone's Next starts the next item, which
    // clears it), and Start then restarted the current countdown instead of the time they'd typed.
    kp_default:{ label: 'Set\ndefault', kp: 'default', group: 'Keypad', cmd: () => { if (!entry) return bumpKeypad(); kpKeys('Enter'); setKeypad(false); } },
    kp_start:  { label: 'Start', kp: 'start', group: 'Keypad', cmd: () => { if (!entry) return bumpKeypad(); kpKeys(' '); setKeypad(false); } },   // the typed time (a Space, so never Next)
    kp_pv_h:   { label: '', kp: 'pv', pv: 'h', group: 'Keypad', cmd: null },     // the XL's preview of the typed time
    kp_pv_m:   { label: '', kp: 'pv', pv: 'm', group: 'Keypad', cmd: null },
    kp_pv_s:   { label: '', kp: 'pv', pv: 's', group: 'Keypad', cmd: null },
    kp_pv_typed: { label: '', kp: 'pv', pv: 'typed', group: 'Keypad', cmd: null },
    kp_save:   { label: 'Update\npreset', kp: 'save', group: 'Keypad', cmd: () => startPick() },   // the XL: save the typed time to a preset key
    toggle_preset_arm: { label: 'Arm\npresets', group: 'Presets', toggleState: 'preset_arm', cmd: () => _sendCmd({ cmd: 'presetarm' }) },   // lit while presets only arm the timer
    start_restart:    { label: 'Start',     group: 'Controls',  cmd: () => _sendCmd({ cmd: 'keys', keys: [' '] }) },
    // Start and Pause with the times on the key (the owner's design, for the Mini; any deck): Start over the
    // default duration ("1h 30m", the typed time while one is typed); the countdown over Pause / Resume over
    // the pauses ("(1:23)" counting while paused, "(+1:34)" dimmed after). See liveRows().
    start_info:       { label: 'Start\n+ time', group: 'Controls', live: true, cmd: () => _sendCmd({ cmd: 'keys', keys: [' '] }) },
    pause_info:       { label: 'Pause\n+ time', group: 'Controls', live: true, toggleState: 'pausing', cmd: () => _sendCmd({ cmd: 'pause' }) },
    pause_resume: {
      label: 'Pause', altLabel: 'Resume',
      group: 'Controls',
      toggleState: 'pausing',
      // 'pause' toggles: pressed while paused it resumes (the paused time counts as a pause).
      // Never 'undopause' here: that's Clear Pause, which throws the paused time away.
      cmd: () => _sendCmd({ cmd: 'pause' })
    },
    add_1min:         { label: '+1 min',    group: 'Controls',  cmd: () => _sendCmd({ cmd: 'adjust', addtime: true,  msecs: 60000 }) },
    sub_1min:         { label: '-1 min',    group: 'Controls',  cmd: () => _sendCmd({ cmd: 'adjust', addtime: false, msecs: 60000 }) },
    add_15sec:        { label: '+15 sec',   group: 'Controls',  cmd: () => _sendCmd({ cmd: 'nudge',  addtime: true,  msecs: 15000 }) },
    sub_15sec:        { label: '-15 sec',   group: 'Controls',  cmd: () => _sendCmd({ cmd: 'nudge',  addtime: false, msecs: 15000 }) },
    undo_pause:       { label: 'Clear\nPause', group: 'Controls', cmd: () => _sendCmd({ cmd: 'undopause' }) },
    // Lit only while the timer is easing to an adjusted end time (adjusting_up / adjusting_down)
    catch_up:         { label: 'Catch\nup',  group: 'Controls',  cmd: () => _sendCmd({ cmd: 'catchup' }) },
    toggle_bar:       { label: 'Bar',       group: 'Display',   toggleState: 'showbar',      cmd: () => _sendCmd({ cmd: 'bar' }) },
    toggle_time:      { label: 'Clock',     group: 'Display',   toggleState: 'showtimenow',  cmd: () => _sendCmd({ cmd: 'time' }) },
    toggle_messages:  { label: 'Messages',  group: 'Display',   toggleState: 'showmessages', cmd: () => _sendCmd({ cmd: 'messages' }) },
    toggle_presenter: { label: 'Remote',    group: 'Display',   cmd: () => _sendCmd({ cmd: 'presenter' }) },
    // Quiet mode: only the countdown on the presenter screens (lit while on; the next run sheet item ends it)
    toggle_quiet:     { label: 'Quiet',     group: 'Display',   toggleState: 'quiet',        cmd: () => _sendCmd({ cmd: 'quiet' }) },
    brightness_cycle: { label: 'Backlight', group: 'Display',   cmd: () => cycleBrightness() },
    // Display-only keys showing the remaining time (see countdownText). Pressing them does nothing.
    countdown:        { label: 'Timer',     group: 'Countdown', display: 'full',  cmd: null },
    countdown_major:  { label: 'Min / Hr',  group: 'Countdown', display: 'major', cmd: null },
    countdown_minor:  { label: 'Sec / Min', group: 'Countdown', display: 'minor', cmd: null },
    // Preset message: text is stored per key (keyOverrides[...].message). Press shows it on the
    // presenter screen; press again (while it's showing) clears it. These and Clear message work the
    // operator's message only: clearing it brings back the run sheet item's name.
    message:          { label: 'Message',   group: 'Messages',  isMessage: true, cmd: (i, m) => toggleMessage(i, m) },
    message_clear:    { label: 'Clear\nmessage', group: 'Messages', cmd: () => _sendCmd({ cmd: 'custommessage', text: '' }) },
    // Run sheet (see runsheet.js). Next shows the upcoming item's name; Schedule shows ahead/behind.
    rs_prev:          { label: '◀ Back',    group: 'Run sheet', rsKey: 'prev',   cmd: () => _sendCmd({ cmd: 'runsheetprev' }) },
    // Now: the item running now and its time (rs_current, rs_current_time); pressed, it pauses or resumes,
    // so Back · Now · Next work the show (the owner's design, Dec 2026). Dark, it does nothing.
    rs_now:           { label: 'Now ⏸',     group: 'Run sheet', rsKey: 'now',    cmd: () => { if (rs.active && rs.now) _sendCmd({ cmd: 'pause' }); } },
    rs_next:          { label: 'Next ▶',    group: 'Run sheet', rsKey: 'next',   cmd: () => _sendCmd({ cmd: 'runsheetnext' }) },
    rs_status:        { label: 'Schedule',  group: 'Run sheet', rsKey: 'status', cmd: null },
    custom_msg:       { label: 'Type\nmessage', group: 'Messages', cmd: () => _sendCmd({ cmd: 'keys', keys: ['c'] }) },
    // Video player (dropPlayer.js; dropped videos and run sheet videos). Lit by the player's state.
    video_play:       { label: '▶ Play\nvideo',   group: 'Video', cmd: () => _sendCmd({ cmd: 'videoplay' }) },
    video_stop:       { label: '■ Stop\nvideo',   group: 'Video', cmd: () => _sendCmd({ cmd: 'videostop' }) },
    video_rewind:     { label: '⟲ Rewind\nvideo', group: 'Video', cmd: () => _sendCmd({ cmd: 'videorewind' }) },
    sting_fade:       { label: 'Fade\nsting',   group: 'Video', toggleState: 'sting_playing', cmd: () => _sendCmd({ cmd: 'stingfade' }) },   // lit while a walk-up sting plays
    // This deck to the playout page on this computer (its soundboard; deck-hid.js claims). Dim and inert
    // while no playout page is open here; the playout's deck has Give to the timer on the same key.
    deck_to_playout:  { label: 'Deck →\nplayout', group: 'Other', cmd: () => giveToPlayout() },   // (on the deck: deck / → soundboard or → playout, the page that's open: faceFor)
    empty:            { label: '',          group: 'Other',     cmd: null },
  };

  // ─── Default layouts per model ────────────────────────────────────────────

  const DEFAULT_LAYOUTS = {   // the owner's layouts (Nov 2026: Keypad on the MK.2 and XL; Dec 2026: Back · Now · Next on the XL)
    mini: ['preset_30','undo_pause','pause_info','sub_1min','add_1min','start_info'],
    mk2: [
      'preset_10','preset_20','preset_30','preset_45','keypad',
      'add_1min','sub_1min','undo_pause','pause_resume','countdown',
      'toggle_bar','toggle_time','toggle_messages','toggle_preset_arm','start_restart',
    ],
    xl: [
      'preset_10','preset_20','preset_30','preset_45','preset_60','preset_90','rs_status','keypad',
      'message','message','message_clear','rs_prev','rs_now','rs_next','countdown_major','countdown_minor',
      'sub_1min','add_1min','sub_15sec','add_15sec','catch_up','undo_pause','pause_resume','brightness_cycle',
      'toggle_bar','toggle_time','toggle_messages','toggle_presenter','toggle_quiet','sting_fade','toggle_preset_arm','start_restart',
    ],
  };

  // Earlier defaults: a saved layout still exactly one of these was never customised (saveLayouts used
  // to store every model's layout on any save), so it follows the current default instead
  const PAST_DEFAULTS = {
    mini: [
      'start_restart,pause_resume,undo_pause,add_1min,sub_1min,preset_30',
      'preset_30,undo_pause,pause_resume,sub_1min,add_1min,start_restart',
    ],
    mk2: [
      'preset_10,preset_20,preset_30,preset_45,preset_60,start_restart,pause_resume,add_1min,sub_1min,undo_pause,toggle_bar,toggle_time,toggle_messages,toggle_presenter,toggle_preset_arm',
      'preset_10,preset_20,preset_30,preset_45,preset_60,start_restart,pause_resume,add_1min,sub_1min,undo_pause,toggle_bar,toggle_time,toggle_messages,toggle_presenter,custom_msg',
    ],
    xl: [
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,keypad,message,message,message_clear,rs_prev,rs_next,rs_status,countdown_major,countdown_minor,sub_1min,add_1min,sub_15sec,add_15sec,catch_up,undo_pause,pause_resume,brightness_cycle,toggle_bar,toggle_time,toggle_messages,toggle_presenter,toggle_quiet,sting_fade,toggle_preset_arm,start_restart',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,message,message,message_clear,rs_prev,rs_next,rs_status,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,toggle_preset_arm,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,video_stop,video_rewind',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,message,message,message_clear,rs_prev,rs_next,rs_status,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,video_stop,video_rewind',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,message,message,message_clear,rs_prev,rs_next,rs_status,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,empty,empty',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,message,message,message_clear,empty,empty,empty,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,empty,empty',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,message,message,message,message_clear,empty,empty,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,empty,empty',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,empty,empty,empty,empty,empty,empty,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,catch_up,brightness_cycle,empty,empty',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,empty,empty,empty,empty,empty,empty,countdown_major,countdown_minor,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,empty,empty,empty,empty',
      'preset_10,preset_20,preset_30,preset_45,preset_60,preset_90,preset_120,preset_180,empty,empty,empty,empty,empty,empty,empty,empty,start_restart,pause_resume,add_1min,sub_1min,add_15sec,sub_15sec,undo_pause,custom_msg,toggle_bar,toggle_time,toggle_messages,toggle_presenter,empty,empty,empty,empty',
    ],
  };

  // Default per-key settings (used when nothing is saved, and by Reset defaults)
  const DEFAULT_OVERRIDES = {
    'xl:8':  { message: 'Please wrap up' },
    'xl:9':  { message: 'Time for questions' },
  };

  // ─── Runtime state ────────────────────────────────────────────────────────

  // Boolean flags that change how keys are drawn. `remain` is deliberately NOT here:
  // it changes every tick and isn't drawn on keys, so tracking it would repaint the
  // whole deck ~10x a second.
  let deckState = {
    expired: false, impending: false, adjusting_up: false, adjusting_down: false,
    pausing: false, showbar: false, showtimenow: false, showmessages: false, quiet: false, preset_arm: false,
    video_cued: false, video_playing: false,    // from the bus's video_status
    sting_playing: false,                       // a walk-up sting is playing (sting-player.js)
  };

  // Remaining time, from the timer's `remain` text ("M:SS" or "H:MM:SS"; counts up overtime
  // once `expired`). Kept out of deckState: only countdown keys repaint when it changes.
  let currentMessage = '';   // the operator's message ('' = none), from `operator_msg` (older timers: `custommsg`)
  // Run sheet state pushed by runsheet.js (rs_* variables). Kept out of deckState so a
  // change repaints only the run sheet keys.
  let rs = { active: false, next: '', canBack: false, status: '', late: null };
  let remainSec = 0;
  let remainText = '';
  const countdownCache = new Map();   // key index -> text last drawn, to skip identical repaints

  let device = null;         // the HIDDevice this page drives
  let deck = null;           // … opened by DeckHID: {info, model, id, setKey, brightness, reset, blank, close}
  let deviceInfo = null;     // its DeckHID.info (model, protocol, name)
  let modelKey = null;
  let pausedDevice = null;   // granted deck the user disconnected (kept for Forget / quick reconnect)
  const AUTOCONNECT_KEY = 'streamdeck_autoconnect';  // '0' = user disconnected; don't auto-attach
  const autoConnectAllowed = () => localStorage.getItem(AUTOCONNECT_KEY) !== '0';
  let layouts = {};          // { mini: [...actionKeys], mk2: [...], xl: [...] }
  let keyOverrides = {};     // { 'mk2:7': { label: 'Custom', fg: '#fff', bg: '#003' } }
  let dirtyKeys = new Set(); // keys needing redraw
  let drawScheduled = false;

  // ─── timerAPI bus integration ─────────────────────────────────────────────

  function _installTimerAPI() {
    const prev = window.timerAPI;
    window.timerAPI = {
      send(msg) {
        if (prev && prev.send) prev.send(msg); // chain (remote-control.js and others chain onto this too)
        if (msg && msg.setVariableValues) {
          const v = Object.assign({}, msg.setVariableValues);
          if ('video_status' in v) {          // one status → the two flags the video keys draw from
            v.video_cued = v.video_status === 'cued';
            v.video_playing = v.video_status === 'playing';
          }
          let changed = false;
          for (const k of Object.keys(v)) {
            if (!(k in deckState)) continue;
            const val = (typeof v[k] === 'string') ? (v[k] === '1' || v[k] === 'true') : !!v[k];
            if (deckState[k] !== val) { deckState[k] = val; changed = true; }
          }
          if (changed) countdownCache.clear();
          if (changed && device) scheduleRedrawAll();
          if ('rs_active' in v) {
            const nrs = {
              active: v.rs_active === '1', next: v.rs_next || '', canBack: v.rs_can_back === '1', back: v.rs_back || '', now: v.rs_current || '', nowTime: v.rs_current_time || '',
              status: v.rs_status || '', late: v.rs_late === '' || v.rs_late == null ? null : Number(v.rs_late),
            };
            if (JSON.stringify(nrs) !== JSON.stringify(rs)) {
              rs = nrs;
              if (device && !changed) scheduleRsKeys();
            }
          }
          const opMsg = typeof v.operator_msg === 'string' ? v.operator_msg : 'msg_kind' in v ? undefined : v.custommsg;
          if (typeof opMsg === 'string' && opMsg !== currentMessage) {
            currentMessage = opMsg;
            if (device && !changed) scheduleMessageKeys();
          }
          let liveChanged = false;
          if (typeof v.pause_total_ms === 'number' && v.pause_total_ms !== pauseTotalMs) { pauseTotalMs = v.pause_total_ms; liveChanged = true; }
          if (typeof v.default_ms === 'number' && v.default_ms !== defaultMs) { defaultMs = v.default_ms; liveChanged = true; }
          if (typeof v.entry === 'string' && (v.entry !== entry || (v.entry_typed || '') !== entryTyped)) {
            entry = v.entry; entryTyped = v.entry_typed || ''; liveChanged = true;
            entryByDeck = kpSending;
            if (keypad) bumpKeypad();
            if (keypad && device) (activeLayout(modelKey) || []).forEach((a, i) => { const k = (ACTIONS[a] || {}).kp; if (k === 'pv' || k === 'start' || k === 'default' || k === 'cancelback') scheduleRedrawKey(i); });
          }
          if (liveChanged && device && !changed) scheduleCountdownKeys();   // Start + time, Pause + time
          if (typeof v.remain === 'string' && v.remain !== remainText) {
            remainText = v.remain;
            remainSec = parseRemain(v.remain);
            if (device && !changed) scheduleCountdownKeys();
          }
          if (typeof v.custommsg === 'string') shownMsg = v.custommsg;   // (the message on screen: the strip's message)
          if (strip) drawStrip();
        }
      }
    };
    // Announce ourselves so timer.js sends initial state
    if (typeof processTimerApiMessage === 'function') {
      processTimerApiMessage({ cmd: 'opened' });
    }
  }

  function _sendCmd(msg) {
    if (typeof processTimerApiMessage === 'function') {
      processTimerApiMessage(msg);
    }
  }

  // ─── Layout persistence ───────────────────────────────────────────────────

  function loadLayouts() {
    for (const m of Object.keys(DEFAULT_LAYOUTS)) {
      try {
        const saved = localStorage.getItem('streamdeck_layout_' + m), parsed = saved ? JSON.parse(saved) : null;
        const untouched = !Array.isArray(parsed) || (PAST_DEFAULTS[m] || []).includes(parsed.join(','));
        layouts[m] = untouched ? [...DEFAULT_LAYOUTS[m]] : parsed;
        if (saved && untouched) localStorage.removeItem('streamdeck_layout_' + m);
      } catch (_) {
        layouts[m] = [...DEFAULT_LAYOUTS[m]];
      }
    }
    try {
      const saved = localStorage.getItem('streamdeck_key_overrides');
      keyOverrides = saved ? JSON.parse(saved) : JSON.parse(JSON.stringify(DEFAULT_OVERRIDES));
    } catch (_) {
      keyOverrides = {};
    }
  }

  function saveLayouts() {
    for (const m of Object.keys(layouts)) {   // only layouts that differ from the default: the rest follow it
      if (DEFAULT_LAYOUTS[m] && layouts[m].join(',') === DEFAULT_LAYOUTS[m].join(',')) localStorage.removeItem('streamdeck_layout_' + m);
      else localStorage.setItem('streamdeck_layout_' + m, JSON.stringify(layouts[m]));
    }
    localStorage.setItem('streamdeck_key_overrides', JSON.stringify(keyOverrides));
  }

  // ─── WebHID connection ────────────────────────────────────────────────────

  // Only one page drives the deck. Two pages writing key images at once mix up the pieces (images
  // land on the wrong keys, e.g. after a Bar press, which both pages act on and redraw for), and
  // both run every press. A presenter window (opened by the Remote key) never does; among timer
  // tabs, the one holding this lock does, and the next one takes over when it closes.
  const PRESENTER = location.search.startsWith('?presenter');
  let owner = false;                 // this page holds the deck lock
  const NOT_OWNER_TEXT = 'Another timer tab is using the deck: use that one (this tab takes over when it closes)';

  // Must be called from a user gesture (click) — WebHID requires it for the permission prompt.
  async function connectDeck() {
    if (!DeckHID.hid()) {
      _showDeckStatus('WebHID unavailable — use desktop Chrome or Edge over HTTPS', 'error');
      return;
    }
    if (PRESENTER) { _showDeckStatus('Connect the deck from the main timer window', 'idle'); return; }
    if (!owner) { _showDeckStatus(NOT_OWNER_TEXT, 'idle'); return; }
    if (device) { _showDeckStatus('Connected: ' + deviceInfo.name, 'ok'); return; }
    localStorage.removeItem(AUTOCONNECT_KEY);            // explicit Connect re-enables auto-connect
    if (pausedDevice) {                                  // still granted — no picker needed
      const hid = pausedDevice; pausedDevice = null;
      if (await attach(hid)) return;
    }
    let hid;
    try {   // (a split deck offers its virtual decks: the first of a model the timer knows, a Mini, MK.2 or XL)
      hid = (await DeckHID.hid().requestDevice({ filters: DeckHID.filters() })).find(h => MODELS[DeckHID.info(h).model]);
    } catch (err) {
      _showDeckStatus('Could not open the device picker: ' + err.message, 'error');
      return;
    }
    if (!hid) { _showDeckStatus('No device selected', 'idle'); return; }
    if (await attach(hid)) DeckHID.setOwner(deck.id, 'timer');   // (the playout page's until now: it lets go)
  }

  // ─── Backlight ────────────────────────────────────────────────────────────

  const BRIGHTNESS_KEY = 'streamdeck_brightness';
  const BRIGHTNESS_LEVELS = [100, 75, 50, 25, 10];   // editor choices
  const BRIGHTNESS_CYCLE  = [100, 50, 25, 10];       // deck key steps (quick to reach in the dark)
  let brightness = parseInt(localStorage.getItem(BRIGHTNESS_KEY), 10) || 100;

  function applyBrightness() { if (deck) deck.brightness(brightness); }

  // The page is going away (closed, reloaded): reset the deck to its idle Elgato screen so it doesn't
  // keep showing stale keys. One short feature report, sent without waiting (a closing page gets a
  // moment at most; blanking every key would be far too slow). Best effort. The next page to attach
  // (a reload, another timer tab) draws its keys again.
  function resetOnLeave() { if (deck) deck.reset(); try { localStorage.removeItem('deck_timer'); } catch (_) { /* private mode */ } }
  window.addEventListener('pagehide', resetOnLeave);

  function setBrightness(pct) {
    brightness = Math.max(1, Math.min(100, pct | 0));
    localStorage.setItem(BRIGHTNESS_KEY, String(brightness));
    const sel = document.getElementById('deck-brightness');
    if (sel) sel.value = String(brightness);
    applyBrightness();
    scheduleRedrawAll();   // the Backlight key shows the current level
    notifyChange();
  }

  // Next lower step, wrapping from the dimmest back to 100%.
  function cycleBrightness() {
    const next = BRIGHTNESS_CYCLE.find(l => l < brightness);
    setBrightness(next === undefined ? BRIGHTNESS_CYCLE[0] : next);
  }

  // Shared by manual connect and auto-reconnect.
  async function attach(hid) {
    let d;
    try {
      d = await DeckHID.open(hid, { down: onKeyPress, up: onKeyUp });
    } catch (err) {
      console.warn('StreamDeck: open failed', err);
      _showDeckStatus('Device is busy — quit the Elgato Stream Deck app, then Connect again', 'error');
      return false;
    }
    deck = d; device = hid; deviceInfo = d.info; modelKey = d.model;
    setTimeout(findStrip, 0);                          // (and a display strip of the timer's, if there is one)
    attachedAt = performance.now();
    noteDeck();
    _showDeckStatus('Connected: ' + deviceInfo.name, 'ok');
    renderOrientChoice();
    applyBrightness();
    scheduleRedrawAll();
    console.log('StreamDeck: connected', modelKey);
    return true;
  }

  // ─── A display strip (the owner, 14 Nov 2026: a row of a split XL as a countdown / message / clock) ───
  // A deck one key high (a part of a split deck, through the webhid frame) claimed for the timer: a second deck beside
  // the main one, drawn as one display. What it shows (a tap on it: the next; kept in streamdeck_strip_mode): the
  // countdown (one character a key when it fits, so a key's edge never cuts a digit; right-aligned, so 10:00 → 9:59
  // doesn't jump; in the timer's colours), the message on screen (fitted, scrolled when too long), the time of day.
  // Only keys whose picture changed are sent; a worker tick moves the clock and the scroll (a hidden page's timers slow).
  const STRIP_MODES = ['countdown', 'message', 'clock'], STRIP_NAMES = { countdown: 'countdown', message: 'message', clock: 'clock' };
  let strip = null, stripLooking = false, shownMsg = '';
  const isStrip = hid => { const i = DeckHID.info(hid); return !!(i.dims && i.dims.rows === 1 && i.dims.cols >= 2); };
  async function findStrip() {
    if (strip || stripLooking || !owner || PRESENTER) return;
    stripLooking = true;
    try {
      const list = await DeckHID.granted();
      for (const hid of list) {
        if (!isStrip(hid) || DeckHID.ownerOf(await DeckHID.idOf(hid, list)) !== 'timer' || strip) continue;
        const d = await DeckHID.open(hid, { down: () => stripNext() });
        let mode = localStorage.getItem('streamdeck_strip_mode');
        strip = { deck: d, sent: [], mode: STRIP_MODES.includes(mode) ? mode : 'countdown', flash: 0, scroll: 0, tick: null };
        strip.tick = everySecondish(() => { if (strip) { strip.scroll++; drawStrip(); } });
        drawStrip();
        return;
      }
    } catch (err) { console.warn('StreamDeck: strip', err); }
    finally { stripLooking = false; }
  }
  function dropStrip(close) { if (!strip) return; const s = strip; strip = null; if (s.tick) s.tick(); if (close) s.deck.close(); }
  function everySecondish(fn) {                       // (4 a second: the scroll; the clock moves on whole seconds anyway)
    try { const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 250)'], { type: 'text/javascript' }))); w.onmessage = fn; return () => w.terminate(); }
    catch (_) { const t = setInterval(fn, 250); return () => clearInterval(t); }
  }
  function stripNext() {
    if (!strip) return;
    strip.mode = STRIP_MODES[(STRIP_MODES.indexOf(strip.mode) + 1) % STRIP_MODES.length];
    try { localStorage.setItem('streamdeck_strip_mode', strip.mode); } catch (_) { /* private mode */ }
    strip.flash = performance.now() + 900; strip.scroll = 0;
    drawStrip();
  }
  function stripText() {                              // → {text, bg, fg, snap: one character a key if it fits}
    const s = strip, colours = deckState.expired ? ['#2d0000', '#ff4444'] : deckState.impending ? ['#2d1a00', '#ff9900'] : deckState.pausing ? ['#151515', '#ffcc33'] : ['#000000', '#ffffff'];
    if (performance.now() < s.flash) return { text: STRIP_NAMES[s.mode], bg: '#0b3d5c', fg: '#ffffff', snap: false };
    if (s.mode === 'clock') { const d = window.timeProvider ? timeProvider.date() : new Date(); return { text: pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()), bg: '#000000', fg: '#9fd0ff', snap: true }; }
    if (s.mode === 'message') return shownMsg ? { text: shownMsg, bg: '#0b1f33', fg: '#ffffff', snap: false, scroll: true } : { text: 'no message', bg: '#000000', fg: '#555555', snap: false };
    return { text: countdownText('full'), bg: colours[0], fg: colours[1], snap: true };
  }
  function drawStrip() {
    if (!strip) return;
    const s = strip, d = s.deck, n = d.keys, ks = d.keySize, t = stripText(), chars = [...t.text];
    const faces = [];
    if (t.snap && chars.length <= n) {               // one character a key, right-aligned
      for (let i = 0; i < n; i++) { const ch = chars[i - (n - chars.length)] || ''; faces.push({ sig: [ch, t.bg, t.fg].join('|'), draw: c => DeckFace.paint(c.getContext('2d'), ch ? { bg: t.bg, fg: t.fg, big: { text: ch, scale: 0.8 } } : { bg: t.bg, fg: t.bg }, ks) }); }
    } else {                                         // one picture across the strip (scrolled when the text won't fit at a fair size)
      const W = n * ks, wide = document.createElement('canvas'); wide.width = W; wide.height = ks;
      const g = wide.getContext('2d');
      g.fillStyle = t.bg; g.fillRect(0, 0, W, ks);
      g.fillStyle = t.fg; g.textBaseline = 'middle';
      DeckFace.fitFont(g, t.text, W - ks * 0.2, Math.round(ks * 0.7));
      const px = parseInt(g.font.match(/(\d+)px/)[1], 10), width = g.measureText(t.text).width, scroll = t.scroll && px < ks * 0.45;
      let x;
      if (scroll) { g.font = 'bold ' + Math.round(ks * 0.5) + 'px "Helvetica Neue", Arial, sans-serif'; const w = g.measureText(t.text).width + ks; x = W - ((s.scroll * ks * 0.18) % (w + W)); }
      else { g.textAlign = 'center'; x = W / 2; }
      g.fillText(t.text, x, ks / 2);
      const pos = scroll ? Math.round(x) : 0;
      for (let i = 0; i < n; i++) faces.push({ sig: [t.text, t.bg, t.fg, px, pos, i].join('|'), draw: c => c.getContext('2d').drawImage(wide, i * ks, 0, ks, ks, 0, 0, ks, ks) });
    }
    faces.forEach((f, i) => {
      if (s.sent[i] === f.sig) return;
      s.sent[i] = f.sig;
      const c = document.createElement('canvas'); c.width = c.height = ks;
      f.draw(c);
      d.setKey(i, c);
    });
  }

  function onHidDisconnect(ev) {
    if (strip && ev.device === strip.deck.hid) dropStrip(false);
    if (pausedDevice && ev.device === pausedDevice) { pausedDevice = null; _showDeckStatus('Not connected', 'idle'); }
    if (device && ev.device === device) {
      deck.detach();
      deck = null; device = null; deviceInfo = null;
      noteDeck();
      _showDeckStatus('Unplugged — plug it back in, or click Connect', 'idle');
      renderOrientChoice();
    }
  }

  // Release the deck: blank its keys, close it, and stop auto-reconnect until Connect is clicked.
  async function disconnectDeck() {
    if (!device) return;
    localStorage.setItem(AUTOCONNECT_KEY, '0');
    const d = deck;
    dirtyKeys.clear();
    while (drawing) await new Promise(r => setTimeout(r, 20));   // let any in-flight flush finish
    await d.blank();
    deck = null; device = null; deviceInfo = null;
    noteDeck();
    renderOrientChoice();
    await d.close();
    pausedDevice = d.hid;
    _showDeckStatus('Disconnected — click Connect to use it again', 'idle');
  }

  // Unpair: disconnect, then revoke this site's permission so the picker is needed again.
  async function forgetDeck() {
    if (device) await disconnectDeck();
    const hid = pausedDevice;
    pausedDevice = null;
    localStorage.removeItem(AUTOCONNECT_KEY);
    if (hid && typeof hid.forget === 'function') {
      try { await hid.forget(); } catch (err) { console.warn('StreamDeck: forget failed', err); }
      _showDeckStatus('Forgotten — Connect will ask for permission again', 'idle');
    } else {
      _showDeckStatus('Disconnected (this browser cannot revoke permission; remove it in site settings)', 'idle');
    }
  }

  // Give deck to playout is held (the owner, 14 Nov 2026): a countdown on the top row (switching / to playout / in 3),
  // let go early to cancel; at the end, let go and it goes (DeckHID.holdHandover). Other keys do nothing meanwhile.
  let handing = null;                                // {index, phase, left, ctrl}
  // Where the deck → key gives the deck: the one playout page open, or with both open the one that last had this deck
  const playoutName = () => {
    if (playoutsOpen.length === 1) return playoutsOpen[0];
    try { const l = JSON.parse(localStorage.getItem('deck_last_playout') || '{}')[deck && deck.id]; if (l === 'soundboard' || l === 'playout') return l; } catch (_) { /* none */ }
    return 'playout';
  };
  function startHandover(index) {
    if (!deck || !playoutOpen || performance.now() - attachedAt < HANDOVER_MS) return;
    const h = handing = { index, phase: 'count', left: 3, ctrl: null };
    h.ctrl = DeckHID.holdHandover({
      seconds: 3,
      show: (phase, left) => { if (handing !== h) return; h.phase = phase; h.left = left; scheduleRedrawAll(); },
      cancel: () => { if (handing === h) { handing = null; scheduleRedrawAll(); } },
      give: () => { if (handing === h) { handing = null; giveToPlayout(); } },
    });
  }
  function onKeyUp(index) { if (handing && index === handing.index) handing.ctrl.up(); }
  function onKeyPress(index) {
    if (handing) return;
    if (picking) { pickPress(index, modelKey); return; }
    const layout = activeLayout(modelKey);
    if (!layout) return;
    const actionKey = layout[index];
    if (!actionKey || actionKey === 'empty') return;
    if (actionKey === 'deck_to_playout') { startHandover(index); return; }
    const action = ACTIONS[actionKey];
    if (action && action.cmd) action.cmd(index, modelKey);
  }

  // ─── Key rendering ────────────────────────────────────────────────────────

  function scheduleRedrawAll() {
    const model = MODELS[modelKey];
    if (!model) return;
    for (let i = 0; i < model.keyCount; i++) dirtyKeys.add(i);
    scheduleFlush();
  }

  function scheduleRedrawKey(index) {
    dirtyKeys.add(index);
    scheduleFlush();
  }

  // Animation frames don't run at all in a background tab, so with the timer behind another tab
  // the keys stopped updating (presses still worked). Hidden: flush straight after the current
  // task instead (still one flush for a burst of changes).
  function scheduleFlush() {
    if (drawScheduled) return;
    drawScheduled = true;
    if (document.hidden) Promise.resolve().then(flushDraw);
    else requestAnimationFrame(flushDraw);
  }
  // A frame asked for just before the tab was hidden won't come until it's shown again
  document.addEventListener('visibilitychange', () => { if (document.hidden && drawScheduled) Promise.resolve().then(flushDraw); });

  let drawing = false;
  async function flushDraw() {
    drawScheduled = false;
    if (drawing) { drawScheduled = true; setTimeout(flushDraw, 30); return; } // one flush at a time
    drawing = true;
    try {
      while (device && modelKey && dirtyKeys.size) {
        const batch = [...dirtyKeys]; dirtyKeys.clear();   // keys dirtied mid-flush go in the next pass
        const model = MODELS[modelKey];
        const layout = activeLayout(modelKey);
        for (const index of batch) {
          if (!device || index >= model.keyCount) continue;
          const actionKey = layout ? layout[index] : 'empty';
          await deck.setKey(index, renderKey(index, actionKey, deck.keySize || model.keySize));   // (a virtual deck on an XL: the XL's key size)
        }
      }
    } finally {
      drawing = false;
    }
  }

  // ─── Message keys ─────────────────────────────────────────────────────────

  // m: deck model ('xl' etc.); the connected deck's by default, 'xl' for the phone's virtual deck
  const messageFor = (i, m = modelKey) => ((keyOverrides[m + ':' + i] || {}).message || '').trim();

  function toggleMessage(index, m = modelKey) {
    const text = messageFor(index, m);
    if (!text) return;   // no text set for this key yet
    _sendCmd({ cmd: 'custommessage', text: currentMessage === text ? '' : text });
  }

  function scheduleRsKeys() {
    (activeLayout(modelKey) || []).forEach((a, i) => { if (ACTIONS[a] && ACTIONS[a].rsKey) scheduleRedrawKey(i); });
  }

  function scheduleMessageKeys() {
    const layout = activeLayout(modelKey) || [];
    layout.forEach((a, i) => { if (a === 'message' || a === 'message_clear') scheduleRedrawKey(i); });
  }

  // ─── Countdown keys ───────────────────────────────────────────────────────

  function parseRemain(str) {
    const parts = str.replace(/^[-+]/, '').split(':').map(n => parseInt(n, 10) || 0);
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  }

  const pad2 = n => String(n).padStart(2, '0');

  // Under an hour: major "01", minor "30" (mm / ss). From an hour: major "1h", minor "25m".
  // Overtime (expired) is prefixed "+" on the major / full key.
  function countdownText(kind) {
    const pre = deckState.expired ? '+' : '';
    const h = Math.floor(remainSec / 3600), m = Math.floor(remainSec % 3600 / 60), sec = remainSec % 60;
    if (kind === 'full')  return pre + (remainText.replace(/^[-+]/, '') || '0:00');
    if (kind === 'major') return pre + (h >= 1 ? h + 'h' : pad2(m));
    return h >= 1 ? pad2(m) + 'm' : pad2(sec);
  }

  // Repaint only countdown keys whose visible text actually changed.
  function scheduleCountdownKeys() {
    const layout = activeLayout(modelKey);
    if (!layout) return;
    layout.forEach((actionKey, i) => {
      const a = ACTIONS[actionKey];
      if (!a || !(a.display || a.live)) return;
      const text = a.display ? countdownText(a.display) : JSON.stringify(liveRows(actionKey));
      if (countdownCache.get(i) !== text) scheduleRedrawKey(i);
    });
  }

  // Start + time / Pause + time: their three rows (deck-face.js rows), redrawn when the text changes
  const clockText = ms => { const t = Math.round(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60; return h ? h + ':' + pad2(m) + ':' + pad2(x) : m + ':' + pad2(x); };
  function durationShort(ms) {
    if (ms == null) return '';
    const t = Math.round(ms / 1000), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, x = t % 60;
    if (h) return h + 'h' + (m || x ? ' ' + m + 'm' : '') + (x ? ' ' + x + 's' : '');
    return x ? m + ':' + pad2(x) : m + ' min';
  }
  function liveRows(actionKey) {
    if (actionKey === 'start_info') return [{ text: 'Start', scale: 0.24 }, null,
      entry ? { text: entry, scale: 0.21, color: '#ffcc33' } : { text: durationShort(defaultMs), scale: 0.21 }];
    const paused = deckState.pausing;
    return [{ text: countdownText('full'), scale: 0.3 }, { text: paused ? 'Resume' : 'Pause', scale: 0.2 },
      paused ? { text: '(' + clockText(pauseTotalMs) + ')', scale: 0.18 }
        : pauseTotalMs > 0 ? { text: '(+' + clockText(pauseTotalMs) + ')', scale: 0.18, alpha: 0.5 } : null];
  }

  // What a key looks like, as data (colours and text). DeckFace.paint (deck-face.js) draws it;
  // the phone's virtual XL gets the same objects, so both look the same.
  function keypadFace(action) {
    const parts = entry ? entry.split(':') : [];       // "25:00" or "1:25:00"
    const hms = parts.length === 3 ? parts : ['0'].concat(parts);
    switch (action.kp) {
      case 'digit': case 'big': return { bg: '#202024', fg: '#ffffff', big: { text: action.label, scale: 0.5 } };
      case 'cancel': return { bg: '#3a0d0d', fg: '#ff8a8a', label: 'Cancel' };
      case 'cancelback': return entryTyped ? { bg: '#202024', fg: '#ffffff', big: { text: '⌫', scale: 0.5 } } : { bg: '#3a0d0d', fg: '#ff8a8a', label: 'Cancel' };
      case 'default': return entry ? { bg: '#0b2a4a', fg: '#9fd0ff', label: 'Default\n' + entry } : { bg: '#141414', fg: '#555555', label: 'Set\ndefault' };
      case 'start': return entry ? { bg: '#0e3a12', fg: '#8dff8d', label: 'Start\n' + entry } : { bg: '#141414', fg: '#555555', label: 'Start' };
      case 'save': return entry ? { bg: '#3a2a00', fg: '#ffcc33', label: 'Update\npreset' } : { bg: '#141414', fg: '#555555', label: 'Update\npreset' };
      case 'pv': {
        const cap = { h: 'HOURS', m: 'MIN', s: 'SEC', typed: 'TYPED' }[action.pv];
        const body = !entry ? '–' : action.pv === 'typed' ? entryTyped : String(hms[{ h: 0, m: 1, s: 2 }[action.pv]] || '0');
        return { bg: '#000000', fg: entry ? '#ffcc33' : '#555555', rs: { cap, body, status: true } };
      }
    }
    return { bg: '#000000', fg: '#ffffff' };
  }

  function faceFor(m, index, actionKey) {
    if (handing && m === modelKey && deck) return DeckFace.handover(deck.cols, deck.keys, playoutName(), handing.phase, handing.left)[index];
    const action = ACTIONS[actionKey] || ACTIONS['empty'];
    if (picking) {                                   // Update preset: only the presets, in blue
      if (!action.presetMs) return { bg: '#000000', fg: '#000000' };
      const ov = keyOverrides[m + ':' + index] || {};
      return { bg: '#0b4fa8', fg: '#ffffff', label: ov.label || (ov.msecs ? durationLabel(ov.msecs) : action.label) };
    }
    if (action.kp) return keypadFace(action);
    if (keypad && KEYPAD[m] && actionKey === 'empty') return { bg: '#000000', fg: '#000000' };   // the keypad's gaps: dark
    const override = keyOverrides[m + ':' + index] || {};

    // Determine colours from state
    let bg = override.bg || '#1a1a2e';
    let fg = override.fg || '#ffffff';

    const isToggled = action.toggleState && deckState[action.toggleState];
    if (isToggled) { bg = '#0f3460'; fg = '#e94560'; }
    if (deckState.expired) { bg = '#2d0000'; fg = '#ff4444'; }
    else if (deckState.impending && actionKey !== 'empty') { bg = '#2d1a00'; fg = '#ff9900'; }
    if ((actionKey === 'pause_resume' || actionKey === 'pause_info') && deckState.pausing) { bg = '#2d1a00'; fg = '#ff9900'; }
    if (action.isMessage) {
      const text = messageFor(index, m);
      if (text && currentMessage === text) { bg = override.bg || '#0b3d5c'; fg = override.fg || '#7fd4ff'; }
      else if (!text) { fg = '#555555'; }
    }
    if (actionKey === 'message_clear') {
      bg = currentMessage ? '#3d2a00' : '#0d0d0d';
      fg = currentMessage ? '#ffcc33' : '#444444';
    }
    if (actionKey === 'catch_up') {
      const adjusting = deckState.adjusting_up || deckState.adjusting_down;
      bg = adjusting ? (override.bg || '#003300') : '#0d0d0d';
      fg = adjusting ? (override.fg || '#33ff33') : '#444444';
    }
    if (actionKey === 'video_play' || actionKey === 'video_stop' || actionKey === 'video_rewind') {
      const on = actionKey === 'video_play' ? deckState.video_cued
        : actionKey === 'video_rewind' ? deckState.video_playing
        : deckState.video_cued || deckState.video_playing;
      if (!on) { bg = '#0d0d0d'; fg = '#444444'; }
      else if (actionKey === 'video_play') { bg = override.bg || '#0e3a12'; fg = override.fg || '#8dff8d'; }
      else if (actionKey === 'video_stop') { bg = override.bg || '#3a0d0d'; fg = override.fg || '#ff7777'; }
      else { bg = override.bg || '#0b3d5c'; fg = override.fg || '#7fd4ff'; }
    }
    if (actionKey === 'deck_to_playout') {             // (as the playout's → timer: deck / → soundboard, or → playout; the owner, 14 Nov 2026)
      bg = playoutOpen ? (override.bg || '#2a2200') : '#0d0d0d';
      fg = playoutOpen ? (override.fg || '#ffcc33') : '#444444';
      if (!override.label) return { bg, fg, rs: { cap: 'deck', body: '→ ' + playoutName(), foot: playoutOpen ? 'hold' : 'not open' } };
    }
    if (action.rsKey) {
      const on = rs.active && (action.rsKey === 'prev' ? rs.canBack : action.rsKey === 'next' ? !!rs.next : action.rsKey === 'now' ? !!rs.now : true);
      if (!on) { bg = '#0d0d0d'; fg = '#444444'; }
      else if (action.rsKey === 'next') { bg = override.bg || '#0e3a12'; fg = override.fg || '#8dff8d'; }
      else if (action.rsKey === 'now' && deckState.pausing) { bg = '#2d1a00'; fg = '#ff9900'; }   // as Pause / Resume shows it
      else if (action.rsKey === 'now') { bg = override.bg || '#0b2a4a'; fg = override.fg || '#9fd0ff'; }
      else if (action.rsKey === 'prev') { bg = override.bg || '#1a1a2e'; fg = override.fg || '#ffffff'; }
      else if (rs.late != null && rs.late >= 30)  { bg = '#3a0d0d'; fg = '#ff7777'; }
      else if (rs.late != null && rs.late <= -30) { bg = '#0d2e0d'; fg = '#77ff77'; }
      else { bg = '#111111'; fg = '#cccccc'; }
    }

    const f = { bg, fg };
    if (action.display) {
      if (!override.bg) f.base = deckState.expired ? '#2d0000' : deckState.impending ? '#2d1a00' : '#000';
      f.big = { text: countdownText(action.display), scale: action.display === 'full' ? 0.5 : 0.62 };
    }
    if (action.isMessage) {
      f.wrap = { text: override.label || messageFor(index, m) || 'Message\n(no text)', maxLines: 4 };
    }
    if (action.rsKey && rs.active) {
      // Small caption on top, content below
      const cap = action.rsKey === 'next' ? 'NEXT ▶' : action.rsKey === 'prev' ? '◀ BACK' : action.rsKey === 'now' ? (deckState.pausing ? '⏸ PAUSED' : 'NOW') : 'SCHEDULE';
      const body = action.rsKey === 'next' ? rs.next : action.rsKey === 'prev' ? (rs.canBack ? rs.back : '') : action.rsKey === 'now' ? (rs.now || '—') : action.rsKey === 'status' ? (rs.status || '—') : '';
      f.rs = { cap, body, status: action.rsKey === 'status' };
      if (action.rsKey === 'now' && rs.now && rs.nowTime) f.rs.foot = rs.nowTime;
    }

    if (action.live) f.rows = liveRows(actionKey);
    const iconOnly = action.icon && !override.label;   // an emoji in place of a label (Keypad: 🔢), big
    if (iconOnly) f.big = { text: action.icon, scale: 0.55 };
    const rawLabel = (action.display || action.isMessage || action.live || iconOnly || (action.rsKey && rs.active)) ? '' :
      actionKey === 'brightness_cycle' ? (override.label || 'Backlight') + '\n' + brightness + '%' :
      override.label ||
      (action.presetMs && override.msecs ? durationLabel(override.msecs) : '') ||
      (action.toggleState && deckState[action.toggleState] && action.altLabel ? action.altLabel : action.label) || '';
    if (rawLabel) f.label = rawLabel;

    // Thin state indicator bar at bottom
    const bar = deckState.expired ? '#ff2222' : deckState.impending ? '#ff9900' : deckState.pausing ? '#888888' : '';
    if (bar) f.bar = bar;
    return f;
  }

  function renderKey(index, actionKey, size) {
    const f = faceFor(modelKey, index, actionKey);
    if (f.big) countdownCache.set(index, f.big.text);
    if (f.rows) countdownCache.set(index, JSON.stringify(f.rows));
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    DeckFace.paint(canvas.getContext('2d'), f, size);
    return canvas;
  }

  // Which orientation a connected deck uses: the built-in guess for its kind, unless the operator chose
  // one in the editor (Key images: kept per kind, streamdeck_orientation_<kind>; DeckHID reads it as it
  // draws), for decks the guesses got wrong (the Mini's was never checked on hardware)
  const orientKind = () => DeckHID.orientKind(deviceInfo);
  const orientation = kind => DeckHID.orientation(kind);
  function renderOrientChoice() {
    const sel = document.getElementById('deck-orient'), kind = orientKind();
    if (!sel) return;
    sel.disabled = !kind;
    sel.parentElement.title = kind ? 'If the keys look rotated or mirrored on your deck, step through these until the labels read correctly (kept for this kind of deck)' : 'Connect a deck first';
    if (kind) { const o = orientation(kind); sel.value = o.rotate + '|' + (o.mirror ? 1 : 0); }
  }

  // ─── Status indicator ─────────────────────────────────────────────────────

  // kind: 'ok' | 'error' | 'idle'
  function _showDeckStatus(text, kind = 'idle') {
    const status = document.getElementById('deck-status');
    if (status) { status.textContent = text; status.dataset.kind = kind; }
    const connectBtn = document.getElementById('deck-connect-btn');
    if (connectBtn) connectBtn.textContent = device ? 'Disconnect' : 'Connect deck';
    const split = document.getElementById('deck-split-link'), sp = window.WebHIDFrame && WebHIDFrame.splitPage && WebHIDFrame.splitPage();
    if (split) { split.hidden = !sp || PRESENTER; if (sp) split.href = sp; }   // (decks through the webhid frame: one may be split)
    const forgetBtn = document.getElementById('deck-forget-btn');
    if (forgetBtn) forgetBtn.style.display = (device || pausedDevice) ? '' : 'none';
    const btn = document.getElementById('btndeck');
    if (btn) { btn.textContent = device ? 'deck ✓' : 'deck'; btn.classList.toggle('on', !!device); }
  }

  // ─── In-app visual editor ─────────────────────────────────────────────────

  let editorModelKey = modelKey || 'mk2';
  let editorLayouts = {};
  let editorOverrides = {};
  let selectedKeyIndex = null;

  function openEditor() {
    editorModelKey = modelKey || 'mk2';
    editorLayouts = JSON.parse(JSON.stringify(layouts));
    editorOverrides = JSON.parse(JSON.stringify(keyOverrides));

    const el = document.getElementById('deck-editor');
    if (!el) return;
    el.style.display = 'flex';

    const sel = document.getElementById('deck-model-select');
    if (sel) sel.value = editorModelKey;
    renderOrientChoice();

    renderEditorGrid();
    renderEditorPalette();
    selectedKeyIndex = null;
    document.getElementById('deck-key-options').style.display = 'none';
  }

  function closeEditor() {
    const el = document.getElementById('deck-editor');
    if (el) el.style.display = 'none';
  }

  function renderEditorGrid() {
    const model = MODELS[editorModelKey];
    const layout = editorLayouts[editorModelKey] || [...DEFAULT_LAYOUTS[editorModelKey]];
    editorLayouts[editorModelKey] = layout;

    const grid = document.getElementById('deck-grid');
    if (!grid) return;
    grid.innerHTML = '';
    grid.style.gridTemplateColumns = `repeat(${model.cols}, 64px)`;
    grid.style.gridTemplateRows = `repeat(${model.rows}, 64px)`;
    grid.style.display = 'grid';
    grid.style.gap = '4px';

    for (let i = 0; i < model.keyCount; i++) {
      const actionKey = layout[i] || 'empty';
      const cell = document.createElement('div');
      cell.className = 'deck-editor-key';
      cell.dataset.index = i;
      cell.draggable = false;

      const overrideKey = editorModelKey + ':' + i;
      const ov = editorOverrides[overrideKey] || {};
      const action = ACTIONS[actionKey] || ACTIONS['empty'];
      cell.textContent = ov.label || (actionKey === 'message' && ov.message) || (action.presetMs && ov.msecs ? durationLabel(ov.msecs) : '') || action.label || '';
      if (action.presetMs && ov.msecs) cell.title = 'Custom preset: ' + durationLabel(ov.msecs);
      cell.style.background = ov.bg || '#1a1a2e';
      cell.style.color = ov.fg || '#ffffff';
      if (actionKey === 'empty') cell.style.opacity = '0.3';

      cell.addEventListener('click', () => {
        selectKey(i);
        // The options sit under the palette: bring them into view, and a preset's Duration under the caret
        document.getElementById('deck-key-options')?.scrollIntoView({ block: 'nearest' });
        if ((ACTIONS[editorLayouts[editorModelKey][i]] || {}).presetMs) document.getElementById('deck-key-duration')?.focus();
      });
      cell.addEventListener('dragover', e => { e.preventDefault(); cell.classList.add('drag-over'); });
      cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
      cell.addEventListener('drop', e => {
        e.preventDefault();
        cell.classList.remove('drag-over');
        const droppedAction = e.dataTransfer.getData('action');
        if (droppedAction) {
          editorLayouts[editorModelKey][i] = droppedAction;
          const ov = editorOverrides[overrideKey];
          if (ov) {
            delete ov.msecs;                                    // a custom duration belongs to the key it was set on
            if ((ACTIONS[droppedAction] || {}).presetMs) delete ov.label;   // a preset dropped on it: the palette's preset again
            if (!Object.values(ov).some(v => v !== undefined)) delete editorOverrides[overrideKey];
          }
          renderEditorGrid();
          if (droppedAction === 'message') {
            selectKey(i);
            document.getElementById('deck-key-message')?.focus();
          } else if (selectedKeyIndex === i) selectKey(i);
        }
      });
      grid.appendChild(cell);
    }
  }

  function renderEditorPalette() {
    const palette = document.getElementById('deck-palette');
    if (!palette) return;
    palette.innerHTML = '';

    const groups = {};
    for (const [key, action] of Object.entries(ACTIONS)) {
      if (action.kp) continue;                       // the keypad's own keys: only on the keypad
      if (key === 'deck_to_playout' && window.TimerFeatures && !TimerFeatures.playout) continue;   // (no playout computers on this site)
      if (!groups[action.group]) groups[action.group] = [];
      groups[action.group].push({ key, action });
    }

    for (const [group, items] of Object.entries(groups)) {
      const heading = document.createElement('div');
      heading.className = 'deck-palette-group';
      heading.textContent = group;
      palette.appendChild(heading);

      const row = document.createElement('div');
      row.className = 'deck-palette-row';
      for (const { key, action } of items) {
        const chip = document.createElement('div');
        chip.className = 'deck-palette-chip';
        chip.textContent = action.label || '–';
        chip.draggable = true;
        chip.dataset.action = key;
        chip.addEventListener('dragstart', e => {
          e.dataTransfer.setData('action', key);
          e.dataTransfer.effectAllowed = 'copy';
        });
        row.appendChild(chip);
      }
      palette.appendChild(row);
    }
  }

  function selectKey(index) {
    selectedKeyIndex = index;
    document.querySelectorAll('.deck-editor-key').forEach(el => el.classList.remove('selected'));
    const cell = document.querySelector(`.deck-editor-key[data-index="${index}"]`);
    if (cell) cell.classList.add('selected');

    const opts = document.getElementById('deck-key-options');
    if (!opts) return;
    opts.style.display = 'block';

    const overrideKey = editorModelKey + ':' + index;
    const ov = editorOverrides[overrideKey] || {};
    document.getElementById('deck-key-label').value = ov.label || '';
    const isMsg = (editorLayouts[editorModelKey] || [])[index] === 'message';
    document.getElementById('deck-key-message-row').style.display = isMsg ? '' : 'none';
    // A preset: its duration (empty = the preset's own)
    const act = ACTIONS[(editorLayouts[editorModelKey] || [])[index]] || {};
    const durRow = document.getElementById('deck-key-duration-row'), dur = document.getElementById('deck-key-duration');
    if (durRow && dur) {
      durRow.style.display = act.presetMs ? '' : 'none';
      dur.value = act.presetMs && ov.msecs ? typedDuration(ov.msecs) : '';
      dur.placeholder = act.presetMs ? typedDuration(act.presetMs) + ' (' + durationLabel(act.presetMs) + ')' : '';
      dur.classList.remove('invalid');
      document.getElementById('deck-key-duration-note').textContent = act.presetMs && ov.msecs ? '= ' + durationLabel(ov.msecs) : '';
      document.getElementById('deck-key-label').placeholder = act.presetMs ? '(from the duration)' : '(use default)';
    }
    document.getElementById('deck-key-message').value = ov.message || '';
    document.getElementById('deck-key-fg').value = ov.fg || '#ffffff';
    document.getElementById('deck-key-bg').value = ov.bg || '#1a1a2e';
  }

  function applyKeyOptions() {
    if (selectedKeyIndex === null) return;
    const overrideKey = editorModelKey + ':' + selectedKeyIndex;
    const label = document.getElementById('deck-key-label').value.trim();
    const fg    = document.getElementById('deck-key-fg').value;
    const bg    = document.getElementById('deck-key-bg').value;
    const isMsg = (editorLayouts[editorModelKey] || [])[selectedKeyIndex] === 'message';
    const message = isMsg ? document.getElementById('deck-key-message').value.trim() : '';
    // A preset's duration: what's typed, if it's one (and not the preset's own); left as it was while it isn't
    const act = ACTIONS[(editorLayouts[editorModelKey] || [])[selectedKeyIndex]] || {};
    let msecs = (editorOverrides[overrideKey] || {}).msecs;
    const durEl = document.getElementById('deck-key-duration');
    if (act.presetMs && durEl) {
      const typed = durEl.value.trim(), ms = parseDuration(typed);
      durEl.classList.toggle('invalid', !!typed && ms == null);
      if (!typed) msecs = undefined;
      else if (ms != null) msecs = ms === act.presetMs ? undefined : ms;
      document.getElementById('deck-key-duration-note').textContent = !typed ? '' : ms == null ? 'minutes, h:mm or h:mm:ss (up to 24 h)' : '= ' + durationLabel(ms);
    } else msecs = undefined;
    if (label || message || msecs || fg !== '#ffffff' || bg !== '#1a1a2e') {
      const ov = { label: label || undefined, message: message || undefined, msecs };
      if (fg !== '#ffffff') ov.fg = fg;
      if (bg !== '#1a1a2e') ov.bg = bg;
      editorOverrides[overrideKey] = ov;
    } else {
      delete editorOverrides[overrideKey];
    }
    // Refresh the preview only. Don't call selectKey(): it rewrites the input fields,
    // and writing back the trimmed value would swallow each space as it is typed.
    renderEditorGrid();
    document.querySelector(`.deck-editor-key[data-index="${selectedKeyIndex}"]`)?.classList.add('selected');
  }

  function saveEditorChanges() {
    layouts = JSON.parse(JSON.stringify(editorLayouts));
    keyOverrides = JSON.parse(JSON.stringify(editorOverrides));
    saveLayouts();
    closeEditor();
    if (device) scheduleRedrawAll();
    notifyChange();
  }

  function resetToDefaults() {
    editorLayouts[editorModelKey] = [...DEFAULT_LAYOUTS[editorModelKey]];
    for (const k of Object.keys(editorOverrides)) {
      if (k.startsWith(editorModelKey + ':')) delete editorOverrides[k];
    }
    for (const [k, v] of Object.entries(DEFAULT_OVERRIDES)) {
      if (k.startsWith(editorModelKey + ':')) editorOverrides[k] = { ...v };
    }
    renderEditorGrid();
    selectedKeyIndex = null;
    document.getElementById('deck-key-options').style.display = 'none';
  }

  function exportLayout() {
    const data = { layouts, keyOverrides };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'streamdeck-layout.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function importLayout() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.json,application/json';
    input.onchange = e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = ev => {
        try {
          const data = JSON.parse(ev.target.result);
          if (data.layouts) editorLayouts = data.layouts;
          if (data.keyOverrides) editorOverrides = data.keyOverrides;
          renderEditorGrid();
        } catch (_) { _showDeckStatus('That file isn’t a layout (Export JSON makes one)', 'error'); }   // (not an alert(): it would stop the timer's page)
      };
      reader.readAsText(file);
    };
    input.click();
  }

  // ─── Wire up editor UI events ─────────────────────────────────────────────

  function initEditorEvents() {
    // Button bar 'deck' opens the editor; connecting happens from inside it
    // (the editor overlay covers the button bar, so it can't be a second click here).
    document.getElementById('btndeck')?.addEventListener('click', openEditor);
    document.getElementById('deck-connect-btn')?.addEventListener('click', () => device ? disconnectDeck() : connectDeck());
    // Two clicks: a confirm() would stop the timer's page (the countdown, the phones) until answered (Dec 2026)
    let forgetArmed = 0;
    document.getElementById('deck-forget-btn')?.addEventListener('click', ev => {
      const b = ev.currentTarget;
      if (Date.now() - forgetArmed > 3000) {
        forgetArmed = Date.now(); b.textContent = 'Sure? Permission is needed again';
        b.title = 'Click again to forget this Stream Deck: to use it again, connect it and grant permission again';
        setTimeout(() => { if (Date.now() - forgetArmed >= 3000) { b.textContent = 'Forget deck'; b.title = ''; } }, 3100);
        return;
      }
      forgetArmed = 0; b.textContent = 'Forget deck'; b.title = '';
      forgetDeck();
    });
    document.getElementById('deck-editor-close')?.addEventListener('click', closeEditor);
    document.getElementById('deck-save-btn')?.addEventListener('click', saveEditorChanges);
    document.getElementById('deck-reset-btn')?.addEventListener('click', resetToDefaults);
    document.getElementById('deck-export-btn')?.addEventListener('click', exportLayout);
    document.getElementById('deck-orient')?.addEventListener('change', e => {
      const kind = orientKind();
      if (!kind) return;
      const [rotate, mirror] = e.target.value.split('|').map(Number);
      try { localStorage.setItem('streamdeck_orientation_' + kind, JSON.stringify({ rotate, mirror: !!mirror })); } catch (_) { /* private mode */ }
      e.target.blur();
      scheduleRedrawAll();
    });
    const bsel = document.getElementById('deck-brightness');
    if (bsel) {
      if (!BRIGHTNESS_LEVELS.includes(brightness)) bsel.add(new Option(brightness + '%', String(brightness)));
      bsel.value = String(brightness);
      bsel.addEventListener('change', e => setBrightness(parseInt(e.target.value, 10)));
    }
    document.getElementById('deck-import-btn')?.addEventListener('click', importLayout);
    document.getElementById('deck-model-select')?.addEventListener('change', e => {
      editorModelKey = e.target.value;
      selectedKeyIndex = null;
      document.getElementById('deck-key-options').style.display = 'none';
      renderEditorGrid();
    });
    // Use as virtual deck…: the pop-up deck (deck.html) for the model being edited, in its own window
    document.getElementById('deck-virtual-btn')?.addEventListener('click', () => {
      const g = MODELS[editorModelKey] || MODELS.xl, key = 110;
      const w = window.open('deck.html?model=' + editorModelKey, 'timer_virtual_deck', 'width=' + (g.cols * key + 40) + ',height=' + (g.rows * key + 90));
      if (w) w.focus();
    });
    document.getElementById('deck-key-clear')?.addEventListener('click', () => {
      if (selectedKeyIndex !== null) {
        editorLayouts[editorModelKey][selectedKeyIndex] = 'empty';
        delete editorOverrides[editorModelKey + ':' + selectedKeyIndex];
        renderEditorGrid();
        selectKey(selectedKeyIndex);
      }
    });
    // Live preview of colour/label changes
    // Typing in the editor's fields must not reach the timer's page-wide shortcuts
    // (e.g. "Speak up" would otherwise trigger S, P and Space).
    const editorEl = document.getElementById('deck-editor');
    ['keydown', 'keyup', 'keypress'].forEach(type => editorEl?.addEventListener(type, e => {
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) e.stopPropagation();
    }));
    ['deck-key-label','deck-key-message','deck-key-duration','deck-key-fg','deck-key-bg'].forEach(id => {
      document.getElementById(id)?.addEventListener('input', applyKeyOptions);
    });
    // D key opens editor
    document.addEventListener('keydown', e => {
      if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Controller only, and never while typing (custom message, inputs, editor fields)
        if (new URLSearchParams(location.search).has('presenter')) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        const editor = document.getElementById('deck-editor');
        if (!editor) return;
        if (editor.style.display === 'none') openEditor(); else closeEditor();
      }
    });
  }

  // ─── Boot ─────────────────────────────────────────────────────────────────

  function init() {
    if (!DeckHID.hid()) {
      console.log('StreamDeck: WebHID unavailable — editor still functional for layout prep');
    }
    loadLayouts();
    _installTimerAPI();
    initEditorEvents();

    if (!DeckHID.hid()) {
      _showDeckStatus('WebHID unavailable here — layouts can still be edited', 'idle');
      return;
    }
    if (PRESENTER) { _showDeckStatus('Connect the deck from the main timer window', 'idle'); return; }
    _showDeckStatus(NOT_OWNER_TEXT, 'idle');
    const own = () => {
      owner = true;
      _showDeckStatus('Not connected', 'idle');
      autoAttach();
    };
    // Held until this page closes (the never-settling promise); without Web Locks, every page drives it
    if (navigator.locks) navigator.locks.request('timer-streamdeck', () => { own(); return new Promise(() => {}); });
    else own();
  }

  // Re-attach a previously granted device on load (or on taking over from a closed tab), and when
  // one is plugged back in. (No user gesture needed for devices already granted to this site.) Only a
  // deck that's the timer's on this computer: one given to the playout page (its Stream Deck box,
  // deck_claims) is left to it, and let go of the moment it's given.
  let looking = false, lookAgain = false;          // (asked while looking: once more at the end, a deck that came meanwhile isn't missed)
  async function findDeck() {
    if (device) return;
    if (looking) { lookAgain = true; return; }
    looking = true;
    try {
      const list = await DeckHID.granted();
      for (const hid of list) {
        if (!MODELS[DeckHID.info(hid).model]) continue;   // (a virtual deck of another shape: not the timer's to drive)
        if (DeckHID.ownerOf(await DeckHID.idOf(hid, list)) !== 'timer' || device) continue;
        if (autoConnectAllowed()) await attach(hid);
        else { pausedDevice = hid; _showDeckStatus('Disconnected — click Connect to use it again', 'idle'); }
        return;
      }
      if (list.length && !device && !pausedDevice) {
        const owners = await Promise.all(list.map(async h => DeckHID.ownerOf(await DeckHID.idOf(h, list))));
        _showDeckStatus(owners.includes('playout') ? PLAYOUT_HAS_IT : 'Not connected: the deck was disconnected on the playout page (click Connect to use it here)', 'idle');
      }
    } finally { looking = false; }
    findStrip();                                       // (a display strip claimed for the timer, beside the main deck)
    if (lookAgain && !device) { lookAgain = false; findDeck(); }
  }
  const PLAYOUT_HAS_IT = 'Not connected: the playout page on this computer has the deck (its Stream Deck box can give it back)';
  function letGo() {                                   // given to the playout page: its keys are the playout's to draw
    if (handing) { handing.ctrl.cancel(); handing = null; }
    const d = deck;
    deck = null; device = null; deviceInfo = null;
    noteDeck();
    dirtyKeys.clear();
    d.close();
    renderOrientChoice();
    _showDeckStatus(PLAYOUT_HAS_IT, 'idle');
    findDeck();
  }
  // Give deck to playout (the key): only while a playout page is open in this browser (its Web Lock), so a
  // deck is never handed to nobody; the playout's deck then has Give to the timer on the same key. A key
  // held through the hand-over mustn't hand it straight back: neither side acts on it for HANDOVER_MS.
  // deck_timer (localStorage) says which deck the timer drives, so the playout knows whether it would take one.
  const HANDOVER_MS = 1500;
  let attachedAt = 0, playoutOpen = false;
  const noteDeck = () => { try { if (deck) localStorage.setItem('deck_timer', deck.id); else localStorage.removeItem('deck_timer'); } catch (_) { /* private mode */ } };
  async function giveToPlayout() {
    if (!deck || performance.now() - attachedAt < HANDOVER_MS) return;
    await watchPlayout();                              // (asked now, not as last checked: a page in the background may be behind)
    if (!deck || !playoutOpen) return;
    DeckHID.setOwner(deck.id, playoutName());
    letGo();
  }
  // Which playout pages are open here (each holds playout-streamdeck:<soundboard | playout>; the owner, 15 Nov 2026:
  // they may run side by side, each with its own decks)
  var playoutsOpen = [];                            // (var: faceFor, above, may ask first)
  function watchPlayout() {
    if (!navigator.locks || !navigator.locks.query) return Promise.resolve();
    return navigator.locks.query().then(q => {
      const held = (q.held || []).map(l => l.name), now = ['soundboard', 'playout'].filter(w => held.includes('playout-streamdeck:' + w));
      const open = now.length > 0;
      if (open === playoutOpen && now.join() === playoutsOpen.join()) return;
      playoutOpen = open; playoutsOpen = now;
      if (device) (activeLayout(modelKey) || []).forEach((a, i) => { if (a === 'deck_to_playout') scheduleRedrawKey(i); });
    }).catch(() => {});
  }
  function autoAttach() {
    findDeck();
    DeckHID.hid().addEventListener('connect', ev => { if (DeckHID.isDeck(ev.device)) { findDeck(); findStrip(); } });
    DeckHID.hid().addEventListener('disconnect', onHidDisconnect);
    let was = DeckHID.claims();
    DeckHID.onClaims(() => {
      const now = DeckHID.claims(), back = Object.keys(was).some(id => (was[id] === 'playout' || was[id] === 'soundboard') && now[id] == null);   // (not when set aside there: Disconnect)
      was = now;
      if (strip && DeckHID.ownerOf(strip.deck.id) !== 'timer') dropStrip(true);
      findStrip();
      if (deck && DeckHID.ownerOf(deck.id) !== 'timer') return letGo();
      if (back && !device) localStorage.removeItem(AUTOCONNECT_KEY);   // given back (Give to the timer): a deliberate hand-over
      findDeck();
    });
    watchPlayout();
    // every second on a worker's tick: a hidden tab's own timers slow to once a second, then once a minute
    try { const w = new Worker(URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},1000)'], { type: 'text/javascript' }))); w.onmessage = watchPlayout; }
    catch (_) { setInterval(watchPlayout, 1000); }
  }

  // ─── Virtual deck (phone remote, see remote-control.js) ──────────────────
  // A phone can show a deck model's layout (the XL's) and press its keys. Keys run the same
  // actions as on a real deck, chosen by the operator's layout: a phone only sends an index.
  // Not from a phone: 'Remote' opens a window here, which needs a click on this computer, and
  // 'Type message' opens the on-screen box here (the phone shows its own box instead).
  const PHONE_NO_PRESS = new Set(['toggle_presenter', 'custom_msg', 'deck_to_playout', 'empty']);
  const changeListeners = [];
  function notifyChange() { changeListeners.forEach(fn => { try { fn(); } catch (_) { /* ignore */ } }); }

  // The pop-up virtual deck (deck.html, from the editor's Use as virtual deck…) asks with {editing}: while
  // the editor is open, its keys are the editor's unsaved settings (layout, labels, presets, messages), so
  // they can be tried before Save; it swaps them in for the call (everything that reads them is synchronous)
  const editorShown = () => { const el = document.getElementById('deck-editor'); return !!el && getComputedStyle(el).display !== 'none'; };
  function withEditing(opts, fn) {
    if (!(opts && opts.editing && editorShown())) return fn();
    const L = layouts, O = keyOverrides;
    layouts = editorLayouts; keyOverrides = editorOverrides;
    try { return fn(); } finally { layouts = L; keyOverrides = O; }
  }
  const LOCAL_NO_PRESS = new Set(['toggle_presenter', 'deck_to_playout', 'empty']);   // the pop-up: Type message works (it's this computer)

  window.StreamDeck = {
    strip: () => strip && { id: strip.deck.id, mode: strip.mode, text: stripText().text, keys: strip.deck.keys },   // (tests)
    model: m => MODELS[m],
    editing: () => editorShown(),
    // Every key's face, with `a` (its action) and `press` (whether pressing does anything); opts {editing, local}
    faces(m = 'xl', opts) { return withEditing(opts, () => this._faces(m, opts)); },
    _faces(m, opts) {
      const model = MODELS[m], layout = activeLayout(m) || [];
      if (!model) return [];
      return Array.from({ length: model.keyCount }, (_, i) => {
        const a = layout[i] || 'empty', act = ACTIONS[a] || ACTIONS.empty;
        const f = faceFor(m, i, a);
        f.a = a;
        f.press = picking || a === 'custom_msg' || (!!act.cmd && !(opts && opts.local ? LOCAL_NO_PRESS : PHONE_NO_PRESS).has(a));   // (picking a preset: any key, to cancel)
        return f;
      });
    },
    press(index, m = 'xl', opts) {
      return withEditing(opts, () => {
        if (picking) { pickPress(index, m); return true; }
        const a = (activeLayout(m) || [])[index], act = ACTIONS[a];
        if (!act || !act.cmd || (opts && opts.local ? LOCAL_NO_PRESS : PHONE_NO_PRESS).has(a)) return false;
        act.cmd(index, m);
        return true;
      });
    },
    onChange(fn) { changeListeners.push(fn); },
    get brightness() { return brightness; },   // the backlight %, for the phone's virtual deck
  };

  // Run after DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
