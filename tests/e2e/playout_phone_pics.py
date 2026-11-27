import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# Video thumbnails on a phone's keys (the owner, 27 Nov 2026): the playout page sends each picture once
# ({t:'pic', key, data}: a small JPEG, one message) before the keys that show it; the phone keeps it
# (DeckFace.images) and draws it as the deck does; Pictures only follows; a phone that reloads gets them again.
# On the demo, against the local pairing server (server.sh).
import mimetypes, os, sys
from playwright.sync_api import sync_playwright
SERVER = os.environ.get('E2E_SERVER', 'wss://localhost:8443/')   # the pairing server (run_all.sh; wss://localhost:8787/ws = the Cloudflare Worker via wrangler dev)
BASE = "https://timer.sophtwhere.com/beta/"
SETUP = """async () => {                     // speaker 1: a red video (2 s), speaker 2: a tone
  const vid = await new Promise(res => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' }), parts = [];
    rec.ondataavailable = e => parts.push(e.data); rec.onstop = () => res(new Blob(parts, { type: 'video/webm' }));
    const iv = setInterval(() => { g.fillStyle = '#f00'; g.fillRect(0, 0, 320, 180); }, 40); rec.start(); setTimeout(() => { clearInterval(iv); rec.stop(); }, 2500); });
  const sr = 16000, n = sr * 2, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  await videoStore.put('pocue:c1', vid); await videoStore.put('pocue:c2', new Blob([b], { type: 'audio/wav' }));
  localStorage.playout_demo_cues = JSON.stringify({ 'demo-1': [{ id: 'c1', name: 'Red', media: 'video', src: 'file', trigger: 'start', at: 0, duration: 2 }],
    'demo-2': [{ id: 'c2', name: 'Tone', media: 'audio', src: 'file', trigger: 'start', at: 0, duration: 2 }] });
}"""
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

ARGS = ["--no-proxy-server", "--autoplay-policy=no-user-gesture-required", "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"]
# a phone key's canvas: its middle pixel [r, g, b]
MID = "i => { const c = document.querySelectorAll('canvas')[i]; const x = c.getContext('2d').getImageData(Math.round(c.width * 0.1), Math.round(c.height * 0.4), 1, 1).data; return [x[0], x[1], x[2]]; }"
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    c = b.new_context(ignore_https_errors=True, viewport={"width": 1100, "height": 1000})
    c.add_init_script("window.TimerFeatures = { playout: true };")
    c.route("**/*", h)
    po = c.new_page(); po.on("pageerror", lambda e: errs.append("playout: " + str(e)))
    po.goto(BASE + "playout.html?demo&remote=" + SERVER); po.wait_for_timeout(800)
    po.evaluate(SETUP); po.reload(); po.wait_for_timeout(1200)
    po.wait_for_function("videoStore.get('pothumb:c1')", timeout=20000)
    po.check("#deckthumbs"); po.wait_for_timeout(300)
    key0 = po.evaluate("window.__playoutDeck.face('mk2', 0, 0).thumb")
    check("the playout page: the video's key has its picture", (key0 or "").startswith("c1@"), key0)

    po.click("#phoneshow"); po.wait_for_timeout(1500)
    link = po.evaluate("window.__playoutDeck.phoneLink()")
    pc = b.new_context(ignore_https_errors=True, viewport={"width": 390, "height": 760}, is_mobile=True, has_touch=True)
    pc.route("**/*", h)
    ph = pc.new_page(); ph.on("pageerror", lambda e: errs.append("phone: " + str(e)))
    ph.goto(link); ph.wait_for_timeout(2500)
    po.fill("#ph-pending .ph-pin", ph.text_content("#pincode")); po.wait_for_timeout(2000)
    pf = lambda i: ph.evaluate("i => window.__pphone.face(i)", i)
    check("the phone: its keys, the video's with its picture (sent, kept)", ph.evaluate("window.__pphone.ok()") and pf(0).get("thumb") == key0 and ph.evaluate("k => DeckFace.images.has(k)", key0), [pf(0), ph.evaluate("[...DeckFace.images.keys()]")])
    m0, m1 = ph.evaluate(MID, 0), ph.evaluate(MID, 1)
    check("… drawn: red under the text on the video's key, not on the tone's", m0[0] > 100 and m0[1] < 60 and not (m1[0] > 100 and m1[1] < 60), [m0, m1])
    check("… each picture sent once", po.evaluate("window.__playoutDeck.phones()")[0].get("pics") == 1, po.evaluate("window.__playoutDeck.phones()"))
    po.check("#deckthumbsbare"); po.wait_for_timeout(1000)
    m0b = ph.evaluate(MID, 0)
    check("Pictures only: the phone's key too (the red full, no darkening)", pf(0).get("bare") is True and m0b[0] > 200, [pf(0).get("bare"), m0b])
    ph.reload(); ph.wait_for_timeout(3000)
    check("the phone reloaded: its picture again", pf(0).get("thumb") == key0 and ph.evaluate("k => DeckFace.images.has(k)", key0) and ph.evaluate(MID, 0)[0] > 200, [pf(0), ph.evaluate(MID, 0)])
    po.uncheck("#deckthumbs"); po.wait_for_timeout(1000)
    check("thumbnails off: the phone's key as ever", "thumb" not in pf(0) and not (ph.evaluate(MID, 0)[0] > 200 and ph.evaluate(MID, 0)[1] < 60), [pf(0), ph.evaluate(MID, 0)])
    b.close()
print("errors:", errs)
