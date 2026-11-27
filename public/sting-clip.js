/*!
 * sting-clip.js
 * Clips of walk-up stings (a trial with the stings: TimerFeatures.stings): the part of a track to
 * play, with fades, without cutting the file. A sting (or a library entry) may carry
 *   start, end    seconds into the source (end missing = to its end)
 *   fadeIn, fadeOut   milliseconds
 *   fadeDb            true: the fades even in dB (0 to −60 dB, then silence: smooth); absent: a straight
 *                     line in volume, as every clip made before 13 Nov 2026 (the editor's Linear fades)
 *   loop          {from, to, plays, at?}: a region (s into the source, anywhere in it) that plays
 *                 `plays` times where it is (plays − 1 copies straight after it), to make a short
 *                 sting longer; moved (at: s into the source), `plays` copies go in at `at` and the
 *                 region itself stays where it was (heard once, if it's inside the part). Built when
 *                 the clip is loaded into memory, so it has limits (LIMITS): the last play starts
 *                 within the first 90 s (it may end up to a loop later), the clip is 3 minutes at
 *                 most and the track 10 minutes. Anything longer: Save as WAV, a file of its own.
 * Shared by the timer (sting-player.js plays clips from memory), the run sheet editor (Trim…) and
 * the sting library page (stings.html).
 *
 * window.StingClip:
 *   region(s)          {start, end, fadeIn, fadeOut, loop?} if s is a clip, else null
 *   cleanLoop(l)       a valid loop {from, to, plays, at?} or null
 *   plan(s, dur)       {segs: [[from, to] …] (pieces of the source in playing order), loop: {inAt,
 *                      copies, len} | null, outside?} or null (the length isn't known)
 *   length(s, dur)     how long it plays (seconds), given the source's length if known
 *   loopCheck(s, dur)  {ok, why}: whether the timer can build it in memory (why: what's wrong, or a
 *                      note such as a loop outside the part)
 *   LIMITS             {loopMin, plays, lead, memory, download, source} (s, plays)
 *   decode(src)        a URL or Blob → AudioBuffer (the whole source)
 *   render(buf, s)     the clip as its own AudioBuffer, loop and fades included
 *   wav(buf)           an AudioBuffer → a 16-bit WAV Blob
 *   playable(file)     → Promise<File>: an AIFF as WAV (Chrome and Edge can't play or decode AIFF), samples
 *                      untouched; any other file as it is. Called as a file is chosen, never on a listing
 *   play(buf, {loop, offset})  plays an AudioBuffer (loop: over and over until stopped; offset: from that many seconds in) → {stop(), ended: Promise, time(), loop(on)}
 *                      (loop(on): over and over from now on, or to its end and stopped; playout's 🔂 Repeat)
 *   preview(src, s)    decode, render and play (the stock dialog's ▶) → {stop()}
 *   open({src, name, region, media, original, hideOriginal, saveLabel, level})  the clip editor: waveform (whole track + zoomed on the
 *                      selection), start/end handles, fades, a loop, loudness and trim, play (levelled: to level.target,
 *                      LUFS or null = not levelled, when given), Save as WAV →
 *                      Promise<{name, start, end, fadeIn, fadeOut, loop, lufs, volume, hideOriginal} | null>;
 *   editing()          the clip editor open in this page, to drive from elsewhere (a Stream Deck: playout-deck.js), or null:
 *                      {name(), state() → {ready, playing, start, end, step, active, video}, act(name)}; act takes
 *                      part, first, last, lead, playon, stop, toggle (▶ the part or ■), markin, markout, start-, start+,
 *                      end-, end+ (by the step), step (0.01 → 0.1 → 1 s), save, cancel
 *   onEdit(fn)         fn() as an editor opens or closes → off()
 *   loudness(buf)      integrated loudness (LUFS, BS.1770) or null (silence)
 *   gainFor(s, target) what a sting with {lufs, volume} plays at: down to the target, never up (target null: its trim only)
 *   target()           the show's level (Level this show…, localStorage SHOW_KEY) or the house level (TARGET_KEY, −23)
 *   toneBuffer(lufs)   a second of 1 kHz reading lufs: the line-up tone original (a stock sting's name) adds the
 *                      choice to hide it from + sting while this clip exists (hideOriginal: a better edit)
 * MIT Licensed
 */
var StingClip = (function () {
  'use strict';

  // A context per output (audio-out.js): the page's own, unless a role is given (a playout computer's
  // cues: 'show' or a cue's own output; its previews and editing: the page's, 'preview')
  const ctxs = {};
  const audio = role => {
    const k = role || '';
    if (ctxs[k]) return ctxs[k];
    const ctx = ctxs[k] = new (window.AudioContext || window.webkitAudioContext)();
    if (window.AudioOut) AudioOut.attach(ctx, role);
    return ctx;
  };
  const outOk = role => !window.AudioOut || AudioOut.ok(role) || (AudioOut.warn(role), false);
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  const r2 = t => Math.round(t * 100) / 100;
  const clock = t => { t = Math.max(0, Math.round(t)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };

  // A loop is built in memory as the clip loads: these keep it from taking gigabytes
  const LIMITS = {
    loopMin: 0.1,     // s: the shortest region that loops
    plays: 99,
    lead: 90,         // s: the last play starts by then (it may end up to a loop later)
    memory: 180,      // s: the whole clip, with a loop (sting-player.js plays clips up to this from memory)
    download: 600,    // s: Save as WAV
    source: 600,      // s: a track longer than this isn't decoded whole by the timer, so can't loop
  };
  const SEAM = 0.01;  // s: the crossfade where a copy joins (no click)

  function cleanLoop(l) {
    if (!l || typeof l !== 'object') return null;
    const from = num(l.from), to = num(l.to), plays = num(l.plays), at = num(l.at);
    if (from == null || to == null || from < 0 || to - from < LIMITS.loopMin - 1e-6 || to > 86400) return null;
    if (plays == null || plays !== Math.round(plays) || plays < 2 || plays > LIMITS.plays) return null;
    const o = { from, to, plays };
    if (at != null && at >= 0 && at <= 86400) o.at = at;
    return o;
  }
  // Fade curves (the owner, 13 Nov 2026): t from 0 to 1 through the fade → its gain. db: even in dB, 0 to
  // −60 dB and then silence, which sounds steady; else a straight line in volume (clips made before, and
  // ticked Linear fades), which sounds as if little happens until the end. Live fades (Fade out, Esc, the
  // deck) are always even in dB.
  const curveOut = (t, db) => (t >= 1 ? 0 : t <= 0 ? 1 : db ? Math.pow(10, -3 * t) : 1 - t);
  const curveIn = (t, db) => (t <= 0 ? 0 : t >= 1 ? 1 : db ? Math.pow(10, -3 * (1 - t)) : t);
  function region(s) {
    if (!s) return null;
    const r = { start: num(s.start), end: num(s.end), fadeIn: num(s.fadeIn) || 0, fadeOut: num(s.fadeOut) || 0 }, lp = cleanLoop(s.loop);
    if (lp) r.loop = lp;
    if (s.fadeDb === true && (r.fadeIn || r.fadeOut)) r.fadeDb = true;
    return r.start != null || r.end != null || r.fadeIn || r.fadeOut || lp ? r : null;
  }
  function plan(s, dur) {
    const r = region(s), a = (r && r.start) || 0, b = r && r.end != null ? r.end : dur;
    if (b == null) return null;
    const lp = r && r.loop;
    if (!lp) return { segs: [[a, b]], loop: null };
    const moved = lp.at != null, at = moved ? lp.at : lp.to, copies = moved ? lp.plays : lp.plays - 1;
    if (at < a - 1e-6 || at > b + 1e-6) return { segs: [[a, b]], loop: null, outside: true };
    const segs = [];
    if (at > a) segs.push([a, at]);
    for (let i = 0; i < copies; i++) segs.push([lp.from, lp.to]);
    if (b > at) segs.push([at, b]);
    return { segs, loop: { inAt: Math.max(0, at - a), copies, len: lp.to - lp.from } };
  }
  function length(s, dur) {
    if (!region(s)) return dur != null ? dur : null;
    const p = plan(s, dur);
    return p ? p.segs.reduce((t, g) => t + Math.max(0, g[1] - g[0]), 0) : null;
  }
  function loopCheck(s, dur) {
    const p = plan(s, dur);
    if (!p || (!p.loop && !p.outside)) return { ok: true, why: '' };
    if (p.outside) return { ok: true, why: 'The loop goes in outside the part, so it isn’t heard: drag its ⟲ tab into the part, or Put back.' };
    const last = p.loop.inAt + (p.loop.copies - 1) * p.loop.len, len = length(s, dur);
    if (dur > LIMITS.source) return { ok: false, why: 'This track is over ' + clock(LIMITS.source) + ', too long for the timer to loop.' };
    if (last > LIMITS.lead + 1e-6) return { ok: false, why: 'Too long to keep as a clip: the last play would start at ' + clock(last) + ' (by ' + clock(LIMITS.lead) + ' at most).' };
    if (len > LIMITS.memory + 1e-6) return { ok: false, why: 'Too long to keep as a clip: ' + clock(len) + ' (' + clock(LIMITS.memory) + ' at most with a loop).' };
    return { ok: true, why: '' };
  }

  async function decode(src) {
    const data = src instanceof Blob ? await src.arrayBuffer() : await (await fetch(src)).arrayBuffer();
    return await new Promise((res, rej) => { const p = audio().decodeAudioData(data, res, rej); if (p && p.then) p.then(res, rej); });
  }

  // win: [from, to] in s of the clip as it plays: only that much made (the editor's First / Last 2 s of a long part)
  function render(buf, s, win) {
    const r = region(s) || { fadeIn: 0, fadeOut: 0 }, sr = buf.sampleRate, n = buf.length;
    let segs = plan(s, buf.duration).segs.map(g => {
      const a = Math.max(0, Math.min(n, Math.round(g[0] * sr)));
      return [a, Math.max(a, Math.min(n, Math.round(g[1] * sr)))];
    }).filter(g => g[1] > g[0]);
    if (!segs.length) { const a = Math.max(0, Math.min(n - 1, Math.round((r.start || 0) * sr))); segs = [[a, a + 1]]; }
    const total = segs.reduce((t, g) => t + g[1] - g[0], 0), xf = Math.round(SEAM * sr);
    const W0 = win ? Math.max(0, Math.min(total - 1, Math.round(win[0] * sr))) : 0, W1 = win ? Math.max(W0 + 1, Math.min(total, Math.round(win[1] * sr))) : total;
    const out = audio().createBuffer(buf.numberOfChannels, W1 - W0, sr);
    const fi = Math.min(total, Math.round(r.fadeIn / 1000 * sr)), fo = Math.min(total, Math.round(r.fadeOut / 1000 * sr));
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const src = buf.getChannelData(c), to = out.getChannelData(c);
      let o = 0;                                     // (o, k: samples of the whole clip; to[] holds W0…W1 of it)
      segs.forEach((g, i) => {
        const len = g[1] - g[0], a = Math.max(o, W0), b = Math.min(o + len, W1);
        if (b > a) {
          to.set(src.subarray(g[0] + a - o, g[0] + b - o), a - W0);
          const prev = i ? segs[i - 1][1] : g[0];
          if (prev !== g[0]) {                       // a join: cross from what followed the last piece into this one
            const m = Math.min(xf, len);
            for (let j = Math.max(0, a - o); j < Math.min(m, b - o); j++) { const w = j / m, k = o + j - W0; to[k] = to[k] * w + (src[prev + j] || 0) * (1 - w); }
          }
        }
        o += len;
      });
      for (let k = W0; k < Math.min(fi, W1); k++) to[k - W0] *= curveIn(k / fi, r.fadeDb);
      for (let k = Math.max(W0, total - fo); k < W1; k++) to[k - W0] *= curveOut(1 - (total - 1 - k) / fo, r.fadeDb);
    }
    return out;
  }

  // One pass of a region, ready to loop seamlessly: its start crossfaded from what follows its end,
  // as render() joins copies (the editor's Preview loop)
  function loopPass(buf, from, to) {
    const sr = buf.sampleRate, n = buf.length, a = Math.max(0, Math.min(n - 1, Math.round(from * sr))), b = Math.max(a + 1, Math.min(n, Math.round(to * sr)));
    const out = audio().createBuffer(buf.numberOfChannels, b - a, sr), xf = Math.min(Math.round(SEAM * sr), b - a);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const src = buf.getChannelData(c), o = out.getChannelData(c);
      o.set(src.subarray(a, b));
      for (let j = 0; j < xf; j++) { const w = j / xf; o[j] = o[j] * w + (src[b + j] || 0) * (1 - w); }
    }
    return out;
  }

  // ─── Loudness (ITU-R BS.1770-4 / EBU R128) and levelling ──────────────────
  // A clip (or whole track) carries lufs: its integrated loudness as it plays (part, loop and fades),
  // measured when it's saved or when the show is levelled, and volume: a trim by ear (0–1, default 1).
  // It plays at volume × the gain that brings it down to the target, never up: the show's level (the
  // quietest sting on the run sheet, from Level this show…) if there is one, else the house level
  // (default −23 LUFS). Turning down only, so no clipping, and streamed and video stings (whose
  // element volume stops at 1) level the same way. The line-up tone is a 1 kHz sine at the target.
  const LEVEL = { house: -23, min: -40, max: -6 };
  const TARGET_KEY = 'sting_target', SHOW_KEY = 'sting_show_level';
  function kWeighting(sr) {                      // BS.1770's two biquads, for any sample rate (as libebur128)
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / sr);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416), a0 = 1 + K / Q + K * K;
    const pre = { b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0], a: [2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / sr);
    const d = 1 + K / Q + K * K;
    const rlb = { b: [1, -2, 1], a: [2 * (K * K - 1) / d, (1 - K / Q + K * K) / d] };
    return [pre, rlb];
  }
  // Integrated loudness in LUFS (gated: −70 absolute, −10 relative), or null for silence. Mono counts as
  // dual mono (it plays on both speakers); under 400 ms, the whole of it as one block.
  function loudness(buf) {
    const sr = buf.sampleRate, n = buf.length, C = buf.numberOfChannels;
    const W = C === 1 ? [2] : C === 6 ? [1, 1, 1, 0, 1.41, 1.41] : new Array(C).fill(1);
    const hop = Math.max(1, Math.round(sr / 10)), segs = Math.ceil(n / hop), sq = new Float64Array(segs);
    const [pre, rlb] = kWeighting(sr);
    for (let c = 0; c < C; c++) {
      if (!W[c]) continue;
      const x = buf.getChannelData(c);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;   // the two biquads' states
      for (let i = 0; i < n; i++) {
        const v = x[i];
        const y = pre.b[0] * v + pre.b[1] * x1 + pre.b[2] * x2 - pre.a[0] * y1 - pre.a[1] * y2;
        x2 = x1; x1 = v;
        const z = y - 2 * y1 + y2 - rlb.a[0] * z1 - rlb.a[1] * z2;
        y2 = y1; y1 = y; z2 = z1; z1 = z;
        sq[(i / hop) | 0] += W[c] * z * z;
      }
    }
    const L = p => -0.691 + 10 * Math.log10(p);
    const powers = [];
    if (n < 4 * hop) { let t = 0; for (let i = 0; i < segs; i++) t += sq[i]; powers.push(t / n); }
    else for (let j = 0; j + 4 <= Math.floor(n / hop); j++) powers.push((sq[j] + sq[j + 1] + sq[j + 2] + sq[j + 3]) / (4 * hop));
    const loud = powers.filter(p => p > 0 && L(p) > -70);
    if (!loud.length) return null;
    const rel = L(loud.reduce((a, p) => a + p, 0) / loud.length) - 10;
    const kept = loud.filter(p => L(p) > rel);
    return Math.round(L(kept.reduce((a, p) => a + p, 0) / kept.length) * 10) / 10;
  }
  const readLs = k => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const inRange = v => typeof v === 'number' && isFinite(v) && v >= LEVEL.min && v <= LEVEL.max;
  function houseLevel() { const v = Number(readLs(TARGET_KEY)); return readLs(TARGET_KEY) != null && inRange(v) ? v : LEVEL.house; }
  function showLevel() { try { const j = JSON.parse(readLs(SHOW_KEY) || 'null'); return j && inRange(j.lufs) ? j : null; } catch (_) { return null; } }
  function target() { const sh = showLevel(); return sh ? sh.lufs : houseLevel(); }
  const trim = s => { const v = num(s && s.volume); return v != null && v > 0 && v <= 1 ? v : 1; };
  // What a sting plays at: its trim, and down to the target when its loudness is known
  function gainFor(s, tgt) {
    const l = num(s && s.lufs), t = tgt === undefined ? target() : tgt;
    return trim(s) * (l != null && t != null ? Math.min(1, Math.pow(10, (t - l) / 20)) : 1);
  }
  // The line-up tone: a second of 1 kHz (whole cycles, so it loops cleanly) in both channels, scaled by
  // this meter so it reads exactly lufs
  function toneBuffer(lufs) {
    const sr = audio().sampleRate, b = audio().createBuffer(2, sr, sr), d = b.getChannelData(0);
    for (let i = 0; i < sr; i++) d[i] = Math.sin(2 * Math.PI * 1000 * i / sr);
    b.getChannelData(1).set(d);
    const a = Math.pow(10, (lufs - loudness(b)) / 20);
    for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < sr; i++) x[i] *= a; }
    return b;
  }

  function wav(buf) {
    const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate, bytes = n * ch * 2;
    const v = new DataView(new ArrayBuffer(44 + bytes)), str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, bytes, true);
    const d = []; for (let c = 0; c < ch; c++) d.push(buf.getChannelData(c));
    for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < ch; c++, o += 2) { const x = Math.max(-1, Math.min(1, d[c][i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
    return new Blob([v], { type: 'audio/wav' });
  }

  // AIFF (Logic's and Pro Tools' format; Safari plays it, Chrome and Edge neither play nor decode it) as a
  // WAV with the same samples: big-endian PCM (AIFF, AIFF-C 'NONE'/'twos') byte-swapped, 'sowt' as it is,
  // 8-bit made unsigned, 'fl32'/'fl64' as 32-bit float. Other AIFF-C compressions are refused. Anything
  // that isn't AIFF (read from its first 12 bytes, whatever its name) comes back untouched.
  async function playable(file) {
    if (!file || file.size < 12) return file;
    const tag = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    const head = new DataView(await file.slice(0, 12).arrayBuffer());
    if (tag(head, 0) !== 'FORM' || !/^AIF[FC]$/.test(tag(head, 8))) return file;
    const src = await file.arrayBuffer(), v = new DataView(src), aifc = tag(v, 8) === 'AIFC';
    let comm = -1, ssnd = -1, ssndEnd = 0;
    for (let o = 12; o + 8 <= v.byteLength;) {
      const id = tag(v, o), size = v.getUint32(o + 4);
      if (id === 'COMM') comm = o + 8;
      else if (id === 'SSND') { ssnd = o + 8; ssndEnd = Math.min(v.byteLength, o + 8 + size); }
      o += 8 + size + (size & 1);
    }
    const bad = why => new Error('“' + file.name + '” can’t be used: ' + why + '.');
    if (comm < 0 || ssnd < 0) throw bad('it has no sound in it');
    const ch = v.getUint16(comm), bits = v.getUint16(comm + 6);
    const exp = v.getUint16(comm + 8) & 0x7fff, rate = Math.round((v.getUint32(comm + 10) * 2 ** -31 + v.getUint32(comm + 14) * 2 ** -63) * 2 ** (exp - 16383));   // (80-bit extended)
    const kind = aifc ? tag(v, comm + 18) : 'NONE';
    const float = /^(fl32|FL32|fl64|FL64)$/.test(kind);
    if (!/^(NONE|twos|sowt)$/.test(kind) && !float) throw bad('its compression (“' + kind.trim() + '”) isn’t supported; export it as WAV or uncompressed AIFF');
    if (!ch || !rate || (!float && (bits < 1 || bits > 32))) throw bad('it isn’t an audio file this page can read');
    const inBytes = float ? (/64/.test(kind) ? 8 : 4) : Math.ceil(bits / 8), outBytes = float ? 4 : inBytes;
    const at = ssnd + 8 + v.getUint32(ssnd);           // (SSND: offset, block size, then the samples)
    const frames = Math.min(v.getUint32(comm + 2), Math.floor((ssndEnd - at) / (inBytes * ch)));
    if (!(frames > 0)) throw bad('it has no sound in it');
    const n = frames * ch, bytes = n * outBytes;
    const out = new ArrayBuffer(44 + bytes), w = new DataView(out), str = (o, t) => { for (let i = 0; i < t.length; i++) w.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); w.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
    w.setUint32(16, 16, true); w.setUint16(20, float ? 3 : 1, true); w.setUint16(22, ch, true); w.setUint32(24, rate, true);
    w.setUint32(28, rate * ch * outBytes, true); w.setUint16(32, ch * outBytes, true); w.setUint16(34, outBytes * 8, true);
    str(36, 'data'); w.setUint32(40, bytes, true);
    const s = new Uint8Array(src, at, n * inBytes), d = new Uint8Array(out, 44);
    if (float && inBytes === 8) for (let i = 0; i < n; i++) w.setFloat32(44 + i * 4, v.getFloat64(at + i * 8), true);
    else if (kind === 'sowt') d.set(s);
    else for (let i = 0, o = 0; i < n; i++, o += inBytes) for (let b = 0; b < inBytes; b++) d[o + b] = s[o + inBytes - 1 - b];
    if (!float && inBytes === 1) for (let i = 0; i < n; i++) d[i] ^= 0x80;   // (WAV's 8-bit is unsigned)
    return new File([out], file.name.replace(/\.[^.]+$/, '') + '.wav', { type: 'audio/wav', lastModified: file.lastModified });
  }

  function play(buf, opts) {
    const role = opts && opts.role, c = audio(role);
    let loop = !!(opts && opts.loop), looped = loop;   // (looped: it has gone round, so time() counts within a pass)
    if (!outOk(role)) return { gain: c.createGain(), ended: Promise.resolve(), duration: buf.duration, refused: true, time: () => 0, stop() {}, fade() {}, loop() {} };   // (its output isn't there)
    if (c.state === 'suspended') c.resume().catch(() => {});
    const gain = c.createGain(), node = c.createBufferSource();
    node.buffer = buf; node.loop = loop; node.connect(gain); gain.connect(c.destination);
    let done;
    const ended = new Promise(r => { done = r; });
    node.onended = () => { try { node.disconnect(); gain.disconnect(); } catch (_) { /* gone */ } done(); };
    const off = !loop && opts && opts.offset > 0 ? Math.min(opts.offset, buf.duration) : 0;   // (s into it: joining partway)
    const t0 = c.currentTime - off;
    node.start(0, off);
    return {
      gain, ended, duration: buf.duration,
      time: () => (looped ? (c.currentTime - t0) % buf.duration : Math.min(buf.duration, c.currentTime - t0)),
      stop(at) { try { node.stop(at); } catch (_) { /* stopped */ } },
      loop(on) { loop = node.loop = !!on; if (loop) looped = true; },
      fade(ms) {                                       // fades out from here (even in dB, to −60 dB), then stops
        const now = c.currentTime, end = now + ms / 1000, v = gain.gain.value;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(v, now);
        if (v > 1e-6) gain.gain.exponentialRampToValueAtTime(v / 1000, end);
        try { node.stop(v > 1e-6 ? end : now); } catch (_) { /* stopped */ }
      },
    };
  }

  function preview(src, s) {
    if (!outOk()) return { refused: true, stop() {} };
    let v = null, stopped = false;
    decode(src).then(buf => { if (!stopped) v = play(render(buf, s)); }).catch(() => {
      if (stopped) return;
      const el = new Audio(src instanceof Blob ? URL.createObjectURL(src) : src);   // (a server that won't let it be decoded: the whole track)
      (window.AudioOut ? AudioOut.media(el) : Promise.resolve()).then(() => { if (!stopped) el.play().catch(() => {}); });
      v = { stop: () => el.pause() };
    });
    return { stop() { stopped = true; if (v) v.stop(); } };
  }

  // ─── The clip editor ──────────────────────────────────────────────────────
  const CSS = `
.sc-wrap { position: fixed; inset: 0; z-index: 2147482000; background: rgba(0,0,0,.65); display: flex; overflow: auto; }
/* centred, but never taller than the window (a docked run sheet editor is short): it scrolls inside, the buttons stay at its foot */
.sc-box { margin: auto; max-height: calc(100vh - 1rem); overflow-y: auto; width: min(60rem, 94vw); box-sizing: border-box; background: #151515; border: 1px solid #333; border-radius: 0.6rem; padding: 1rem 1.2rem; color: #ddd;
  font: 0.95rem/1.4 "Helvetica Neue", Arial, sans-serif; box-shadow: 0 0.6rem 2rem rgba(0,0,0,.6); }
.sc-head { display: flex; align-items: baseline; gap: 0.6rem; margin-bottom: 0.6rem; }
.sc-head b { color: #fff; font-size: 1.05rem; }
.sc-head .sc-src { color: #888; font-size: 0.85rem; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-box canvas { display: block; width: 100%; background: #0a0a0a; border: 1px solid #2a2a2a; border-radius: 0.3rem; cursor: crosshair; }
.sc-over { height: min(4.2rem, 9vh); margin-bottom: 0.4rem; }
.sc-zoom { height: min(8rem, 17vh); }
.sc-zrow { display: flex; gap: 0.5rem; align-items: stretch; }
.sc-zrow .sc-zoom { flex: 1; min-width: 0; }
.sc-vid { height: min(8rem, 17vh); aspect-ratio: 16 / 9; background: #000; border: 1px solid #2a2a2a; border-radius: 0.3rem; object-fit: contain; flex: none; }
.sc-zcap { display: flex; gap: 0.6rem; align-items: center; color: #888; font-size: 0.8rem; margin: 0.1rem 0 0.2rem; min-height: 1.5rem; }
.sc-box .sc-zcap button { padding: 0.05rem 0.5rem; font-size: 0.8rem; }
.sc-box canvas.sc-grab { cursor: ew-resize; }
.sc-box canvas.sc-move { cursor: grab; }
.sc-row input.sc-ms::-webkit-inner-spin-button { opacity: 1; }
.sc-hint { color: #777; font-size: 0.8rem; margin: 0.3rem 0 0.6rem; }
.sc-row { display: flex; flex-wrap: wrap; gap: 0.6rem 1.2rem; align-items: center; margin: 0.5rem 0; }
.sc-punch { display: inline-flex; gap: 0.4rem; }   /* Mark start / Mark end: a pair, lit while it plays */
.sc-punch button:not(:disabled) { border-color: #c0508e; }
.sc-row label { color: #aaa; display: inline-flex; gap: 0.4rem; align-items: center; }
.sc-row input { font: inherit; width: 6.5rem; padding: 0.25rem 0.4rem; background: #1a1a1a; color: #eee; border: 1px solid #333; border-radius: 0.3rem; font-variant-numeric: tabular-nums; }
.sc-row input.sc-ms { width: 4.5rem; }
.sc-row label.sc-lin { color: #aaa; }
.sc-row label.sc-lin input { width: auto; margin: 0 0.3em 0 0; vertical-align: middle; }
.sc-row input.sc-name { width: 18rem; }
.sc-row input.sc-on { border-color: #4aa8ff; }
.sc-row input[type=checkbox] { width: auto; }
.sc-looprow { border-left: 3px solid #ff9a3c; padding-left: 0.6rem; }
.sc-looprow .sc-ltag { color: #ff9a3c; font-weight: bold; }
.sc-looprow input.sc-on { border-color: #ff9a3c; }
.sc-lnote { color: #c9a27a; font-size: 0.85rem; min-height: 1.2em; padding-left: 0.85rem; }
.sc-lnote .sc-lwarn { color: #e0b030; }
.sc-len { color: #fff; font-variant-numeric: tabular-nums; }
.sc-loud { color: #9fd8ff; font-variant-numeric: tabular-nums; }
.sc-box button { font: inherit; color: #ddd; background: #222; border: 1px solid #444; border-radius: 0.35rem; padding: 0.35rem 0.8rem; cursor: pointer; }
.sc-box button:hover { background: #2c2c2c; }
.sc-box button:disabled { opacity: .45; cursor: default; }
.sc-box button.sc-primary { background: #0b3d5c; border-color: #2a6a9a; color: #fff; }
.sc-btns { display: flex; gap: 0.6rem; justify-content: flex-end; margin: 0.8rem -1.2rem -1rem; padding: 0.6rem 1.2rem 1rem;
  position: sticky; bottom: -1rem; background: #151515; border-top: 1px solid #262626; }
@media (max-height: 640px) { .sc-hint { display: none; } .sc-box { padding-top: 0.6rem; } .sc-row { margin: 0.3rem 0; } }
.sc-btns .sc-grow { flex: 1; }
.sc-msg { color: #e0b030; min-height: 1.2em; }
.sc-box [hidden] { display: none !important; }`;

  const fmt = t => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2); };
  const parse = text => {
    const p = String(text || '').trim().split(':');
    if (!p.length || p.length > 3 || p.some(x => x === '' || !isFinite(Number(x)))) return null;
    return p.reduce((a, x) => a * 60 + Number(x), 0);
  };
  // A window of an AudioBuffer (t0–t1 s) as its own buffer
  function slice(b, t0, t1) {
    const sr = b.sampleRate, a = Math.max(0, Math.min(b.length - 1, Math.round(t0 * sr))), z = Math.max(a + 1, Math.min(b.length, Math.round(t1 * sr)));
    const o = audio().createBuffer(b.numberOfChannels, z - a, sr);
    for (let c = 0; c < b.numberOfChannels; c++) o.getChannelData(c).set(b.getChannelData(c).subarray(a, z));
    return o;
  }
  // Where in the source a moment of the clip comes from (segs: plan().segs)
  function sourceAt(t, segs) {
    let acc = 0;
    for (const g of segs) { const l = g[1] - g[0]; if (t <= acc + l + 1e-9) return g[0] + Math.max(0, t - acc); acc += l; }
    return segs.length ? segs[segs.length - 1][1] : 0;
  }

  // The editor open now (one at a time: it's modal), for a Stream Deck to drive (editing(), onEdit(fn))
  let editor = null;
  const editWatch = new Set();
  const editChanged = () => { for (const fn of editWatch) try { fn(); } catch (_) { /* one listener's trouble */ } };
  function open(opts) {
    return new Promise(resolve => {
      if (!document.getElementById('sc-css')) { const st = document.createElement('style'); st.id = 'sc-css'; st.textContent = CSS; document.head.appendChild(st); }
      const canLoop = opts.media !== 'video';         // loops and WAV files: audio only (a video would lose its picture)
      const wrap = document.createElement('div');
      wrap.className = 'sc-wrap';
      wrap.innerHTML = `<div class="sc-box" role="dialog" aria-modal="true">
        <div class="sc-head"><b>Choose the part to play</b><span class="sc-src"></span></div>
        <canvas class="sc-over" title="The whole track: drag across it to choose a part, or drag a start/end line${canLoop ? '; Shift+drag marks a loop' : ''}"></canvas>
        <div class="sc-zcap"><span class="sc-zlabel"></span><button class="sc-zall" hidden>Show the whole part</button></div>
        <div class="sc-zrow"><canvas class="sc-zoom" title="Close up: drag the start or end line"></canvas><video class="sc-vid" muted playsinline preload="auto" hidden title="The picture: as the part plays, else the frame at the edge you're working on"></video></div>
        <div class="sc-hint">Drag across the whole track to choose a part; drag a white line (the pointer becomes ↔) to move that edge.${canLoop ? ' Shift+drag marks a loop (orange); drag its ⟲ tab to put the repeats somewhere else.' : ''} ← → move the selected edge (Shift: 1 s, Alt: 0.01 s); ↑ ↓ in a time or fade box step it · Space plays · I / O mark the start / end as it plays · Enter saves · Esc cancels</div>
        <div class="sc-row">
          <label>Start <input class="sc-t" data-k="start" spellcheck="false" title="↑ ↓: 0.01 s (Shift: 0.1 s)"></label>
          <label>End <input class="sc-t" data-k="end" spellcheck="false" title="↑ ↓: 0.01 s (Shift: 0.1 s)"></label>
          <span>Plays for <span class="sc-len"></span></span>
          <label>Fade in <input class="sc-ms" data-k="fadeIn" type="number" min="0" step="10" title="↑ ↓ or the arrows: 10 ms (Shift: 100 ms)"> ms</label>
          <label>Fade out <input class="sc-ms" data-k="fadeOut" type="number" min="0" step="10" title="↑ ↓ or the arrows: 10 ms (Shift: 100 ms)"> ms</label>
          <label class="sc-lin" title="Ticked: the fades are a straight line in volume (as clips made before 13 Nov 2026), which sounds as if little happens until the end. Unticked: even in dB, which sounds smooth"><input type="checkbox" class="sc-linear"> Linear fades</label>
        </div>
        <div class="sc-row sc-levelrow">
          <span>Loudness <span class="sc-loud">…</span></span>
          <label>Trim <input class="sc-ms" data-k="trimdb" type="number" max="0" step="0.5" title="Turn it down by ear, in dB (↑ ↓ 0.5 dB, Shift 3 dB). It's levelled to the show anyway"> dB</label>
        </div>
        <div class="sc-row sc-looprow" hidden>
          <span class="sc-ltag">⟲ Loop</span>
          <label>From <input class="sc-t" data-k="lfrom" spellcheck="false" title="↑ ↓: 0.01 s (Shift: 0.1 s)"></label>
          <label>To <input class="sc-t" data-k="lto" spellcheck="false" title="↑ ↓: 0.01 s (Shift: 0.1 s)"></label>
          <label>Plays <input class="sc-ms" data-k="plays" type="number" min="2" max="${LIMITS.plays}" step="1" title="How many times it plays where it is (moved: how many copies go in)"></label>
          <label>Goes in at <input class="sc-t" data-k="at" spellcheck="false" placeholder="in place" title="Where the repeats go in: empty = straight after the loop (in place)"></label>
          <button class="sc-lback" title="The repeats go back straight after the loop">Put back</button>
          <button class="sc-lprev" title="Play the loop over and over, to hear it while you move its edges (it starts again when you let go of one)">▶ Preview loop</button>
          <button class="sc-lplay" title="From 2 s before the repeats to 2 s after them: hear the joins">▶ Around the loop</button>
          <button class="sc-lremove">Remove loop</button>
        </div>
        <div class="sc-lnote"></div>
        <div class="sc-row">
          <button class="sc-play">▶ Play the part</button><button class="sc-first" title="Its first 2 seconds, with the fade in">▶ First 2 s</button><button class="sc-last" title="The 2 seconds before the fade out begins, then the fade (or just the last 2 seconds)">▶ Last 2 s</button><button class="sc-lead" title="From 2 seconds before the start: hear the lead-in">▶ From 2 s before</button><button class="sc-playon" title="From 2 seconds before the start straight on to the end of the track (not stopping at the part’s end): mark the start and the end as you hear them">▶ Play on</button><button class="sc-stop">■</button><span class="sc-punch"><button class="sc-markin" disabled title="As it plays: the clip starts here (half a second back, for your reaction); it plays on (key: I)">Mark start</button><button class="sc-markout" disabled title="As it plays: the clip ends here; it stops (key: O)">Mark end</button></span>
          <label>Name <input class="sc-name" spellcheck="false"></label>
        </div>
        <div class="sc-words" hidden></div>
        <div class="sc-row sc-hide" hidden><label><input type="checkbox" class="sc-hideorig"> Hide the whole “<span class="sc-orig"></span>” from + sting (its clips are offered instead)</label></div>
        <div class="sc-msg"></div>
        <div class="sc-btns"><button class="sc-whole">Whole track</button><button class="sc-addloop" title="Repeat part of the track to make the sting longer">⟲ Add a loop</button><button class="sc-wav" title="Make this edit a WAV file of its own (for edits too long to keep as a clip): add it as the sting’s file">⬇ Save as WAV</button><span class="sc-grow"></span><button class="sc-cancel">Cancel</button><button class="sc-save sc-primary">Save</button></div>
      </div>`;
      document.body.appendChild(wrap);
      const $ = sel => wrap.querySelector(sel);
      const over = $('.sc-over'), zoom = $('.sc-zoom'), msg = t => { $('.sc-msg').textContent = t || ''; };
      $('.sc-src').textContent = opts.name || '';
      $('.sc-name').value = opts.name || '';
      $('.sc-wav').hidden = !canLoop;
      if (opts.saveLabel) $('.sc-save').textContent = opts.saveLabel;   // (the + sting dialog's ✂: Save and use)
      if (opts.original) { $('.sc-hide').hidden = false; $('.sc-orig').textContent = opts.original; $('.sc-hideorig').checked = opts.hideOriginal !== false; }
      let buf = null, peaks = null, voice = null, playSegs = [], playOff = 0, active = 'start', raf = 0, hover = null;
      const r0 = region(opts.region) || {};
      const sel = { start: r0.start || 0, end: r0.end, fadeIn: r0.fadeIn || 0, fadeOut: r0.fadeOut || 0 };
      // Even in dB unless it's a clip whose fades were made linear (before 13 Nov 2026, or Linear fades ticked)
      let fadeDb = r0.fadeIn || r0.fadeOut ? !!r0.fadeDb : true;
      let loop = canLoop && r0.loop ? Object.assign({}, r0.loop) : null;
      let trimDb = Math.round(20 * Math.log10(trim(opts.region)) * 10) / 10;   // the trim by ear, dB (≤ 0)
      let lufs = null, lufsKey = '', lufsT = 0;      // the clip's loudness as it plays, for lufsKey

      // A long source's waveform kept from before (the owner, 13 Nov 2026: reopening a 51-minute video meant 30 s of
      // nothing): its outline at 100 points a second (videoStore 'wave:<key>', Uint8Array 0–255, ~360 KB an hour), drawn
      // at once so the edges can be set while the sound is read; playing, previews and Save wait for the sound (buf)
      let wave = null;
      const ready = () => !!(buf || wave);
      const dur = () => (buf ? buf.duration : wave ? wave.dur : 0);
      const endOf = () => (sel.end != null ? sel.end : dur());
      const atOf = () => (loop.at != null ? loop.at : loop.to);
      const TIMES = ['start', 'end', 'lfrom', 'lto', 'at'], LOOPK = { lfrom: 1, lto: 1, at: 1, plays: 1 };
      const get = k => k === 'start' ? sel.start : k === 'end' ? endOf() : k === 'lfrom' ? loop.from : k === 'lto' ? loop.to : k === 'at' ? atOf() : k === 'plays' ? loop.plays : k === 'trimdb' ? trimDb : sel[k];
      function set(k, v) {
        if (k === 'start') sel.start = v; else if (k === 'end') sel.end = v;
        else if (k === 'lfrom') loop.from = v; else if (k === 'lto') loop.to = v; else if (k === 'at') loop.at = v; else if (k === 'plays') loop.plays = v;
        else if (k === 'trimdb') trimDb = Math.round(Math.max(-40, Math.min(0, v)) * 10) / 10;
        else sel[k] = v;
      }
      const cur = () => { const c = { start: sel.start, end: endOf(), fadeIn: sel.fadeIn, fadeOut: sel.fadeOut }; if (fadeDb) c.fadeDb = true; if (loop) c.loop = cleanLoop(loop); return c; };
      function clamp() {
        const d = dur();
        sel.start = Math.max(0, Math.min(sel.start, d - 0.05));
        if (sel.end != null) sel.end = Math.max(sel.start + 0.05, Math.min(sel.end, d));
        sel.start = r2(sel.start);
        if (sel.end != null) sel.end = r2(sel.end);
        sel.fadeIn = Math.max(0, Math.round(sel.fadeIn)); sel.fadeOut = Math.max(0, Math.round(sel.fadeOut));
        if (loop) {
          loop.from = r2(Math.max(0, Math.min(loop.from, d - LIMITS.loopMin)));
          loop.to = r2(Math.max(loop.from + LIMITS.loopMin, Math.min(loop.to, d)));
          loop.plays = Math.max(2, Math.min(LIMITS.plays, Math.round(loop.plays) || 2));
          if (loop.at != null) loop.at = r2(Math.max(0, Math.min(loop.at, d)));
        }
      }
      function fields() {
        wrap.querySelectorAll('input[data-k]').forEach(i => {
          const k = i.dataset.k;
          if (document.activeElement === i || (LOOPK[k] && !loop)) return;
          i.value = k === 'at' && loop.at == null ? '' : TIMES.includes(k) ? fmt(get(k)) : String(get(k) || 0);
          i.classList.toggle('sc-on', k === active);
        });
        $('.sc-looprow').hidden = !loop;
        $('.sc-addloop').hidden = !!loop || !canLoop;
        $('.sc-lback').disabled = !loop || loop.at == null;
        const c = cur(), len = length(c, dur()) || 0;
        $('.sc-len').textContent = len.toFixed(2) + ' s';
        const key = JSON.stringify(c);
        if (key !== lufsKey && !lufsT) lufsT = setTimeout(() => { lufsT = 0; measure(); fields(); }, 250);
        showLoud();
        const note = $('.sc-lnote');
        if (!loop) { note.textContent = ''; return; }
        const chk = loopCheck(c, dur()), l = loop.to - loop.from;
        note.textContent = loop.at == null ? 'Plays ' + loop.plays + ' times where it is (adds ' + ((loop.plays - 1) * l).toFixed(2) + ' s).'
          : loop.plays + ' copies (' + (loop.plays * l).toFixed(2) + ' s) go in at ' + fmt(loop.at) + '; the loop’s own place plays as it was.';
        if (chk.why) {
          const w = document.createElement('span');
          w.className = 'sc-lwarn';
          w.textContent = ' ' + chk.why + (chk.ok ? '' : len <= LIMITS.download ? ' Save as WAV makes it a file of its own, to use as the sting’s file.' : ' Even as a WAV file it’s too long (' + clock(LIMITS.download) + ' at most).');
          note.appendChild(w);
        }
      }

      // Loudness: measured on the clip as it plays (part, loop, fades), at most every 250 ms while it changes
      function measure() {
        const c = cur(), key = JSON.stringify(c);
        if (!buf || key === lufsKey) return lufs;
        lufsKey = key;
        try { lufs = loudness(render(buf, c)); } catch (_) { lufs = null; }
        return lufs;
      }
      // (opts.level {target: LUFS | null}: the level of where it plays, e.g. a playout cue's output; null = not levelled)
      const lvl = opts.level, levelGain = () => gainFor({ lufs: measure(), volume: Math.pow(10, trimDb / 20) }, lvl ? lvl.target : undefined);
      function showLoud() {
        const el = $('.sc-loud');
        if (!buf) { el.textContent = '…'; return; }
        if (lufsKey !== JSON.stringify(cur())) return;                   // (being measured)
        if (lufs == null) { el.textContent = 'silent'; return; }
        if (lvl && lvl.target == null) { el.textContent = lufs.toFixed(1) + ' LUFS · its output isn’t levelled: plays ' + (trimDb ? 'at ' + (lufs + trimDb).toFixed(1) : 'as it is'); return; }
        const t = lvl ? lvl.target : target(), sh = showLevel(), to = lvl ? 'its output’s level' : sh ? 'this show’s level' : 'the house level';
        const at = Math.min(lufs, t) + trimDb, dB = at - lufs;
        el.textContent = lufs.toFixed(1) + ' LUFS · ' + (lufs > t ? 'plays at ' + at.toFixed(1) + ' (' + dB.toFixed(1) + ' dB, down to ' + to + ', ' + t.toFixed(1) + ')'
          : 'at or under ' + to + ' (' + t.toFixed(1) + '): plays ' + (trimDb ? 'at ' + at.toFixed(1) : 'as it is'));
      }
      wrap.__lufs = () => measure();                 // (tests)

      // Waveform: the loudest sample per column (channels mixed)
      function columnPeaks(from, to, cols) {
        if (!buf) {                                  // (from the kept outline, until the sound is read)
          const R = wave.rate, P = wave.peaks, a = from * R, n = Math.max(1e-9, (to - from) * R / cols), out = new Float32Array(cols);
          for (let x = 0; x < cols; x++) {
            let m = 0; const i0 = Math.floor(a + x * n), i1 = Math.max(i0 + 1, Math.floor(a + (x + 1) * n));
            for (let i = i0; i < i1 && i < P.length; i++) if (P[i] > m) m = P[i];
            out[x] = m / 255;
          }
          return out;
        }
        const sr = buf.sampleRate, a = Math.floor(from * sr), b = Math.ceil(to * sr), n = Math.max(1, (b - a) / cols), out = new Float32Array(cols);
        const chans = []; for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
        for (let x = 0; x < cols; x++) {
          let m = 0;
          const s0 = Math.floor(a + x * n), s1 = Math.min(buf.length, Math.floor(a + (x + 1) * n)), step = Math.max(1, Math.floor((s1 - s0) / 400));
          for (const ch of chans) for (let i = s0; i < s1; i += step) { const v = Math.abs(ch[i] || 0); if (v > m) m = v; }
          out[x] = m;
        }
        return out;
      }
      function sizeCanvas(cv) {
        const w = Math.max(10, Math.round(cv.clientWidth * devicePixelRatio)), h = Math.max(10, Math.round(cv.clientHeight * devicePixelRatio));
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; return true; }
        return false;
      }
      const tabs = new Map();                        // canvas → its ⟲ tab's box (css px from the canvas's top left)
      function drawWave(cv, p, from, to) {
        const g = cv.getContext('2d'), W = cv.width, H = cv.height, mid = H / 2, x = t => (t - from) / (to - from) * W, dpr = devicePixelRatio;
        const edge = k => (k === hover ? 5 : k === active ? 3 : 2) * dpr;
        g.clearRect(0, 0, W, H);
        g.fillStyle = 'rgba(74,168,255,0.16)';
        g.fillRect(x(sel.start), 0, x(endOf()) - x(sel.start), H);
        for (let i = 0; i < p.length; i++) { const t = from + (i + 0.5) / p.length * (to - from), inside = t >= sel.start && t <= endOf(); g.fillStyle = inside ? '#7fc0ff' : '#3c4a58'; const h = Math.max(1, p[i] * (H - 4)); g.fillRect(i * W / p.length, mid - h / 2, Math.max(1, W / p.length), h); }
        // the loop: its region, and where the repeats go in if they've been moved
        if (loop) {
          g.fillStyle = loop.at != null ? 'rgba(255,154,60,0.10)' : 'rgba(255,154,60,0.22)';
          g.fillRect(x(loop.from), 0, x(loop.to) - x(loop.from), H);
          g.fillStyle = '#ff9a3c';
          for (const k of ['lfrom', 'lto']) g.fillRect(x(get(k)) - edge(k) / 2, 0, edge(k), H);
          if (loop.at != null) g.fillRect(x(loop.at) - edge('at') / 2, 0, edge('at'), H);
        }
        // fades as ramps over the selection
        g.strokeStyle = 'rgba(255,204,51,0.8)'; g.lineWidth = dpr;
        g.beginPath();
        const a0 = sel.start, a1 = sel.start + sel.fadeIn / 1000, b0 = endOf() - sel.fadeOut / 1000, b1 = endOf(), yOf = v => H - (H - 2) * v;
        g.moveTo(x(a0), H);
        for (let k = 1; k <= 24; k++) g.lineTo(x(a0 + (a1 - a0) * k / 24), yOf(curveIn(k / 24, fadeDb)));
        g.lineTo(x(b0), 2);
        for (let k = 1; k <= 24; k++) g.lineTo(x(b0 + (b1 - b0) * k / 24), yOf(curveOut(k / 24, fadeDb)));
        g.stroke();
        g.fillStyle = '#fff';
        for (const k of ['start', 'end']) g.fillRect(x(get(k)) - edge(k) / 2, 0, edge(k), H);
        // the ⟲ tab: the repeats, where they go in (drag it to put them somewhere else)
        tabs.delete(cv);
        if (loop) {
          const xa = x(atOf()), label = loop.at != null ? '⟲ ×' + loop.plays + ' here' : '⟲ plays ' + loop.plays + '×';
          g.font = (11 * dpr) + 'px "Helvetica Neue", Arial, sans-serif';
          const tw = g.measureText(label).width + 8 * dpr, th = 15 * dpr;
          if (xa >= 0 && xa <= W) {
            const x0 = xa + tw > W ? Math.max(0, xa - tw) : xa;
            g.fillStyle = hover === 'tab' ? '#ffb468' : '#ff9a3c'; g.fillRect(x0, 0, tw, th);
            g.fillStyle = '#1a1000'; g.textBaseline = 'middle'; g.fillText(label, x0 + 4 * dpr, th / 2 + 0.5 * dpr);
            tabs.set(cv, { x0: x0 / dpr, x1: (x0 + tw) / dpr, y1: th / dpr });
          }
        }
        if (voice) { const t = sourceAt(playOff + voice.time(), playSegs); g.fillStyle = '#ffcc33'; g.fillRect(x(t), 0, 2 * dpr, H); }
      }
      // The close-up: the whole part, or (working on an edge: First / Last 2 s, dragging, typing, nudging)
      // 6 s at a standard scale, a left edge 1 s in from the left or a right edge 1 s in from the right
      let zmode = 'all';
      const LEFT = { start: 1, lfrom: 1, at: 1 }, RIGHT = { end: 1, lto: 1 };
      let findAt = 0;                                // (the words found: clip-words.js's ▶ — the close-up there)
      const LABELS = { find: 'Close up on the words: 1 s before, 5 s after', start: 'Close up on the start: 1 s before, 5 s after', end: 'Close up on the end: 5 s before, 1 s after',
        lfrom: 'Close up on the loop’s start: 1 s before, 5 s after', lto: 'Close up on the loop’s end: 5 s before, 1 s after',
        at: 'Close up on where the repeats go in: 1 s before, 5 s after', all: 'Close up: the whole part' };
      const zoomRange = () => {
        if (LOOPK[zmode] && !loop) zmode = 'all';
        if (zmode === 'find') { const a = Math.max(0, Math.min(findAt - 1, dur() - 6)); return [a, Math.min(dur(), a + 6)]; }
        if (LEFT[zmode]) { const a = Math.max(0, Math.min(get(zmode) - 1, dur() - 6)); return [a, Math.min(dur(), a + 6)]; }
        if (RIGHT[zmode]) { const b = Math.min(dur(), Math.max(get(zmode) + 1, 6)); return [Math.max(0, b - 6), b]; }
        const len = endOf() - sel.start, pad = Math.max(0.5, len * 0.25); return [Math.max(0, sel.start - pad), Math.min(dur(), endOf() + pad)];
      };
      function focusOn(m) {
        zmode = LOOPK[m] && !loop ? 'all' : m;
        $('.sc-zlabel').textContent = LABELS[zmode] || LABELS.all;
        $('.sc-zall').hidden = zmode === 'all';
        draw();
      }
      wrap.__zoom = () => zoomRange();               // (tests)
      wrap.__loop = () => (loop ? cleanLoop(loop) : null);
      function draw() {
        $('.sc-markin').disabled = $('.sc-markout').disabled = !voice;   // (punch in / out: while it plays)
        if (!ready()) return;
        if (sizeCanvas(over) || !peaks) peaks = columnPeaks(0, dur(), over.width);
        sizeCanvas(zoom);
        drawWave(over, peaks, 0, dur());
        const [a, b] = zoomRange();
        drawWave(zoom, columnPeaks(a, b, Math.min(zoom.width, 1600)), a, b);
        fields();
        vidSync();
      }
      // A video's picture (the owner, 13 Nov 2026): beside the close-up, muted (the editor plays the sound, at its
      // level). Playing: in step with it (sourceAt, so through loops too), put right only when 0.15 s out; still:
      // the frame at the edge being worked on (else the start), one seek at a time, the latest wanted winning
      const vid = $('.sc-vid'), isVideo = opts.media === 'video' && !!opts.src;
      let vidUrl = null, vidWant = null;
      if (isVideo) {
        vidUrl = typeof opts.src === 'string' ? opts.src : URL.createObjectURL(opts.src);
        vid.src = vidUrl; vid.hidden = false;
        vid.addEventListener('seeked', () => { const t = vidWant; vidWant = null; if (t != null && !voice) vidAt(t); });
        vid.addEventListener('loadedmetadata', () => vidSync());
      }
      function vidAt(t) {
        if (vid.seeking) { vidWant = t; return; }
        if (Math.abs(vid.currentTime - t) > 0.02) vid.currentTime = t;
      }
      function vidSync() {
        if (!isVideo || vid.readyState < 1) return;
        if (voice) {
          const t = sourceAt(playOff + voice.time(), playSegs);
          if (vid.paused) { vid.currentTime = t; vid.play().catch(() => {}); }
          else if (Math.abs(vid.currentTime - t) > 0.15) vid.currentTime = t;
        } else {
          if (!vid.paused) vid.pause();
          const k = TIMES.includes(active) && (!LOOPK[active] || loop) ? active : 'start';
          vidAt(k === 'end' || k === 'lto' ? Math.max(0, get(k) - 0.04) : get(k));   // (an end: its last frame)
        }
      }
      wrap.__video = () => (isVideo ? { src: !!vid.getAttribute('src'), paused: vid.paused, t: Math.round(vid.currentTime * 100) / 100 } : null);   // (tests)
      const redraw = () => { clamp(); draw(); };

      // Pointer: drag across the whole track = a new selection (Shift: a new loop); close up, drag the
      // nearer edge; anywhere, a line within GRAB moves that line and the ⟲ tab moves the repeats
      const timeAt = (cv, e, from, to) => { const r = cv.getBoundingClientRect(); return from + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (to - from); };
      const GRAB = 7;                                // css px either side of a line
      const edgeKeys = () => (loop ? ['start', 'end', 'lfrom', 'lto'].concat(loop.at != null ? ['at'] : []) : ['start', 'end']);
      function nearEdge(cv, e, from, to) {
        const r = cv.getBoundingClientRect(), px = t => r.left + (t - from) / (to - from) * r.width;
        let best = null, bd = GRAB + 1e-3;
        for (const k of edgeKeys()) { const d = Math.abs(e.clientX - px(get(k))); if (d < bd) { bd = d; best = k; } }
        return best;
      }
      function onTab(cv, e) {
        const b = tabs.get(cv);
        if (!b || !loop) return false;
        const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        return x >= b.x0 && x <= b.x1 && y >= 0 && y <= b.y1;
      }
      // A drag on a canvas: move(ev) while the button is down, then done() once. The release can go
      // missing (the button let go outside the window, another app taking focus mid-drag) and the
      // drag would carry on with the button up: a move with no button down, a lost capture or a blur
      // ends it too
      function track(cv, move, done) {
        const ENDS = ['pointerup', 'pointercancel', 'lostpointercapture'];
        let ended = false;
        const mv = ev => { if (!ev.buttons) end(); else move(ev); };
        const end = () => {
          if (ended) return;
          ended = true;
          cv.removeEventListener('pointermove', mv); ENDS.forEach(t => cv.removeEventListener(t, end)); removeEventListener('blur', end);
          if (done && wrap.isConnected) done();
        };
        cv.addEventListener('pointermove', mv); ENDS.forEach(t => cv.addEventListener(t, end)); addEventListener('blur', end);
      }
      function dragEdge(cv, e, k, range) {
        active = k;
        const move = ev => {
          const [a, b] = range(), t = timeAt(cv, ev, a, b);
          if (k === 'at' && Math.abs(t - loop.to) / (b - a) * cv.getBoundingClientRect().width <= GRAB) delete loop.at;   // back by the loop: in place
          else set(k, t);
          redraw();
        };
        track(cv, move, () => { focusOn(k === 'at' && loop.at == null ? 'all' : k); if (k === 'lfrom' || k === 'lto') reloop(); });   // then the close-up centres on it
        draw();
      }
      for (const [cv, range] of [[over, () => [0, dur()]], [zoom, zoomRange]]) {
        cv.addEventListener('pointermove', e => {
          if (!ready() || e.buttons) return;
          const [a, b] = range(), h = onTab(cv, e) ? 'tab' : nearEdge(cv, e, a, b);
          cv.classList.toggle('sc-grab', !!h && h !== 'tab');
          cv.classList.toggle('sc-move', h === 'tab');
          if (h !== hover) { hover = h; draw(); }
        });
        cv.addEventListener('pointerleave', () => { cv.classList.remove('sc-grab', 'sc-move'); if (hover) { hover = null; draw(); } });
      }
      over.addEventListener('pointerdown', e => {
        if (!ready() || e.button !== 0) return;          // (a right click: its menu would swallow the release)
        over.setPointerCapture(e.pointerId);
        if (onTab(over, e)) return dragEdge(over, e, 'at', () => [0, dur()]);
        const k = nearEdge(over, e, 0, dur());
        if (k) return dragEdge(over, e, k, () => [0, dur()]);
        const t0 = timeAt(over, e, 0, dur());
        let move;
        if (e.shiftKey && canLoop) {                   // a new loop
          loop = { from: t0, to: t0 + LIMITS.loopMin, plays: loop ? loop.plays : 2 };
          move = ev => { const t = timeAt(over, ev, 0, dur()); loop.from = Math.min(t0, t); loop.to = Math.max(t0, t, Math.min(t0, t) + LIMITS.loopMin); active = t < t0 ? 'lfrom' : 'lto'; redraw(); };
          active = 'lto';
        } else {
          zmode = 'all';                               // a new part: see all of it
          move = ev => { const t = timeAt(over, ev, 0, dur()); sel.start = Math.min(t0, t); sel.end = Math.max(t0, t, Math.min(t0, t) + 0.05); active = t < t0 ? 'start' : 'end'; redraw(); };
        }
        track(over, move, () => { focusOn('all'); if (e.shiftKey) reloop(); });
        redraw();
      });
      zoom.addEventListener('pointerdown', e => {
        if (!ready() || e.button !== 0) return;
        zoom.setPointerCapture(e.pointerId);
        const [a, b] = zoomRange(), t = timeAt(zoom, e, a, b);
        if (onTab(zoom, e)) return dragEdge(zoom, e, 'at', () => [a, b]);
        const k = nearEdge(zoom, e, a, b);
        if (k) return dragEdge(zoom, e, k, () => [a, b]);   // (the view holds still while dragging)
        active = Math.abs(t - sel.start) <= Math.abs(t - endOf()) ? 'start' : 'end';
        const move = ev => { const tt = timeAt(zoom, ev, a, b); set(active, tt); redraw(); };
        move(e);
        track(zoom, move, () => focusOn(active));
      });
      wrap.querySelectorAll('input[data-k]').forEach(i => {
        const k = i.dataset.k;
        i.addEventListener('focus', () => { if (TIMES.includes(k)) { active = k; focusOn(k); } });
        i.addEventListener('change', () => {
          if (LOOPK[k] && !loop) return;
          if (k === 'at' && !i.value.trim()) delete loop.at;            // empty: in place
          else if (TIMES.includes(k)) { const t = parse(i.value); if (t == null) { msg('Type a time as m:ss.ss (e.g. 1:02.50) or seconds.'); fields(); return; } set(k, t); }
          else set(k, k === 'trimdb' ? Number(i.value) || 0 : Math.max(0, Number(i.value) || 0));
          msg(''); redraw();
          if (k === 'lfrom' || k === 'lto') reloop(true);
        });
        if (i.type === 'number') i.addEventListener('input', () => { if (LOOPK[k] && !loop) return; set(k, k === 'trimdb' ? Number(i.value) || 0 : Math.max(0, Number(i.value) || 0)); clamp(); draw(); });
      });

      function stopPlay() {
        if (voice) { voice.stop(); voice = null; }
        cancelAnimationFrame(raf); clearTimeout(reloopT);
        if (previewing) { previewing = false; $('.sc-lprev').textContent = '▶ Preview loop'; }
        draw();
      }
      // Preview loop: the loop's region over and over (seamless, as it will join), until stopped; it
      // starts again with the new region when a loop edge is let go of, typed or nudged (reloop)
      let previewing = false, reloopT = 0;
      function previewLoop() {
        stopPlay();
        if (!buf || !loop) return;
        clamp();
        const v = voice = play(loopPass(buf, loop.from, loop.to), { loop: true });
        v.gain.gain.value = levelGain();
        playSegs = [[loop.from, loop.to]]; playOff = 0;
        playing = { from: loop.from, to: loop.to, loop: true };
        previewing = true; $('.sc-lprev').textContent = '■ Stop preview';
        const tick = () => { if (voice !== v) return; draw(); raf = requestAnimationFrame(tick); };
        tick();
      }
      const reloop = soon => { if (!previewing) return; clearTimeout(reloopT); if (soon) reloopT = setTimeout(previewLoop, 300); else previewLoop(); };
      // Plays the clip as it's set (piece: a variation of it), or the window w0–w1 s of it
      function playPart(how) {
        stopPlay();
        if (!buf) return;
        const c = cur();
        let piece = c, w0 = 0, w1 = null;
        if (how === 'lead') piece = Object.assign({}, c, { start: Math.max(0, c.start - 2), fadeIn: 0 });
        else if (how === 'first') { piece = Object.assign({}, c, { fadeOut: 0 }); w1 = 2; }
        else if (how === 'last') { piece = Object.assign({}, c, { fadeIn: 0 }); w0 = (length(piece, dur()) || 0) - c.fadeOut / 1000 - 2; }   // 2 s before the fade out begins, then the fade
        else if (how === 'loop') {
          const p = plan(c, dur());
          if (!p || !p.loop) return msg('The loop isn’t heard: it goes in outside the part.');
          piece = Object.assign({}, c, { fadeIn: 0, fadeOut: 0 });
          w0 = p.loop.inAt - 2; w1 = p.loop.inAt + p.loop.copies * p.loop.len + 2;
        }
        const L = length(piece, dur()) || 0;
        if (how === 'lead' && L > LIMITS.download) w1 = 12;   // (a long part: its lead-in and the first 10 s)
        w0 = Math.max(0, Math.min(w0, L)); w1 = w1 == null ? L : Math.min(L, Math.max(w0, w1));
        if (w1 - w0 > LIMITS.download) return msg('Too long to play here (' + clock(L) + ').');
        const out = render(buf, piece, w0 > 0 || w1 < L ? [w0, w1] : null);   // (only what's played: a long part's First / Last 2 s too)
        playSegs = plan(piece, dur()).segs; playOff = w0;
        playing = { from: r2(sourceAt(w0, playSegs)), to: r2(sourceAt(w1, playSegs)) };
        const v = voice = play(out);
        v.gain.gain.value = levelGain();             // as the show will hear it
        v.ended.then(() => { if (voice === v) { voice = null; draw(); } });
        const tick = () => { if (voice !== v) return; draw(); raf = requestAnimationFrame(tick); };
        tick();
      }
      // Play on (the owner, 13 Nov 2026: punch in / punch out as it plays): from 2 s before the start straight on to
      // the end of the track, the source as it is (no part, no fades; played from the decoded track, no copy: long ones too)
      function playOn() {
        stopPlay();
        if (!buf) return;
        const t = Math.max(0, sel.start - 2), v = voice = play(buf, { offset: t });
        v.gain.gain.value = levelGain();
        playSegs = [[0, dur()]]; playOff = 0;          // (its time() counts from the track's start)
        playing = { from: r2(t), to: r2(dur()) };
        v.ended.then(() => { if (voice === v) { voice = null; draw(); } });
        const tick = () => { if (voice !== v) return; draw(); raf = requestAnimationFrame(tick); };
        tick();
      }
      // Mark start / Mark end as it plays (any ▶): the playhead's place in the track, the start half a second back for
      // the reaction; after the start it plays on (listen for the end), the end stops it
      const MARK_LEAD = 0.5;
      function mark(edge) {
        if (!voice) return;
        const t = sourceAt(playOff + voice.time(), playSegs);
        if (edge === 'start') { set('start', Math.max(0, t - MARK_LEAD)); if (sel.end != null && sel.end <= sel.start + 0.1) sel.end = null; }
        else { if (t <= sel.start + 0.1) return msg('That’s before the start: Mark start first.'); set('end', t); stopPlay(); msg(''); }
        active = edge; redraw(); focusOn(edge);
      }
      // From t in the source, 20 s at most, the close-up there (Transcribe: a line's ▶)
      function playFrom(t) {
        stopPlay();
        if (!buf) return;
        t = Math.max(0, Math.min(t, dur() - 0.05));
        const t1 = Math.min(dur(), t + 20);
        findAt = t; focusOn('find');
        const v = voice = play(slice(buf, t, t1));
        v.gain.gain.value = levelGain();
        playSegs = [[t, t1]]; playOff = 0;
        playing = { from: r2(t), to: r2(t1) };
        v.ended.then(() => { if (voice === v) { voice = null; draw(); } });
        const tick = () => { if (voice !== v) return; draw(); raf = requestAnimationFrame(tick); };
        tick();
      }
      let words = null;                              // (clip-words.js, a trial: the transcript)
      let playing = null;                            // (tests: what's playing, from–to in the source)
      wrap.__playing = () => (voice ? playing : null);
      $('.sc-play').addEventListener('click', () => { focusOn('all'); playPart(); });
      $('.sc-first').addEventListener('click', () => { active = 'start'; focusOn('start'); playPart('first'); });
      $('.sc-last').addEventListener('click', () => { active = 'end'; focusOn('end'); playPart('last'); });
      $('.sc-zall').addEventListener('click', () => focusOn('all'));
      $('.sc-lead').addEventListener('click', () => playPart('lead'));
      $('.sc-stop').addEventListener('click', stopPlay);
      $('.sc-playon').addEventListener('click', () => { focusOn('all'); playOn(); });
      $('.sc-markin').addEventListener('click', () => mark('start'));
      $('.sc-markout').addEventListener('click', () => mark('end'));
      $('.sc-whole').addEventListener('click', () => { sel.start = 0; sel.end = null; sel.fadeIn = sel.fadeOut = 0; zmode = 'all'; redraw(); focusOn('all'); });
      $('.sc-addloop').addEventListener('click', () => {
        if (!buf) return;
        const a = sel.start, len = endOf() - a;
        loop = { from: a + len * 0.4, to: a + len * 0.6, plays: 2 };
        active = 'lfrom'; redraw(); focusOn('all');
      });
      $('.sc-lback').addEventListener('click', () => { if (loop) { delete loop.at; if (active === 'at') active = 'lto'; redraw(); focusOn('all'); } });
      $('.sc-lremove').addEventListener('click', () => { loop = null; if (LOOPK[active]) active = 'start'; stopPlay(); redraw(); focusOn('all'); });
      $('.sc-lprev').addEventListener('click', () => { if (previewing) stopPlay(); else previewLoop(); });
      $('.sc-lplay').addEventListener('click', () => { if (loop) { focusOn('at'); playPart('loop'); } });
      // Save as WAV: the edit as a file of its own (one too long to keep as a clip, a 6-minute sting…)
      $('.sc-wav').addEventListener('click', () => {
        if (!buf) return;
        clamp();
        const c = cur(), len = length(c, dur()) || 0;
        if (len > LIMITS.download) return msg('Too long to save: ' + clock(len) + ' (' + clock(LIMITS.download) + ' at most).');
        const name = ($('.sc-name').value.trim() || opts.name || 'sting').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120) + '.wav';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(wav(render(buf, c))); a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        msg('Saved “' + name + '” to your downloads: add it as the sting’s file (+ sting → Custom file, or From a file… in the sting library).');
      });

      // Driven from elsewhere (the playout page's Stream Decks: the owner, 14 Nov 2026), as its buttons and keys are
      const STEPS = [0.01, 0.1, 1];
      let step = 0.1;
      const nudge = (k, d) => { if (!ready()) return; set(k, get(k) + d * step); active = k; redraw(); focusOn(k); };
      const click = c => { const b = $(c); if (b && !b.disabled && !b.hidden) b.click(); };
      const ACTS = {
        part: () => click('.sc-play'), first: () => click('.sc-first'), last: () => click('.sc-last'), lead: () => click('.sc-lead'),
        playon: () => click('.sc-playon'), stop: () => stopPlay(), toggle: () => (voice ? stopPlay() : click('.sc-play')),
        markin: () => mark('start'), markout: () => mark('end'),
        'start-': () => nudge('start', -1), 'start+': () => nudge('start', 1), 'end-': () => nudge('end', -1), 'end+': () => nudge('end', 1),
        step: () => { step = STEPS[(STEPS.indexOf(step) + 1) % STEPS.length]; },
        save: () => save(), cancel: () => finish(null),
      };
      const me = {
        name: () => $('.sc-name').value.trim() || opts.name || '',
        state: () => ({ ready: !!buf, playing: !!voice, start: sel.start, end: ready() ? endOf() : null, step, active, video: !canLoop }),
        act(a) { if (editor === me && ACTS[a]) ACTS[a](); },
      };
      editor = me; editChanged();

      function finish(result) {
        if (editor === me) { editor = null; editChanged(); }
        stopPlay();
        if (words) words.stop();
        if (isVideo) { vid.pause(); vid.removeAttribute('src'); vid.load(); if (vidUrl && typeof opts.src !== 'string') URL.revokeObjectURL(vidUrl); }
        clearInterval(readT); cancelAnimationFrame(loadRaf);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', draw);
        wrap.remove();
        resolve(result);
      }
      function save() {
        if (!buf && wave) { msg('Still reading the sound: Save once it’s ready (the edges you set are kept).'); return; }
        if (!buf) return finish(null);
        clamp();
        const c = cur(), chk = loopCheck(c, dur());
        if (!chk.ok) { msg(chk.why + ' Save as WAV instead, or fewer plays.'); return; }
        const whole = sel.start <= 0 && sel.end == null && !sel.fadeIn && !sel.fadeOut && !loop;
        finish({ name: $('.sc-name').value.trim().slice(0, 200) || opts.name || 'Sting',
          start: whole ? null : sel.start, end: whole ? null : endOf(), fadeIn: sel.fadeIn || null, fadeOut: sel.fadeOut || null,
          fadeDb: fadeDb && (sel.fadeIn || sel.fadeOut) ? true : null,
          loop: c.loop || null, sourceLength: dur(),
          lufs: measure(), volume: trimDb < 0 ? Math.round(Math.pow(10, trimDb / 20) * 10000) / 10000 : null,
          hideOriginal: opts.original ? $('.sc-hideorig').checked : undefined });
      }
      $('.sc-linear').checked = !fadeDb;
      $('.sc-linear').addEventListener('change', e => { fadeDb = !e.target.checked; e.target.blur(); redraw(); });
      $('.sc-cancel').addEventListener('click', () => finish(null));
      $('.sc-save').addEventListener('click', save);
      // Keys stay in here (the run sheet editor's Space is Next; the timer's keys are everywhere)
      function onKey(e) {
        if (e.metaKey) return;
        const typing = e.target.closest && e.target.closest('input');
        e.stopImmediatePropagation();
        if (e.target.closest && e.target.closest('.sc-words')) {   // (finding words: keys are the box's, not Save; Esc clears it first)
          if (e.key !== 'Escape') return;
          if (e.target.value) { e.preventDefault(); e.target.value = ''; e.target.dispatchEvent(new Event('input')); return; }
        }
        if (e.key === 'Escape') { e.preventDefault(); finish(null); return; }
        if (e.key === 'Enter') { if (typing) e.target.dispatchEvent(new Event('change')); e.preventDefault(); save(); return; }
        if (typing && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.dataset.k) {
          e.preventDefault();
          const k = e.target.dataset.k, dir = e.key === 'ArrowUp' ? 1 : -1;
          if (LOOPK[k] && !loop) return;
          if (TIMES.includes(k)) { set(k, get(k) + dir * (e.shiftKey ? 0.1 : 0.01)); active = k; }
          else if (k === 'plays') loop.plays += dir;
          else if (k === 'trimdb') set(k, trimDb + dir * (e.shiftKey ? 3 : 0.5));
          else sel[k] = Math.max(0, (sel[k] || 0) + dir * (e.shiftKey ? 100 : 10));
          clamp(); e.target.value = k === 'at' && loop.at == null ? '' : TIMES.includes(k) ? fmt(get(k)) : String(get(k));
          if (TIMES.includes(k)) focusOn(k); else draw();
          if (k === 'lfrom' || k === 'lto') reloop(true);
          return;
        }
        if (typing) return;
        if (e.key === ' ') { e.preventDefault(); if (voice) stopPlay(); else playPart(); return; }
        if ((e.key === 'i' || e.key === 'I' || e.key === 'o' || e.key === 'O') && !e.ctrlKey && !e.altKey) { e.preventDefault(); mark(e.key.toLowerCase() === 'i' ? 'start' : 'end'); return; }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          if (LOOPK[active] && !loop) active = 'start';
          const step = (e.shiftKey ? 1 : e.altKey ? 0.01 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1);
          set(active, get(active) + step);
          redraw();
          focusOn(active);
          if (active === 'lfrom' || active === 'lto') reloop(true);
        }
      }
      document.addEventListener('keydown', onKey, true);
      ['keyup', 'keypress'].forEach(t => wrap.addEventListener(t, e => e.stopPropagation()));
      window.addEventListener('resize', draw);

      // Reading a long file takes a while (a 1 GB, 51-minute video: about 30 s, all of its sound decoded at once, so
      // nothing to draw until it's done): say so and count, and move the waveform's place so it doesn't look stuck: a
      // bar filling over the time this computer took for files before (clip_read_rate, bytes a second, from files over
      // 20 MB), else a sweep
      const RATE = 'clip_read_rate', size = opts.src && Number.isFinite(opts.src.size) ? opts.src.size : 0;
      let rate = 0; try { rate = Number(localStorage.getItem(RATE)) || 0; } catch (_) { /* private mode */ }
      const guess = size > 20e6 && rate > 0 ? size / rate : null;   // s
      const big = size > 50e6 ? ` (${size >= 1e9 ? (size / 1e9).toFixed(1) + ' GB' : Math.round(size / 1e6) + ' MB'}: a long file takes a while)` : '';
      const readAt = Date.now(), secs = () => (Date.now() - readAt) / 1000;
      const readMsg = () => msg((wave ? 'Reading the sound' : 'Reading the track') + big + '…' + (secs() > 2 ? ' ' + Math.round(secs()) + ' s' + (guess ? ' of about ' + Math.max(Math.round(guess), Math.round(secs())) : '') : '')
        + (wave ? ' The waveform is from last time: set the start and end meanwhile; play and Save once it’s read.' : ''));
      const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      let loadRaf = 0;
      function loading() {
        sizeCanvas(over);
        const g = over.getContext('2d'), W = over.width, H = over.height, s = secs();
        g.clearRect(0, 0, W, H);
        g.fillStyle = 'rgba(74,168,255,0.28)';
        if (guess) g.fillRect(0, 0, W * Math.min(0.97, s / guess), H);
        else if (still) g.fillRect(0, 0, W, H);
        else { const band = W * 0.25; g.fillRect(((s / 1.6) % 1) * (W + band) - band, 0, band, H); }
        loadRaf = requestAnimationFrame(loading);
      }
      readMsg(); loading();
      const readT = setInterval(readMsg, 1000);
      const waveKey = (() => { const k = window.ClipWords ? ClipWords.keyOf(opts.src) : (opts.src && opts.src.name && Number.isFinite(opts.src.size) ? opts.src.name + '|' + opts.src.size : typeof opts.src === 'string' ? opts.src : null);
        return k || (opts.src && opts.src.size && opts.name ? opts.name + '|' + opts.src.size : null); })();
      let firstLook = false;
      const lookAtIt = () => {                       // (the first time there's something to see: the part, or the edge asked for)
        if (firstLook) return; firstLook = true;
        if (opts.focus === 'start' || opts.focus === 'end') { active = opts.focus; redraw(); focusOn(opts.focus); } else { redraw(); focusOn('all'); }
      };
      const PLAYS = ['.sc-play', '.sc-first', '.sc-last', '.sc-lead', '.sc-playon'];
      if (waveKey && window.videoStore) window.videoStore.get('wave:' + waveKey).then(w => {
        if (buf || !w || w.v !== 1 || !(w.peaks instanceof Uint8Array) || !(w.dur > 0)) return;
        wave = w; cancelAnimationFrame(loadRaf); readMsg();
        PLAYS.forEach(s => { $(s).disabled = true; $(s).title = 'Once the sound is read'; });
        $('.sc-save').disabled = true;
        lookAtIt();
      }).catch(() => {});
      decode(opts.src).then(b => {
        clearInterval(readT); cancelAnimationFrame(loadRaf);
        if (wave) { PLAYS.forEach(s => { $(s).disabled = false; $(s).title = ''; }); $('.sc-save').disabled = false; wave = null; peaks = null; }
        if (waveKey && window.videoStore && b.duration >= 30) {   // keep its outline for next time (a long one: short ones are read quickly)
          const R = 100, n = Math.ceil(b.duration * R), pk = new Uint8Array(n), sr = b.sampleRate, chans = [];
          for (let c = 0; c < b.numberOfChannels; c++) chans.push(b.getChannelData(c));
          for (let i = 0; i < n; i++) {
            let m = 0; const s0 = Math.floor(i * sr / R), s1 = Math.min(b.length, Math.floor((i + 1) * sr / R));
            for (const ch of chans) for (let k = s0; k < s1; k += 4) { const v = ch[k] < 0 ? -ch[k] : ch[k]; if (v > m) m = v; }
            pk[i] = Math.min(255, Math.round(m * 255));
          }
          window.videoStore.put('wave:' + waveKey, { v: 1, dur: b.duration, rate: R, peaks: pk }).catch(() => {});
        }
        if (size > 20e6 && secs() > 0.5) try { const r = size / secs(); localStorage.setItem(RATE, String(Math.round(rate ? (rate + r) / 2 : r))); } catch (_) { /* private mode */ }
        buf = b;
        msg('');
        if (window.ClipWords && ClipWords.on()) {      // Transcribe and find words (a trial)
          $('.sc-words').hidden = false;
          words = ClipWords.mount($('.sc-words'), { buf: b, name: opts.name, key: ClipWords.keyOf(opts.src) || (opts.src && opts.src.size && opts.name ? opts.name + '|' + opts.src.size : null),
            play: playFrom, setStart: t => { set('start', t); active = 'start'; redraw(); focusOn('start'); }, setEnd: t => { set('end', t); active = 'end'; redraw(); focusOn('end'); } });
        }
        if (firstLook) redraw(); else lookAtIt();      // (worked on from the kept outline already: as it is, now exact)
        $('.sc-save').focus();
      }).catch(() => {
        clearInterval(readT); cancelAnimationFrame(loadRaf);
        msg('This track can’t be opened here (its server doesn’t allow it, or the browser can’t read the file). Use a file from your computer instead.');
        $('.sc-save').disabled = true;
      });
    });
  }

  const editing = () => editor;
  const onEdit = fn => { editWatch.add(fn); return () => editWatch.delete(fn); };
  return { region, cleanLoop, plan, sourceAt, length, loopCheck, LIMITS, decode, render, wav, playable, play, preview, open, editing, onEdit, curveIn, curveOut,
    loudness, toneBuffer, gainFor, trim, target, houseLevel, showLevel, LEVEL, TARGET_KEY, SHOW_KEY };
})();
if (typeof module !== 'undefined') module.exports = StingClip;
