import os as _os  # paths: the repo's public/ folder; screenshots go to $E2E_OUT (default /tmp/timer-e2e)
HERE = _os.path.dirname(_os.path.abspath(__file__))
PUBLIC = _os.path.normpath(_os.path.join(HERE, '..', '..', 'public'))
OUTDIR = _os.environ.get('E2E_OUT', '/tmp/timer-e2e'); _os.makedirs(OUTDIR, exist_ok=True)
# The item's name on the timer goes when no item is left to show it for (Dec 2026: it stayed after
# Clear sheet and Reset show, and nothing on the timer could take it away). Mid show: Clear takes the
# live item's name away, Reset show with nothing to run leaves the screen empty, and run sheet mode
# off clears it even with an empty sheet. Standing by: the name follows a change of first item, and
# Clear takes it (and standby) away.
import os, mimetypes, json
from playwright.sync_api import sync_playwright
ROOT=PUBLIC; BASE="https://timer.sophtwhere.com/beta/"
SHEET={"title":"Day 1","perItem":20,"items":[{"id":"a","name":"Welcome","start":None,"duration":300},{"id":"b","name":"Keynote","start":None,"duration":1800},{"id":"c","name":"Panel","start":None,"duration":600}]}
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
with sync_playwright() as p:
    b=p.chromium.launch(args=["--no-proxy-server"])
    def open_pair():
        c=b.new_context(ignore_https_errors=True, viewport={"width":1440,"height":900})
        c.add_init_script("if(!localStorage.__s){localStorage.clear();localStorage.__s=1;localStorage.internetTimeError='0';localStorage.runsheet=%s}" % json.dumps(json.dumps(SHEET)))
        c.route("**/*",h)
        t=c.new_page(); t.on("pageerror", lambda e: errs.append("timer: "+str(e)))
        t.goto(BASE+"timer.html"); t.wait_for_timeout(1500)
        e=c.new_page(); e.on("pageerror", lambda x: errs.append("editor: "+str(x)))
        e.goto(BASE+"runsheet.html"); e.wait_for_timeout(1500)
        e.check("#active"); e.wait_for_timeout(500)
        return c, t, e
    shown=lambda t: t.text_content("#custom_message").strip()
    standby=lambda t: t.evaluate("document.documentElement.classList.contains('standby')")
    def clear(e): e.click("#clear-all"); e.wait_for_timeout(200); e.click(".ask button:has-text('Delete them all')"); e.wait_for_timeout(800)
    def reset(e, t): e.click("#btn-reset"); e.wait_for_timeout(200); e.click(".ask button:has-text('Reset the show')"); t.wait_for_timeout(1000)

    # Mid show
    c, t, e = open_pair()
    t.evaluate("runsheet.next()"); t.wait_for_timeout(300); t.evaluate("runsheet.next()"); t.wait_for_timeout(500)
    check("on the second item its name shows", shown(t) == "Keynote", shown(t))
    clear(e)
    check("Clear sheet mid show: the live item's name goes", shown(t) == "", shown(t))
    reset(e, t)
    check("Reset show with nothing to run: still no name, not standing by", shown(t) == "" and not standby(t), (shown(t), standby(t)))
    t.evaluate("processTimerApiMessage({cmd:'itemmessage', text:'Left over'})"); t.wait_for_timeout(200)
    e.uncheck("#active"); e.wait_for_timeout(500)
    check("run sheet mode off with an empty sheet clears a name left up", shown(t) == "", shown(t))
    c.close()

    # Standing by
    c, t, e = open_pair()
    reset(e, t)
    check("Reset show: standing by with the first item's name", shown(t) == "Welcome" and standby(t), (shown(t), standby(t)))
    e.evaluate("""() => { const s = JSON.parse(localStorage.runsheet); s.items = s.items.slice(1); localStorage.runsheet = JSON.stringify(s); }""")
    t.wait_for_timeout(800)
    check("first item deleted while standing by: the new first item's name", shown(t) == "Keynote" and standby(t), (shown(t), standby(t)))
    e.reload(); e.wait_for_timeout(1500)
    clear(e)
    check("Clear sheet while standing by: the name and standby go", shown(t) == "" and not standby(t), (shown(t), standby(t)))
    c.close()
    b.close()
print("errors:", errs)
