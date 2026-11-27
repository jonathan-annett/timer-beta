import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# Same page on same-size decks (the owner, 27 Nov 2026: the full-screen XL on the computer lines up with the real XL
# and a phone's): a switch in the Stream Deck box, off unless set. On, ◀ ▶ on one board turns every board of its size
# (a real deck, the keys on screen); another size keeps its own page; switched on, they all take the screen's page.
# A fake MK.2 over WebHID (as playout_deck.py), a soundboard of 20 items (two pages on an MK.2).
import base64, io, math, mimetypes, os, struct, wave
from playwright.sync_api import sync_playwright
BASE = "https://timer.sophtwhere.com/beta/"
FAKE_HID = """(() => {
  const ls = {}, wait = ms => new Promise(r => setTimeout(r, ms)), serial = 'MK2SERIAL01';
  const d = { vendorId: 0x0fd9, productId: 0x0080, productName: 'Fake MK.2', opened: false, images: {},
    async open() { await wait(40); this.opened = true; }, async close() { this.opened = false; },
    async sendReport(id, data) { if (data[0] === 0x07 && data[2] === 1) this.images[data[1]] = (this.images[data[1]] || 0) + 1; },
    async sendFeatureReport() {},
    async receiveFeatureReport(id) { await wait(5); const b = new Uint8Array(32); b[0] = id; b[1] = serial.length; for (let i = 0; i < serial.length; i++) b[2 + i] = serial.charCodeAt(i); return new DataView(b.buffer); },
    addEventListener(t, fn) { ls[t] = fn; }, removeEventListener(t) { delete ls[t]; }, async forget() {} };
  d.key = (i, v) => { const b = new Uint8Array(18); b[3 + i] = v; if (ls.inputreport) ls.inputreport({ reportId: 1, data: new DataView(b.buffer) }); };
  window.__mk2 = d;
  Object.defineProperty(navigator, 'hid', { configurable: true, value: { getDevices: async () => [d], requestDevice: async () => [d], addEventListener() {}, removeEventListener() {} } });
  try { localStorage.deck_claims = JSON.stringify({ 'sn:MK2SERIAL01': 'playout' }); } catch (_) {}
})();"""
def h(route, req):
    u = req.url
    if u.startswith(BASE):
        name = u[len(BASE):].split("?")[0].split("#")[0]
        if name in ("changelog.html", "stock-stings.json"): return route.fulfill(status=404, body=b"")
        fp = os.path.join(PUBLIC, name)
        if os.path.isfile(fp): return route.fulfill(status=200, body=open(fp, "rb").read(), headers={"content-type": mimetypes.guess_type(fp)[0] or "text/plain"})
        return route.fulfill(status=404, body=b"")
    return route.abort()
def tone(sec):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000)
        w.writeframes(b"".join(struct.pack("<h", int(3000 * math.sin(2 * math.pi * 440 * i / 8000))) for i in range(int(8000 * sec))))
    return base64.b64encode(buf.getvalue()).decode()
errs = []
def check(name, ok, got=None):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got: %r" % (got,)))
    if not ok: errs.append(name)
DROP = """([files]) => { const dt = new DataTransfer();
  for (const [n, b64] of files) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], n, { type: 'audio/wav' }));
  const t = document.querySelector('#items'), ev = k => t.dispatchEvent(new DragEvent(k, { dataTransfer: dt, bubbles: true, cancelable: true }));
  ev('dragover'); ev('drop'); }"""

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-proxy-server", "--autoplay-policy=no-user-gesture-required"])
    c = b.new_context(ignore_https_errors=True, viewport={"width": 1200, "height": 1000})
    c.add_init_script("window.TimerFeatures = { playout: true };" + FAKE_HID)
    c.route("**/*", h)
    po = c.new_page(); po.on("pageerror", lambda e: errs.append("soundboard: " + str(e)))
    po.on("dialog", lambda d: d.accept())
    po.goto(BASE + "playout.html?soundboard"); po.wait_for_timeout(1500)
    t = tone(0.3)
    po.evaluate(DROP, [[["%02d Track.wav" % n, t] for n in range(1, 21)]])
    po.wait_for_function("window.__playout.show().items.length === 20", timeout=20000); po.wait_for_timeout(800)
    po.select_option("#deckmodel", "mk2"); po.wait_for_timeout(300)
    decks = lambda: po.evaluate("window.__playoutDeck.decks()")
    check("the MK.2 is driven here, the keys on screen an MK.2 too", [d["model"] for d in decks()] == ["mk2"], decks())
    dpage = lambda: decks()[0]["page"]
    spage = lambda: po.evaluate("window.__playoutDeck.screenPage()")
    nxt = [i for i in range(15) if "▶" in str(po.evaluate("i => window.__playoutDeck.face('mk2', 0, i)", 0 if False else i))]
    check("two pages on an MK.2: a ▶ key", len(nxt) == 1, nxt)
    nxt = nxt[0]
    press = lambda: (po.evaluate("k => __mk2.key(k, 1)", nxt), po.wait_for_timeout(60), po.evaluate("k => __mk2.key(k, 0)", nxt), po.wait_for_timeout(300))
    def screen_next():
        k = [i for i in range(15) if "▶" in str(po.evaluate("([p, i]) => window.__playoutDeck.face('mk2', p, i)", [spage(), i]))]
        po.evaluate("k => { window.__playoutDeck.screen(k, true); window.__playoutDeck.screen(k, false); }", k[0]); po.wait_for_timeout(300)

    check("Same page on same-size decks: in the Stream Deck box, off", po.is_visible("#decksync") and not po.is_checked("#decksync"))
    press()
    check("off: the deck's ▶ turns its own page only", dpage() == 1 and spage() == 0, [dpage(), spage()])
    po.check("#decksync"); po.wait_for_timeout(300)
    check("switched on (kept): the deck takes the screen's page", po.evaluate("localStorage.playout_deck_syncpages") == "1" and dpage() == 0 and spage() == 0, [dpage(), spage()])
    press()
    check("on: the deck's ▶ turns the keys on screen too", dpage() == 1 and spage() == 1, [dpage(), spage()])
    screen_next()
    check("… and the screen's turns the deck (the last page: round to the first)", dpage() == spage(), [dpage(), spage()])
    def deck_turn():                                   # ◀ or ▶ on the deck, whichever moves it from where it is
        pg = dpage(); sym = "◀" if pg else "▶"
        k = [i for i in range(15) if sym in str(po.evaluate("([p, i]) => window.__playoutDeck.face('mk2', p, i)", [pg, i]))][0]
        po.evaluate("k => __mk2.key(k, 1)", k); po.wait_for_timeout(60); po.evaluate("k => __mk2.key(k, 0)", k); po.wait_for_timeout(300)
    po.select_option("#deckmodel", "xl"); po.wait_for_timeout(300)
    d0 = dpage(); deck_turn()
    check("another size on screen (an XL, one page): the MK.2 turns alone", dpage() != d0 and spage() == 0, [d0, dpage(), spage()])
    po.select_option("#deckmodel", "mk2"); po.wait_for_timeout(300)
    check("back to an MK.2 on screen: it starts on the deck's page", spage() == dpage(), [dpage(), spage()])
    po.uncheck("#decksync"); po.wait_for_timeout(200)
    was = spage(); deck_turn()
    check("switched off: apart again", spage() == was and dpage() != was, [dpage(), spage()])
    b.close()
print("errors:", errs)
