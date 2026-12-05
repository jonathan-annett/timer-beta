import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
SERVER = _os.environ.get('E2E_SERVER', 'wss://localhost:8443/')   # the pairing server (run_all.sh; wss://localhost:8787/ws = the Cloudflare Worker via wrangler dev)
import os, mimetypes
from _proximity import approve   # the proximity check: type each new device's number on the timer
# An admin phone sets up another computer (remote-phone.js "Admin: set up another computer"): it scans
# timer B's code and at once passes B's proximity check (the phone shows a number, someone types it on
# B); only then the menu: it asks its own timer A for a run sheet editor link and hands it to B (B shows
# the notice; Cancel there is reported back to the phone). Until Dec 2026 the phone skipped the check,
# so B listed it as "waiting for its number" and ignored it.
# The camera is faked: a canvas stream and a BarcodeDetector that "sees" window.__qr.
from playwright.sync_api import sync_playwright
ROOT=PUBLIC; BASE="https://timer.sophtwhere.com/beta/"
def h(route, req):
    u=req.url
    if u.startswith(BASE):
        fp=os.path.join(ROOT,u[len(BASE):].split("?")[0].split("#")[0])
        if os.path.isfile(fp): return route.fulfill(status=200, body=open(fp,"rb").read(), headers={"content-type":mimetypes.guess_type(fp)[0] or "text/plain"})
        return route.fulfill(status=404, body=b"")
    return route.abort()
errs=[]
def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  " + str(info)))
    if not ok: errs.append(name)
FAKE_CAMERA = """
window.__qr = null;
const gum = async () => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const x = c.getContext('2d');
  setInterval(() => { x.fillStyle = '#' + (Math.random() * 0xffffff | 0).toString(16).padStart(6, '0'); x.fillRect(0, 0, 320, 240); }, 100);
  return c.captureStream(10); };
Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum }, configurable: true });
window.BarcodeDetector = class { static async getSupportedFormats() { return ['qr_code']; } async detect() { return window.__qr ? [{ rawValue: window.__qr }] : []; } };
"""
ARGS=["--no-proxy-server","--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"]
INIT="if(!localStorage.__s){localStorage.clear();localStorage.__s=1;localStorage.internetTimeError='0'}"
with sync_playwright() as p:
    b=p.chromium.launch(args=ARGS)
    def timer(name):
        c=b.new_context(ignore_https_errors=True); c.route("**/*",h); c.add_init_script(INIT)
        t=c.new_page(); t.on("pageerror", lambda e: errs.append(name+": "+str(e)))
        t.on("dialog", lambda d: (errs.append(name+": a native dialog: "+d.message), d.dismiss()))   # none: it would stop the timer's page
        t.goto(BASE+"timer.html?remote="+SERVER); t.wait_for_timeout(1500)
        t.click("#btnshare"); t.wait_for_timeout(1500)
        return t
    ta, tb = timer("timer A"), timer("timer B")
    admin_link = ta.evaluate("remoteControl.linkFor('admin')")
    tb.click("#phone-panel .pp-close"); tb.wait_for_timeout(300)   # the panel opens itself for the request
    b_code = tb.evaluate("remoteControl.linkFor('control')")
    b_known = tb.evaluate("JSON.parse(localStorage.remote_approved || '[]').length")

    pc=b.new_context(ignore_https_errors=True, viewport={"width":400,"height":800}); pc.route("**/*",h)
    pc.add_init_script(INIT); pc.add_init_script(FAKE_CAMERA)
    ph=pc.new_page(); ph.on("pageerror", lambda e: errs.append("phone: "+str(e)))
    ph.on("dialog", lambda d: (errs.append("phone: a native dialog: "+d.message), d.dismiss()))
    ph.goto(admin_link); ph.wait_for_timeout(1500)
    approve(ta); ph.wait_for_timeout(1500)
    ph.click("#viewbtn"); ph.wait_for_timeout(200)
    ph.evaluate("[...document.querySelectorAll('#viewlist button')].find(b => /admin/i.test(b.textContent)).click()"); ph.wait_for_timeout(500)
    ph.evaluate("c => { window.__qr = c; }", b_code)
    ph.click("#admscanbtn")
    ph.wait_for_selector("#admstatus .admpin", timeout=10000)
    said = ph.text_content("#admstatus")
    check("straight after the scan, the admin phone shows a number to type on the other computer (no menu yet)",
          "on the other computer" in said and not ph.is_visible("#admchoose"), said)
    pin = ph.text_content("#admstatus .admpin")
    tb.wait_for_timeout(500)
    asks = tb.evaluate("[...remoteControl.peers.values()].filter(e => !e.approved && e.pin).map(e => ({pin: e.pin, name: e.suggest}))")
    check("timer B asks for the admin phone's number (its panel open)", len(asks) == 1 and asks[0]["pin"] == pin and tb.is_visible("#phone-panel"), asks)
    ph.screenshot(path=OUTDIR + "/admin_adopt_number.png")
    approve(tb)
    ph.wait_for_selector("#admchoose:not([hidden])", timeout=8000)
    check("once it's typed: the menu", "let this phone in" in ph.text_content("#admstatus"), ph.text_content("#admstatus"))
    ph.click("#admchoose button[data-mode=editor]")
    tb.wait_for_selector("#adopt-notice", timeout=8000)
    check("timer B: the notice that it's becoming a run sheet editor", "run sheet editor" in tb.text_content("#adopt-notice"), tb.text_content("#adopt-notice"))
    ph.wait_for_timeout(500)
    check("the admin phone: done", "Done" in ph.text_content("#admstatus"), ph.text_content("#admstatus"))
    check("timer B doesn't keep the admin phone as one of its devices",
          tb.evaluate("JSON.parse(localStorage.remote_approved || '[]').length") == b_known and "Rename" not in tb.text_content("#phone-panel .pp-peers"),
          (tb.evaluate("localStorage.remote_approved"), tb.text_content("#phone-panel .pp-peers")))
    tb.click("#adopt-notice .an-cancel"); ph.wait_for_timeout(1000)
    check("Cancel on timer B is reported to the admin phone", "cancelled" in ph.text_content("#admstatus"), ph.text_content("#admstatus"))
    b.close()
print("errors:", errs)
