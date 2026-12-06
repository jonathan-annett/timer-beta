import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
SERVER = _os.environ.get('E2E_SERVER', 'wss://localhost:8443/')   # the pairing server (run_all.sh; wss://localhost:8787/ws = the Cloudflare Worker via wrangler dev)
import os, mimetypes
from _proximity import approve   # the proximity check: type each new device's number on the timer
# server: the share panel's device list: names (suggested by the device, Rename), Revoke one device
# (two clicks: it's told, disconnected and has to pass the check again), known devices not connected,
# Pause / Resume sharing, and Stop sharing (two clicks: every device out, a new link).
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
ARGS=["--no-proxy-server","--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks,LocalNetworkAccessChecksWebSockets"]
with sync_playwright() as p:
    b=p.chromium.launch(args=ARGS)
    c=b.new_context(ignore_https_errors=True); c.route("**/*",h)
    c.add_init_script("if(!localStorage.__s){localStorage.clear();localStorage.__s=1;localStorage.internetTimeError='0'}")
    t=c.new_page(); t.on("pageerror", lambda e: errs.append("timer: "+str(e)))
    t.goto(BASE+"timer.html?remote="+SERVER); t.wait_for_timeout(1500)
    t.click("#btnshare"); t.wait_for_timeout(1500)
    link=t.text_content("#phone-panel .pp-link")
    rows=lambda: t.evaluate("[...document.querySelectorAll('#phone-panel .pp-peers .pp-dev')].map(r => r.innerText.replace(/\\s+/g,' ').trim())")
    phones=[]
    for i in range(2):
        pc=b.new_context(ignore_https_errors=True, viewport={"width":400,"height":800}); pc.route("**/*",h)
        ph=pc.new_page(); ph.on("pageerror", lambda e, i=i: errs.append(f"phone{i}: "+str(e)))
        ph.goto(link); ph.wait_for_timeout(1500)
        if i == 0: print("pending row:", t.text_content("#phone-panel .pp-pending")[:70])
        approve(t); phones.append((pc, ph, link))
    if not t.is_visible("#phone-panel"): t.click("#btnshare"); t.wait_for_timeout(500)
    print("rows:", rows())
    dialogs=[]; t.on("dialog", lambda d: (dialogs.append(d.message), errs.append("a native dialog on the timer: " + d.message), d.dismiss()))   # none: it would stop the timer's page
    t.locator("#phone-panel .pp-dev").nth(0).locator("button[data-dev=rename]").click(); t.wait_for_timeout(300)
    print("rename box:", t.is_visible("#phone-panel .pp-rename"), "| focused:", t.evaluate("document.activeElement.className"), "| dialogs:", dialogs)
    t.locator("#phone-panel").screenshot(path=OUTDIR + "/devices_rename.png")
    t.fill("#phone-panel .pp-newname", "Sam's phone"); t.press("#phone-panel .pp-newname", "Enter"); t.wait_for_timeout(300)
    print("rename box after Enter:", t.is_visible("#phone-panel .pp-rename"))
    print("renamed:", rows())
    rv=t.locator("#phone-panel .pp-dev").nth(1).locator("button[data-dev=revoke]")
    rv.click(); t.wait_for_timeout(200); print("first click:", rv.inner_text())
    rv.click(); t.wait_for_timeout(1500)
    ph2=phones[1][1]
    print("revoked phone:", ph2.text_content("#pinmsg"), end=" ")
    ph2.wait_for_timeout(2500); print("| then:", ph2.url.split("/")[-1].split("?")[0], ph2.text_content("#msg"), "| saved link:", ph2.evaluate("localStorage.remote_saved_link || null"), "| rows:", rows(), "| approved:", t.evaluate("JSON.parse(localStorage.remote_approved).length"))
    said=ph2.text_content("#msg")   # not "ask for a new code": that sent operators to the button that signs everyone out (Dec 2026)
    if "QR code" not in said or "new code" in said: errs.append("revoked phone's advice: " + said)
    ph1=phones[0][1]; ph1.reload(); ph1.wait_for_timeout(2500)
    print("phone 1 reloaded, asked again:", ph1.is_visible("#pinwait"), "| rows:", rows())
    phones[0][0].close(); t.wait_for_timeout(1500)
    if not t.is_visible("#phone-panel"): t.click("#btnshare"); t.wait_for_timeout(500)
    t.click("#phone-panel .pp-known summary"); t.wait_for_timeout(200)
    print("phone 1 gone, known:", rows())
    ph2.goto(phones[1][2]); ph2.wait_for_timeout(2500)   # its old link opened again: asked for a number
    print("revoked phone's link opened again, asked for a number:", ph2.is_visible("#pinwait"), ph2.text_content("#pincode"))
    # Pause sharing / Resume sharing (Turn off / on until Dec 2026): devices keep their approval
    if not t.is_visible("#phone-panel"): t.click("#btnshare"); t.wait_for_timeout(500)
    known=t.evaluate("JSON.parse(localStorage.remote_approved).length")
    tg=t.locator("#phone-panel .pp-toggle")
    if tg.inner_text() != "Pause sharing": errs.append("toggle label: " + tg.inner_text())
    tg.click(); t.wait_for_timeout(300)
    if tg.inner_text() != "Resume sharing" or t.evaluate("JSON.parse(localStorage.remote_approved).length") != known: errs.append("paused: " + tg.inner_text())
    tg.click(); t.wait_for_timeout(1500)
    # Stop sharing (New code until Dec 2026): two clicks, then every approval goes and the link changes
    rn=t.locator("#phone-panel .pp-renew")
    if rn.inner_text() != "Stop sharing": errs.append("stop label: " + rn.inner_text())
    rn.click(); t.wait_for_timeout(200)
    print("Stop sharing, first click:", rn.inner_text(), "| approved:", t.evaluate("JSON.parse(localStorage.remote_approved).length"))
    if "Sure?" not in rn.inner_text() or t.evaluate("JSON.parse(localStorage.remote_approved).length") != known: errs.append("stop first click: " + rn.inner_text())
    rn.click(); t.wait_for_timeout(1500)
    if t.evaluate("(localStorage.remote_approved || '[]')") not in ("[]",) or t.text_content("#phone-panel .pp-link") == link or dialogs: errs.append(("stop second click", t.evaluate("localStorage.remote_approved"), dialogs))
    print("Stop sharing, second click: approved", t.evaluate("localStorage.remote_approved"), "| link changed:", t.text_content("#phone-panel .pp-link") != link)
print("errors:", errs)
