import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# Dissolve between videos (the owner, 27 Nov 2026): a switch in the Stream Deck box, off unless set. On, a deck key
# that starts a video while another is showing dissolves into it over 0.25 s (a second element, faded in over the
# first; the old one's sound fades, then it stops). Not with Playlist flow, and not from the page's ▶: a hard cut.
import base64, mimetypes, os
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
errs = []
def check(name, ok, got=None):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got: %r" % (got,)))
    if not ok: errs.append(name)
MAKE = """colour => new Promise(res => {
  const c = document.createElement('canvas'); c.width = 160; c.height = 90; const g = c.getContext('2d');
  const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' }); const parts = [];
  rec.ondataavailable = e => parts.push(e.data);
  rec.onstop = () => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.readAsDataURL(new Blob(parts, { type: 'video/webm' })); };
  let n = 0; const iv = setInterval(() => { g.fillStyle = n++ % 2 ? colour : '#000'; g.fillRect(0, 0, 160, 90); }, 40);
  rec.start(); setTimeout(() => { clearInterval(iv); rec.stop(); }, 6000);
})"""
DROP = """([files, sel]) => {
  const dt = new DataTransfer();
  for (const [n, b64] of files) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], n, { type: 'video/webm' }));
  const t = document.querySelector(sel), ev = k => t.dispatchEvent(new DragEvent(k, { dataTransfer: dt, bubbles: true, cancelable: true }));
  ev('dragover'); ev('drop');
}"""

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-proxy-server", "--autoplay-policy=no-user-gesture-required"])
    mk = b.new_page()
    red, blue, green = mk.evaluate(MAKE, "#c00"), mk.evaluate(MAKE, "#00c"), mk.evaluate(MAKE, "#0c0")
    mk.close()
    c = b.new_context(ignore_https_errors=True, viewport={"width": 1200, "height": 900})
    c.add_init_script("window.TimerFeatures = { playout: true };")
    c.route("**/*", h)
    po = c.new_page(); po.on("pageerror", lambda e: errs.append("soundboard: " + str(e)))
    po.on("dialog", lambda d: d.accept())
    po.goto(BASE + "playout.html?soundboard"); po.wait_for_timeout(1000)
    po.evaluate(DROP, [[["01 Red.webm", red], ["02 Blue.webm", blue], ["03 Green.webm", green]], "#items"])
    po.wait_for_function("window.__playout.show().items.length === 3", timeout=15000); po.wait_for_timeout(500)
    items = po.evaluate("window.__playout.show().items.map(x => x.id)")
    cue = lambda i: po.evaluate("id => window.__playout.cues()[id][0].id", items[i])
    ca, cb, cc = cue(0), cue(1), cue(2)
    slots = po.evaluate("window.__playoutDeck.slots()")
    def key(i):
        k = slots.index(items[i])
        po.evaluate("k => window.__playoutDeck.screen(k, true)", k); po.evaluate("k => window.__playoutDeck.screen(k, false)", k)
    now = lambda: sorted(po.evaluate("window.__playout.playing()"))
    dis = lambda: po.evaluate("window.__playout.dissolving()")
    front = lambda: po.evaluate("window.__playout.front()")

    check("Dissolve between videos: in the Stream Deck box, off", po.is_visible("#deckdissolve") and not po.is_checked("#deckdissolve"))
    key(0); po.wait_for_timeout(800)
    check("a key plays its video", now() == [ca], now())
    key(1); po.wait_for_timeout(60)
    check("off: another key's video cuts straight to it", now() == [cb] and not dis(), [now(), dis()])
    po.click("#stopall"); po.wait_for_timeout(300)

    po.check("#deckdissolve"); po.wait_for_timeout(100)
    check("… switched on (kept)", po.evaluate("localStorage.playout_board_dissolve") == "1")
    key(0); po.wait_for_timeout(800)
    f0 = front()
    key(1); po.wait_for_timeout(120)
    check("on: a key's video while another shows: both on, the new one fading in over it", now() == sorted([ca, cb]) and dis() and front() != f0, [now(), dis(), front(), f0])
    op = po.evaluate("id => getComputedStyle(document.getElementById(id)).opacity", front())
    check("… part way (opacity between 0 and 1)", 0 < float(op) < 1, op)
    po.wait_for_timeout(500)
    check("… a quarter second later: only the new one, shown, the old stopped", now() == [cb] and not dis() and po.evaluate("id => getComputedStyle(document.getElementById(id)).opacity", front()) == "1", [now(), dis()])
    check("… and the old element let go of its file", po.evaluate("id => !document.getElementById(id).getAttribute('src')", f0))
    key(0); po.wait_for_timeout(60); key(2); po.wait_for_timeout(600)
    check("keys pressed faster than the dissolve: the last one wins, alone", now() == [cc] and not dis(), [now(), dis()])
    po.click("#stopall"); po.wait_for_timeout(300)

    po.click('#items li[data-id="%s"] button[data-act=run]' % items[0]); po.wait_for_timeout(800)
    po.click('#items li[data-id="%s"] button[data-act=run]' % items[1]); po.wait_for_timeout(60)
    check("the page's ▶ Start item: a cut (only keys dissolve)", now() == [cb] and not dis(), [now(), dis()])
    po.click("#stopall"); po.wait_for_timeout(300)

    po.click("#sb-flow"); po.wait_for_timeout(200)
    key(0); po.wait_for_timeout(800); key(1); po.wait_for_timeout(60)
    check("with Playlist flow on: a cut", now() == [cb] and not dis(), [now(), dis()])
    po.click("#stopall"); po.wait_for_timeout(300)

    po.screenshot(path=os.path.join(OUTDIR, "playout_dissolve.png"))
    b.close()
print("errors:", errs)
