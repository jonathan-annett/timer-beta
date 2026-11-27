import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# Video thumbnails on the keys (the owner, 27 Nov 2026): every video cue gets a picture (a frame 1 s into its ✂ part,
# kept in videoStore as pothumb:<id>, decoded ahead); with the switch in the Stream Deck box on, a key that plays a
# video shows it (face.thumb, painted by DeckFace with the key's colour as a frame). Kept over a reload (not made
# again), taken again for a new ✂ start (Pictures only: without its text), dropped with its cue; an audio key, or the switch off: as ever.
import base64, io, math, mimetypes, os, struct, wave
from playwright.sync_api import sync_playwright
BASE = "https://timer.sophtwhere.com/beta/"
def h(route, req):
    u = req.url
    if u.startswith(BASE):
        name = u[len(BASE):].split("?")[0].split("#")[0]
        if name in ("changelog.html", "stock-stings.json"): return route.fulfill(status=404, body=b"")
        fp = os.path.join(PUBLIC, name)
        if os.path.isfile(fp): return route.fulfill(status=200, body=open(fp, "rb").read(), headers={"content-type": mimetypes.guess_type(fp)[0] or "text/plain"})
        return route.fulfill(status=404, body=b"")
    return route.abort()
def tone(sec, hz, amp=6000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
        w.writeframes(b"".join(struct.pack("<h", int(amp * math.sin(2 * math.pi * hz * i / 8000))) for i in range(int(8000 * sec))))
    return buf.getvalue()
errs = []
def check(name, ok, got=None):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got: %r" % (got,)))
    if not ok: errs.append(name)
MAKE = """colour => new Promise(res => {         // 3 s of one colour (red, then green from 2 s: a frame at 1 s is red)
  const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d');
  const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' }); const parts = [];
  rec.ondataavailable = e => parts.push(e.data);
  rec.onstop = () => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.readAsDataURL(new Blob(parts, { type: 'video/webm' })); };
  const t0 = performance.now(); const iv = setInterval(() => { g.fillStyle = performance.now() - t0 < 2000 ? colour : '#0f0'; g.fillRect(0, 0, 320, 180); }, 40);
  rec.start(); setTimeout(() => { clearInterval(iv); rec.stop(); }, 3000);
})"""
DROP = """([files]) => { const dt = new DataTransfer();
  for (const [n, b64, type] of files) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], n, { type }));
  const t = document.querySelector('#items'), ev = k => t.dispatchEvent(new DragEvent(k, { dataTransfer: dt, bubbles: true, cancelable: true }));
  ev('dragover'); ev('drop'); }"""
# a face painted as the deck would (DeckFace.paint), its centre and its frame's colour [r, g, b]
PAINT = """f => { const c = document.createElement('canvas'); c.width = c.height = 96; DeckFace.paint(c.getContext('2d'), f, 96);
  const d = c.getContext('2d').getImageData(0, 0, 96, 96).data, px = (x, y) => [...d.slice((y * 96 + x) * 4, (y * 96 + x) * 4 + 3)];
  return { mid: px(10, 40), edge: px(1, 40) }; }"""

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-proxy-server", "--autoplay-policy=no-user-gesture-required"])
    mk = b.new_page(); red = mk.evaluate(MAKE, "#f00"); mk.close()
    c = b.new_context(ignore_https_errors=True, viewport={"width": 1200, "height": 900})
    c.add_init_script("window.TimerFeatures = { playout: true };")
    c.route("**/*", h)
    po = c.new_page(); po.on("pageerror", lambda e: errs.append("soundboard: " + str(e)))
    po.on("dialog", lambda d: d.accept())
    po.goto(BASE + "playout.html?soundboard"); po.wait_for_timeout(1000)
    po.evaluate(DROP, [[["01 Red.webm", red, "video/webm"], ["02 Song.wav", base64.b64encode(tone(2, 440)).decode(), "audio/wav"]]])
    po.wait_for_function("window.__playout.show().items.length === 2", timeout=15000)
    vid = po.evaluate("Object.values(window.__playout.cues()).flat().find(c => c.media === 'video').id")
    stored = lambda: po.evaluate("videoStore.keys().then(k => k.filter(x => x.startsWith('pothumb:')))")
    po.wait_for_function("videoStore.keys().then(k => k.some(x => x.startsWith('pothumb:')))", timeout=20000); po.wait_for_timeout(300)
    check("a video added: its picture made and kept (pothumb:<id>); none for the audio", stored() == ["pothumb:" + vid], stored())
    face = lambda i: po.evaluate("i => window.__playoutDeck.face('mk2', 0, i)", i)
    check("Video thumbnails on keys: in the Stream Deck box, off; the keys as ever", not po.is_checked("#deckthumbs") and "thumb" not in face(0), face(0))
    po.check("#deckthumbs"); po.wait_for_timeout(300)
    f0, f1 = face(0), face(1)
    check("on: the video's key has its picture, the audio's not", f0.get("thumb", "").startswith(vid + "@") and "thumb" not in f1, [f0.get("thumb"), f1.get("thumb")])
    px = po.evaluate(PAINT, f0)
    check("… painted: the frame at 1 s (red, darkened under the text), the key's colour round it", px["mid"][0] > 100 and px["mid"][1] < 60 and px["edge"] != px["mid"], px)
    plain = po.evaluate(PAINT, {k: v for k, v in f0.items() if k != "thumb"})
    check("… (without it: the key's colour all over)", plain["mid"] == plain["edge"], plain)
    po.check("#deckthumbsbare"); po.wait_for_timeout(300)
    fb = face(0); bare = po.evaluate(PAINT, fb)
    check("Pictures only: the picture alone, not darkened (its red full), still framed", fb.get("bare") is True and bare["mid"][0] > 200 and bare["edge"] == px["edge"], [fb.get("bare"), bare, px])
    check("… the audio key unchanged", "bare" not in face(1), face(1))
    po.uncheck("#deckthumbsbare"); po.wait_for_timeout(300)
    check("… off: the text back", "bare" not in face(0), face(0))
    k = po.evaluate("window.__playoutDeck.slots()").index(po.evaluate("window.__playout.show().items[0].id"))
    po.evaluate("k => { window.__playoutDeck.screen(k, true); window.__playoutDeck.screen(k, false); }", k); po.wait_for_timeout(500)
    playing = po.evaluate(PAINT, face(0))
    check("playing: the picture stays, its frame turns the playing colour", face(0).get("thumb") and playing["edge"] != px["edge"], [playing, px])
    po.click("#stopall"); po.wait_for_timeout(300)

    # a reload: found again, not made again
    made = po.evaluate("videoStore.get(%r).then(f => f.name + '|' + f.size)" % ("pothumb:" + vid))
    po.reload(); po.wait_for_timeout(2000)
    check("after a reload: the key's picture back", (face(0).get("thumb") or "").startswith(vid + "@"), face(0))
    check("… the same one (not taken again)", po.evaluate("videoStore.get(%r).then(f => f.name + '|' + f.size)" % ("pothumb:" + vid)) == made)

    # a new ✂ start: another picture
    po.evaluate("id => { const c = Object.values(window.__playout.cues()).flat().find(x => x.id === id); c.start = 1.5; c.end = 2.9; }", vid)
    po.evaluate("() => { localStorage.playout_board_cues = JSON.stringify(window.__playout.cues()); }")
    po.reload(); po.wait_for_timeout(2500)
    f = face(0)
    check("a new ✂ start: taken again there (1.5 s + half its 1.4 s part = 2.2 s: green)", (f.get("thumb") or "").endswith("@2.2") and po.evaluate(PAINT, f)["mid"][1] > 100, [f.get("thumb"), po.evaluate(PAINT, f)])

    po.uncheck("#deckthumbs"); po.wait_for_timeout(200)
    check("switched off: the keys as ever (the picture kept)", "thumb" not in face(0) and stored() == ["pothumb:" + vid], [face(0).get("thumb"), stored()])
    po.click('#items li[data-id="%s"] button[data-act=delitem]' % po.evaluate("window.__playout.show().items[0].id")); po.wait_for_timeout(800)
    check("its item removed: its picture goes with it", stored() == [], stored())
    b.close()
print("errors:", errs)
