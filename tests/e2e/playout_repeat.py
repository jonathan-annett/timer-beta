import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# 🔂 Repeat on a cue (the owner, 27 Nov 2026: a video loop played from the soundboard loops): a cue played over and
# over until it's stopped. Streamed (a whole file: the media element loops it) and cut in memory (a ✂ part: the
# buffer loops); switched off while it plays, this pass plays out and it stops; kept with the cue (and in Save…).
import base64, io, json, math, mimetypes, os, struct, wave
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
FILES = {"01 Loop.wav": tone(1, 440), "02 Once.wav": tone(1, 660)}
errs = []
def check(name, ok, got=None):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got: %r" % (got,)))
    if not ok: errs.append(name)
DROP = """([files, sel]) => {
  const dt = new DataTransfer();
  for (const [n, b64] of files) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], n, { type: 'audio/wav' }));
  const t = document.querySelector(sel), ev = k => t.dispatchEvent(new DragEvent(k, { dataTransfer: dt, bubbles: true, cancelable: true }));
  ev('dragover'); ev('drop');
}"""
B64 = lambda d: base64.b64encode(d).decode()

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-proxy-server", "--autoplay-policy=no-user-gesture-required"])
    c = b.new_context(ignore_https_errors=True, viewport={"width": 1200, "height": 900})
    c.add_init_script("window.TimerFeatures = { playout: true };")
    c.route("**/*", h)
    po = c.new_page(); po.on("pageerror", lambda e: errs.append("soundboard: " + str(e)))
    po.on("dialog", lambda d: d.accept())
    po.goto(BASE + "playout.html?soundboard"); po.wait_for_timeout(1000)
    po.evaluate(DROP, [[[n, B64(d)] for n, d in FILES.items()], "#items"])
    po.wait_for_function("window.__playout.show().items.length === 2", timeout=15000); po.wait_for_timeout(500)
    ids = po.evaluate("window.__playout.show().items.map(x => window.__playout.cues()[x.id][0].id)")
    loop, once = ids
    row = lambda cid: 'li[data-cue="%s"]' % cid
    now = lambda: po.evaluate("window.__playout.playing()")
    saved = lambda cid: [x.get("repeat") for l in json.loads(po.evaluate("localStorage.playout_board_cues")).values() for x in l if x["id"] == cid]

    check("each cue has 🔂, off", po.get_attribute(row(loop) + " button[data-act=repeat]", "aria-pressed") == "false" and po.is_visible(row(once) + " button[data-act=repeat]"))
    po.click(row(loop) + " button[data-act=repeat]"); po.wait_for_timeout(200)
    check("🔂 clicked: lit, and kept with the cue", po.get_attribute(row(loop) + " button[data-act=repeat]", "aria-pressed") == "true" and saved(loop) == [True], saved(loop))

    # streamed (the whole file): it goes round
    po.click(row(once) + " button[data-act=fire]"); po.click(row(loop) + " button[data-act=fire]"); po.wait_for_timeout(2600)
    check("a 1 s track with 🔂 still plays after 2.6 s; one without has ended", now() == [loop], now())
    check("… no countdown while it repeats", po.text_content('[data-clock="%s"]' % loop).strip() == "", po.text_content('[data-clock="%s"]' % loop))
    po.click(row(loop) + " button[data-act=repeat]"); po.wait_for_timeout(1600)
    check("🔂 off while it plays: this pass plays out, then it stops", now() == [] and saved(loop) == [None], [now(), saved(loop)])

    # cut in memory (a ✂ part): the buffer loops
    po.evaluate("id => { const c = Object.values(window.__playout.cues()).flat().find(x => x.id === id); c.start = 0.1; c.end = 0.6; }", loop)
    po.click(row(loop) + " button[data-act=repeat]"); po.wait_for_timeout(200)
    po.click(row(loop) + " button[data-act=fire]"); po.wait_for_timeout(300)
    check("a ✂ part is cut in memory", any(k.startswith(loop + "#") for k in po.evaluate("window.__playout.ready()")), po.evaluate("window.__playout.ready()"))
    po.wait_for_timeout(1700)
    check("… and with 🔂 goes round (still playing after 2 s of a 0.5 s part)", now() == [loop], now())
    if po.query_selector("#tp-badge"):                 # (alpha's rehearsal transport: pause and resume restart the voice)
        po.click("#tp-badge"); po.click("#tp-pause"); po.wait_for_timeout(300); po.click("#tp-pause"); po.wait_for_timeout(1500)
        check("… and still goes round after a rehearsal pause and resume", now() == [loop] and po.text_content('[data-clock="%s"]' % loop).strip() == "", [now(), po.text_content('[data-clock="%s"]' % loop)])
    po.click(row(loop) + " button[data-act=stop]"); po.wait_for_timeout(300)
    check("■ stops it", now() == [], now())
    po.click(row(loop) + " button[data-act=fire]"); po.wait_for_timeout(600)
    po.click("#stopall"); po.wait_for_timeout(300)
    check("Stop all stops it too", now() == [], now())

    # Minimal run sheet view (its cues hidden): 🔂 on the item's line, for all of its cues (the owner, 27 Nov 2026)
    items = po.evaluate("window.__playout.show().items.map(x => x.id)")
    irep = lambda i: '#items li[data-id="%s"] button[data-act=itemrepeat]' % items[i]
    check("the item's 🔂 isn't shown with its cues in view", not po.is_visible(irep(1)))
    po.click("#sb-minimal"); po.wait_for_timeout(200)
    check("Minimal view: the cues hidden, 🔂 on each item, lit as its cue is", not po.is_visible(row(once)) and po.is_visible(irep(1))
          and po.get_attribute(irep(0), "aria-pressed") == "true" and po.get_attribute(irep(1), "aria-pressed") == "false", [po.get_attribute(irep(0), "aria-pressed"), po.get_attribute(irep(1), "aria-pressed")])
    po.click(irep(1)); po.wait_for_timeout(200)
    check("… clicked: its cue repeats (kept), lit", saved(once) == [True] and po.get_attribute(irep(1), "aria-pressed") == "true", saved(once))
    po.click('#items li[data-id="%s"] button[data-act=run]' % items[1]); po.wait_for_timeout(2600)
    check("… and ▶ Start item plays it round and round", now() == [once], now())
    po.click("#stopall"); po.wait_for_timeout(300)
    po.click(irep(1)); po.wait_for_timeout(200)
    check("… clicked again: plays once", saved(once) == [None] and po.get_attribute(irep(1), "aria-pressed") == "false", saved(once))
    po.click("#sb-minimal"); po.wait_for_timeout(200)

    po.screenshot(path=os.path.join(OUTDIR, "playout_repeat.png"))
    b.close()
print("errors:", errs)
