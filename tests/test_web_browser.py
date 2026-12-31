"""The browser version end to end: web-dist/ served on localhost in headless Chromium (Playwright), the JS server in
the tabs' worker (js/web/worker.js), with chess.com and lichess answered by fakes routed inside the browser. What the
Node tests can't reach: the real fetch and stream reading from a worker, OPFS, the page around it (adding a profile,
"Load older games", a site's "slow down", the errors), several tabs on one database, the one-time move from the
Python build's IndexedDB (which needs the network for Pyodide), and a review with WASM Stockfish against the desktop's.

Needs `pip install pytest playwright` and a Chromium it can launch (`playwright install chromium`, plus its system
libraries: `playwright install-deps chromium`), and Node >= 22.13 to build the site (scripts/build_web.js). Skips without
them. The one-time move also needs duckdb (legacy/make_fixture.py writes the Python build's data).

Chromium runs with the GPU off: under WSL it finds WSLg's GPU (/dev/dxg) and then never draws a frame, so
requestAnimationFrame and HTMLImageElement.decode() never resolve, and the page (which decodes the board's image
before its first route) waits forever on "Loading your profiles".
"""

import base64
import functools
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
pw = pytest.importorskip("playwright.sync_api")
DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"
STOCKFISH = ROOT / "bin" / ("stockfish.exe" if sys.platform == "win32" else "stockfish")
CHROMIUM_ARGS = ["--disable-gpu", "--disable-software-rasterizer"]
OUT = ROOT / "web-dist"
# the home screen drawn and shown: the splash (#boot) gone, which it waits for
READY = "document.documentElement.classList.contains('booted') && document.querySelector('#profiles .card.profile, #profiles .empty') && !/Loading/.test(document.querySelector('#profiles').textContent)"

PGN = (ROOT / "tests" / "fixtures" / "clocks.pgn").read_text().split("\n\n[Event")[0]
CHESSCOM = "https://api.chess.com/pub/player/"
CORS = {"Access-Control-Allow-Origin": "*"}     # no Access-Control-Expose-Headers: Retry-After stays unreadable, as on chess.com
LITE = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36"


def chesscom_months(user: str, months: dict) -> dict:
    """{'2026-09': n} -> {url: archive body} for `user`, n distinct games a month (the fixture's, renamed)."""
    pgn = PGN.replace("testuser", user)
    out = {}
    for key, n in months.items():
        y, m = key.split("-")
        out[f"{CHESSCOM}{user}/games/{y}/{m}"] = {"games": [
            {"url": f"https://www.chess.com/game/live/{y}{m}{i:03}", "pgn": pgn, "time_control": "180+2",
             "end_time": 1780000000 + int(y + m) * 100 + i, "rules": "chess", "time_class": "blitz",
             "white": {"username": "someone", "rating": 1500, "result": "win"},
             "black": {"username": user, "rating": 1480, "result": "checkmated"}} for i in range(n)]}
    out[f"{CHESSCOM}{user}/games/archives"] = {"archives": sorted(u for u in out)}
    return out


def lichess_games(user: str, n: int) -> list[dict]:
    pgn = PGN.replace("testuser", user)
    return [{"id": f"li{i:04}", "rated": True, "variant": "standard", "speed": "blitz", "createdAt": 1780000000000 + i * 86_400_000,
             "status": "mate", "winner": "white",
             "players": {"white": {"user": {"name": "someone", "id": "someone"}, "rating": 1500},
                         "black": {"user": {"name": user, "id": user}, "rating": 1480}},
             "clock": {"initial": 180, "increment": 2}, "pgn": pgn} for i in range(n)]


class Sites:
    """chess.com and lichess as the page's fetch sees them. `fail[url]` lists what to do the next times that URL is
    asked for instead of answering: "drop" (the connection fails) or a status code."""

    def __init__(self):
        self.chesscom: dict = {}
        self.lichess: dict[str, list] = {}
        self.fail: dict[str, list] = {}
        self.asked: list[str] = []

    def route(self, route):
        url = route.request.url
        self.asked.append(url)
        base = url.split("?")[0]
        todo = self.fail.get(base)
        if todo:
            what = todo.pop(0)
            return route.abort("internetdisconnected") if what == "drop" else route.fulfill(status=what, headers=CORS, body="{}")
        if base in self.chesscom:
            return route.fulfill(status=200, headers=CORS, content_type="application/json", body=json.dumps(self.chesscom[base]))
        m = re.match(r"https://lichess\.org/api/(user|games/user)/([^/?]+)", base)
        if m and m.group(2) in self.lichess:
            games = self.lichess[m.group(2)]
            if m.group(1) == "user":
                return route.fulfill(status=200, headers=CORS, content_type="application/json",
                                     body=json.dumps({"id": m.group(2), "count": {"all": len(games)}}))
            q = dict(p.split("=", 1) for p in url.split("?", 1)[1].split("&"))
            out = [g for g in games if int(q.get("since", 0)) <= g["createdAt"] <= int(q.get("until", 1 << 60))]
            if q.get("sort") == "dateDesc":
                out = out[::-1]
            out = out[:int(q.get("max", len(out)))]
            return route.fulfill(status=200, headers=CORS, content_type="application/x-ndjson",
                                 body="".join(json.dumps(g) + "\n" for g in out))
        route.fulfill(status=404, headers=CORS, body='{"message": "not found"}')


class _Handler(SimpleHTTPRequestHandler):
    """web-dist/ as scripts/build_web.js --serve serves it: never cached, the right types, no log."""
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm", ".js": "text/javascript",
                      ".mjs": "text/javascript", ".svg": "image/svg+xml", ".mp3": "audio/mpeg", ".webp": "image/webp"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *_):
        pass


@pytest.fixture(scope="module")
def site():
    node = node22()
    if node is None:
        pytest.skip("needs Node >= 22.13 to build the site")
    subprocess.run([node, str(ROOT / "scripts" / "build_web.js")], check=True, capture_output=True)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(_Handler, directory=str(OUT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}/"
    srv.shutdown()


@pytest.fixture(scope="module")
def pwr():
    with pw.sync_playwright() as p:
        yield p


@pytest.fixture(scope="module")
def browser(pwr):
    try:
        b = pwr.chromium.launch(args=CHROMIUM_ARGS)
    except Exception as e:  # noqa: BLE001
        pytest.skip(f"no Chromium to launch: {str(e).splitlines()[0]}")
    yield b
    b.close()


@pytest.fixture(scope="module")
def webkit(pwr):
    """Playwright's WebKit, for what an iPhone does differently. Its GL in software: under WSL it finds WSLg's GPU
    and hangs on the first page, as Chromium does (which runs with the GPU off). Needs `playwright install webkit`
    and its system libraries (`playwright install-deps webkit`); skips without them."""
    try:
        b = pwr.webkit.launch(env={**os.environ, "LIBGL_ALWAYS_SOFTWARE": "1"})
        b.new_page().close()
    except Exception as e:  # noqa: BLE001
        pytest.skip(f"no WebKit to launch: {str(e).splitlines()[0]}")
    yield b
    b.close()


@pytest.fixture(params=["chromium", "webkit"])
def engine(request):
    """(name, browser): the test runs in Chromium and in WebKit (as on an iPhone)."""
    return request.param, request.getfixturevalue("browser" if request.param == "chromium" else "webkit")


def phone_of(pwr, engine_name: str, **chromium_phone) -> dict:
    """New-context options for a phone: Playwright's iPhone 13 in WebKit, the given ones in Chromium."""
    if engine_name == "webkit":
        d = dict(pwr.devices["iPhone 13"])
        d.pop("default_browser_type", None)
        return d
    return chromium_phone


def throttle(ctx, page, engine_name: str, rate=4) -> None:
    """A slow phone's CPU (Chromium only: WebKit has no such switch)."""
    if engine_name == "chromium":
        ctx.new_cdp_session(page).send("Emulation.setCPUThrottlingRate", {"rate": rate})


@pytest.fixture
def app(site, browser):
    sites = Sites()
    ctx = browser.new_context(user_agent=LITE, viewport={"width": 1200, "height": 900})
    ctx.route(re.compile(r"https://(api\.chess\.com|lichess\.org)/.*"), sites.route)
    page = ctx.new_page()
    page.on("console", lambda m: m.type == "error" and print("console:", m.text))
    page.goto(site)
    page.wait_for_function("document.documentElement.classList.contains('booted') && document.querySelector('#profiles .empty') && !/Loading/.test(document.querySelector('#profiles').textContent)",
                           timeout=60_000)
    yield page, sites
    ctx.close()


def api(page, path: str, body=None):
    """The page's own fetch (through web/shim.js to the worker): (status, JSON)."""
    return page.evaluate("""async ([path, body]) => {
        const r = await fetch(path, body === null ? {} : { method: 'POST', body: JSON.stringify(body) });
        return [r.status, await r.json()];
    }""", [path, body])


def wait_job(page, timeout_s=600) -> dict:
    """api/status polled until the job and the queue are done."""
    for _ in range(timeout_s):
        s = api(page, "api/status")[1]
        if not (s.get("job") and s["job"]["status"] in ("queued", "running", "finishing")) and not s.get("queue"):
            return s
        page.wait_for_timeout(1000)
    raise TimeoutError(f"job still going after {timeout_s} s: {s}")


def add(page, source: str, user: str) -> None:
    if page.locator("#addcard").is_hidden():
        page.click("#b-addprofile")
    page.select_option("#addform select[name=source]", source)
    page.fill("#addform input[name=username]", user)
    page.click("#addform button[type=submit]")


def toast(page, text: str, timeout=60_000) -> None:
    page.wait_for_function("t => document.getElementById('toast').textContent.includes(t)", arg=text, timeout=timeout)


def test_a_chesscom_profile_a_page_at_a_time(app):
    page, sites = app
    sites.chesscom.update(chesscom_months("paged", {"2026-07": 15, "2026-08": 12, "2026-09": 10}))
    add(page, "chesscom", "paged")
    page.wait_for_url(re.compile(r"#/p/chesscom-paged$"), timeout=60_000)      # opens by itself once its games are in
    page.wait_for_function("/22 of 22 games/.test(document.getElementById('liststat').textContent)")
    assert "older ones not loaded yet" in page.text_content("#liststat")
    assert not any(u.endswith("/2026/07") for u in sites.asked)                # September and August make a page

    sites.fail[f"{CHESSCOM}paged/games/2026/07"] = ["drop"]                     # the connection drops: try again
    page.click("#b-older")
    page.wait_for_function("document.getElementById('b-older').textContent === 'Try again'", timeout=60_000)
    assert "Couldn't load older games: couldn't reach api.chess.com" in page.text_content("#older-note")
    page.click("#b-older")
    page.wait_for_function("/37 of 37 games/.test(document.getElementById('liststat').textContent)", timeout=60_000)
    assert page.locator("#older").is_hidden()                                   # July was the first month: nothing older


def test_a_lichess_profile_a_page_at_a_time(app):
    page, sites = app
    sites.lichess["pagedli"] = lichess_games("pagedli", 26)
    add(page, "lichess", "pagedli")
    page.wait_for_url(re.compile(r"#/p/lichess-pagedli$"), timeout=60_000)
    page.wait_for_function("/20 of 20 games/.test(document.getElementById('liststat').textContent)")
    page.click("#b-older")
    page.wait_for_function("/26 of 26 games/.test(document.getElementById('liststat').textContent)", timeout=60_000)
    assert page.locator("#older").is_hidden()


def test_a_429_is_waited_out_and_said(app):
    page, sites = app
    sites.chesscom.update(chesscom_months("slow", {"2026-09": 3}))
    sites.fail[f"{CHESSCOM}slow/games/archives"] = [429]
    add(page, "chesscom", "slow")
    page.wait_for_function("[...document.querySelectorAll('#profiles .meta')].some(m => /chess.com asked to slow down: trying again in 2 s/.test(m.textContent))",
                           timeout=30_000)
    page.wait_for_url(re.compile(r"#/p/chesscom-slow$"), timeout=60_000)


def test_failures_say_why_and_only_an_unknown_player_is_removed(app):
    page, sites = app
    add(page, "chesscom", "nobody")
    toast(page, "chess.com has no user called nobody")
    page.wait_for_function("!document.querySelector('#profiles .card.profile[data-id=chesscom-nobody]')")

    sites.chesscom.update(chesscom_months("dropped", {"2026-09": 3}))
    sites.fail[f"{CHESSCOM}dropped/games/2026/09"] = ["drop"]
    add(page, "chesscom", "dropped")
    toast(page, "Couldn't fetch dropped's games: couldn't reach api.chess.com")
    assert page.locator("#profiles .card.profile[data-id=chesscom-dropped]").count() == 1


def test_a_reload_keeps_the_games_and_the_count_played(app):
    page, sites = app
    sites.chesscom.update(chesscom_months("kept", {"2026-08": 12, "2026-09": 10}))
    sites.chesscom[f"{CHESSCOM}kept/stats"] = {"chess_blitz": {"record": {"win": 700, "loss": 600, "draw": 34}}}
    add(page, "chesscom", "kept")
    page.wait_for_url(re.compile(r"#/p/chesscom-kept$"), timeout=60_000)
    page.wait_for_function("/22 of 22 games · 1,334 played in all/.test(document.getElementById('liststat').textContent)")
    asked = len(sites.asked)
    page.goto(page.url.split("#")[0])                   # OPFS is written as the server writes: nothing to wait for
    page.wait_for_function("document.querySelector('#profiles .card.profile[data-id=chesscom-kept]')", timeout=60_000)
    assert "1,334 games" in page.text_content("#profiles .card.profile[data-id=chesscom-kept] .meta")
    page.click("#profiles .card.profile[data-id=chesscom-kept]")
    page.wait_for_function("/22 of 22 games/.test(document.getElementById('liststat').textContent)", timeout=60_000)
    # all from this browser: chess.com is only asked what every opening asks (new games since? the month list and
    # the latest month), never for the older months or the count again
    check = (f"{CHESSCOM}kept/games/archives", f"{CHESSCOM}kept/games/2026/09")
    assert [u for u in sites.asked[asked:] if u not in check] == []


def test_new_games_are_fetched_on_opening_with_no_click(app):
    page, sites = app
    sites.chesscom.update(chesscom_months("busy", {"2026-09": 3}))
    add(page, "chesscom", "busy")
    page.wait_for_url(re.compile(r"#/p/chesscom-busy$"), timeout=60_000)
    page.wait_for_function("/3 of 3 games/.test(document.getElementById('liststat').textContent)")
    wait_job(page)
    sites.chesscom.update(chesscom_months("busy", {"2026-09": 5}))     # two more played since
    page.goto(page.url.split("#")[0])
    card = "#profiles .card.profile[data-id=chesscom-busy]"
    page.wait_for_function(f"/5 games/.test(document.querySelector('{card} .meta')?.textContent)", timeout=60_000)
    assert page.locator(f"{card} .banner, {card} button").count() == 0     # no Fetch to press
    assert "2 not opened yet" in page.text_content(f"{card} .meta")
    s = wait_job(page)
    assert not any(j["kind"].startswith("analyse") for j in [s.get("job") or {"kind": ""}, *s.get("queue", [])])


def test_an_account_switch_moves_a_profiles_database_and_back(app):
    """sync's switch and release on SQLite WASM in OPFS: the databases aren't files there, so a profile's games.sqlite
    goes into .accounts/<who>/ table by table (Sync.copyDb) and comes back the same way."""
    page, sites = app
    sites.chesscom.update(chesscom_months("moved", {"2026-09": 4}))
    add(page, "chesscom", "moved")
    page.wait_for_url(re.compile(r"#/p/chesscom-moved$"), timeout=60_000)
    page.wait_for_function("/4 of 4 games/.test(document.getElementById('liststat').textContent)")
    wait_job(page)

    status, r = api(page, "api/sync/switch", {"user": "someone-else"})
    assert status == 200 and r.get("switched"), r
    assert "chesscom-moved" not in profile_ids(page)                 # set aside in .accounts/guest/ (the owner is
                                                                     # written by the first sync, not here)

    status, r = api(page, "api/sync/release", {})
    assert status == 200 and r.get("released"), r
    assert "chesscom-moved" in profile_ids(page)
    page.goto(page.url.split("#")[0] + "#/p/chesscom-moved")         # the games came back with their database
    page.wait_for_function("/4 of 4 games/.test(document.getElementById('liststat').textContent)", timeout=60_000)


def ready(page, timeout=60_000) -> None:
    page.wait_for_function(READY, timeout=timeout)


# 16 of the forks pack's stage 1 solved, so stage 2 is open too and the ladder opens on it, stage 1 peeking in on the left
OPEN_STAGE_TWO = """async () => {
    const k = (await (await fetch('api/puzzles/pack?id=forks')).json()).pack;
    for (const c of k.stages[0].puzzles.slice(0, 16))
        await fetch('api/puzzles/attempt', { method: 'POST', body: JSON.stringify({ id: c.id, solved: true, hinted: false, ms: 5000 }) });
    location.hash = '#/packs/forks';
}"""
FOCUS = "(document.querySelector('.scard.sel') || {dataset: {}}).dataset.n"


# what shows once the shelf and a pack's ladder are drawn
DRAWN = {"#/packs": ".card.pack", "#/packs/forks": ".scard.sel"}


def ladder(browser, site, init=None, **kw):
    ctx = browser.new_context(**kw)
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    page.goto(site)
    ready(page)
    page.evaluate(OPEN_STAGE_TWO)
    page.wait_for_selector(".scard[data-n='2'].sel", timeout=30_000)
    return ctx, page


def settled(page) -> None:
    """Until the track stops moving (a smooth scroll to a stage)."""
    page.wait_for_function("""() => new Promise(done => {
        const tr = document.querySelector('.sttrack'); let x = tr.scrollLeft, still = 0;
        const f = () => { still = tr.scrollLeft === x ? still + 1 : 0; x = tr.scrollLeft; still > 5 ? done(true) : requestAnimationFrame(f); };
        requestAnimationFrame(f);
    })""")


def back_to_ladder(page, n: str) -> None:
    """Back from a puzzle, until the ladder is drawn again (the one left behind is still in the page till then)."""
    page.evaluate("document.querySelector('.sttrack').dataset.old = 1")
    page.go_back()
    page.wait_for_function(f"!document.querySelector('.sttrack').dataset.old && {FOCUS} === '{n}'")


def test_only_the_stage_in_focus_opens_its_puzzles(site, browser):
    ctx, page = ladder(browser, site, viewport={"width": 1280, "height": 900})
    try:
        # a tile of stage 1, peeking in beside stage 2: the click brings stage 1 in and opens nothing
        box = page.locator(".scard[data-n='1'] .tile").nth(5).bounding_box()
        assert box["x"] > 0
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.wait_for_function(f"{FOCUS} === '1'")
        assert page.evaluate("location.hash") == "#/packs/forks"
        settled(page)
        box = page.locator(".scard[data-n='1'] .tile").nth(5).bounding_box()
        page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.wait_for_function("location.hash === '#/packs/forks/1/6'")     # in focus now: it opens
        back_to_ladder(page, "1")                                           # back on the stage looked at
        # no Start/Continue button: the tiles alone open puzzles. Tabbing to a tile of a stage not in focus scrolls
        # that stage in, and Enter then opens its puzzle
        assert page.locator(".scard button").count() == 0
        page.focus(".scard[data-n='2'] .tile.next")
        page.wait_for_function(f"{FOCUS} === '2'")
        assert page.evaluate("location.hash") == "#/packs/forks"
        page.keyboard.press("Enter")
        page.wait_for_function("location.hash === '#/packs/forks/2/1'")
        back_to_ladder(page, "2")
        # the arrow keys step a stage at a time, onto locked ones too, and stop at the ends
        page.evaluate("document.activeElement.blur()")
        for key, n in [("ArrowRight", "3"), ("ArrowRight", "4"), ("ArrowLeft", "3"), ("ArrowLeft", "2"), ("ArrowLeft", "1"), ("ArrowLeft", "1")]:
            page.keyboard.press(key)
            page.wait_for_function(f"{FOCUS} === '{n}'")
        settled(page)
        assert page.evaluate("location.hash") == "#/packs/forks"
    finally:
        ctx.close()


def test_solved_tiles_look_done_and_first_tries_get_a_star(site, browser):
    """Every solved puzzle looks done, first try or not; a first try has a faint star in its corner, the stage card
    counts them by its ring, a stage all of first tries gets a solid star. No totals in the ladder's solved count; the
    home's packs tile says how far the packs went in stages, the shelf's cards what each pack holds."""
    ctx, page = ladder(browser, site, viewport={"width": 1280, "height": 900})
    try:
        page.evaluate("""async () => {
            const post = (u, b) => fetch(u, { method: 'POST', body: JSON.stringify(b) });
            const forks = (await (await fetch('api/puzzles/pack?id=forks')).json()).pack, c = forks.stages[0].puzzles[16];
            await post('api/puzzles/attempt', { id: c.id, solved: false, hinted: false, ms: 5000 });   // a miss, then found
            await post('api/puzzles/solved', { id: c.id, clean: false });
            const mates = (await (await fetch('api/puzzles/pack?id=mate-in-one')).json()).pack;     // a stage of first tries
            for (const p of mates.stages[0].puzzles) await post('api/puzzles/attempt', { id: p.id, solved: true, hinted: false, ms: 5000 });
            location.hash = '#/packs';
        }""")
        page.wait_for_selector(".card.pack[data-go='#/packs/forks']")
        desc = lambda id: page.locator(f".card.pack[data-go='#/packs/{id}'] .desc").inner_text().strip()
        assert desc("forks") == "One piece hits two at once."            # the shelf: what each pack holds, played or not
        assert desc("pins") == "The piece in front can't move without losing the one behind."
        page.evaluate("location.hash = '#/'")
        page.wait_for_selector("#home:not(.hidden)")
        home = page.locator("#card-packs-desc").inner_text().strip()     # no pack done yet: what the packs are
        assert home == "Themed packs and a library", home
        page.evaluate("""async () => {      // the rest of Mate in one, all first try: a pack done, and perfect
            const post = (u, b) => fetch(u, { method: 'POST', body: JSON.stringify(b) });
            const mates = (await (await fetch('api/puzzles/pack?id=mate-in-one')).json()).pack;
            for (const s of mates.stages.slice(1)) for (const p of s.puzzles) await post('api/puzzles/attempt', { id: p.id, solved: true, hinted: false, ms: 5000 });
            location.hash = '#/packs'; await new Promise(r => setTimeout(r, 300)); location.hash = '#/';
        }""")
        page.wait_for_function("/perfect/.test(document.getElementById('card-packs-desc').textContent)")
        home = page.locator("#card-packs-desc").inner_text().strip()
        assert home == "1 pack perfect 👑", home                         # every pack done is perfect: just that

        page.evaluate("location.hash = '#/packs/forks'")
        page.wait_for_function("document.querySelectorAll('.scard[data-n=\"1\"] .tile.solved').length === 1")
        one = ".scard[data-n='1']"
        t = page.evaluate(f"""() => [...document.querySelectorAll("{one} .tile")].slice(0, 18).map(e =>
            [e.className.replace(/ ?(next|pressed)/g, '').trim(), !!e.querySelector('.star'), getComputedStyle(e).backgroundColor])""")
        assert all(c == "tile clean" and star for c, star, _ in t[:16]), t[:16]
        assert t[16][:2] == ["tile solved", False] and t[16][2] == t[0][2], t[16]      # done, the same fill, no star
        assert t[17][0] == "tile" and t[17][2] != t[0][2]
        assert page.locator(f"{one} .prog .firsts").inner_text().strip() == "16"
        assert page.locator(f"{one} .prog .firsts.all").count() == 0
        legend = page.locator(".legend").inner_text()
        assert "solved · " in legend and "first try" in legend and "miss" not in legend
        meta = page.locator(".ladhead .meta").inner_text()
        assert re.match(r"17 solved · 16 first try", meta), meta

        page.evaluate("location.hash = '#/packs/mate-in-one'")
        page.wait_for_selector(".scard[data-n='1'] .prog .firsts.all")
        assert "Stage complete" in page.locator(".scard[data-n='1'] .goal").inner_text()
        assert "👑" not in page.locator(".ladder").inner_text()
    finally:
        ctx.close()


# a finger's drag along the stage track, dx px in steps; then when it was let go, the stages lit since, and the one at
# rest in the middle once the track stops
TRACK_SWIPE_JS = """([dx, steps]) => new Promise(done => {
    const tr = document.querySelector('.sttrack'), r = tr.getBoundingClientRect(), x0 = r.left + r.width / 2, y0 = r.top + 120;
    const el = document.elementFromPoint(x0, y0), lit = [];
    const touch = (x, y) => ({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
    const fire = (type, x) => { const e = new Event(type, { bubbles: true, cancelable: true, composed: true });
        const now = type === 'touchend' ? [] : [touch(x, y0)];
        Object.defineProperties(e, { touches: { value: now }, targetTouches: { value: now }, changedTouches: { value: [touch(x, y0)] } });
        el.dispatchEvent(e); };
    new MutationObserver(ms => { for (const m of ms) if (m.target.classList.contains('sel') && !m.oldValue.includes('sel')) lit.push([m.target.dataset.n, performance.now()]); })
        .observe(tr, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    const middle = () => { const m = r.left + r.width / 2; return [...tr.children].reduce((a, b) => {
        const off = c => Math.abs(c.getBoundingClientRect().left + c.offsetWidth / 2 - m); return off(b) < off(a) ? b : a; }); };
    fire('touchstart', x0);
    let i = 0;
    const step = () => {
        fire('touchmove', x0 + dx * ++i / steps);
        if (i < steps) return setTimeout(step, 16);
        const lift = performance.now();
        fire('touchend', x0 + dx);
        let last = tr.scrollLeft, quiet = 0;
        const wait = () => { quiet = tr.scrollLeft === last ? quiet + 1 : 0; last = tr.scrollLeft;
            if (quiet < 10) return setTimeout(wait, 30);
            done({ lit: lit.map(([n, t]) => [n, t - lift]), rest: middle().dataset.n, sel: document.querySelector('.scard.sel').dataset.n }); };
        wait();
    };
    setTimeout(step, 16);
})"""


def test_a_swiped_stage_lights_as_the_finger_lifts_as_the_arrows_light_it(site, pwr, engine):
    """On a phone a swipe along the stages ends as the arrows do on a computer: the stage it goes to lights the moment
    the finger lifts, and the track glides to it. Past a fifth of a card it's the next stage; short of that, the same."""
    name, browser = engine
    ctx = browser.new_context(**phone_of(pwr, name, viewport={"width": 412, "height": 915}, device_scale_factor=2.6, is_mobile=True, has_touch=True, user_agent=LITE))
    page = ctx.new_page()
    try:
        page.goto(site)
        ready(page)
        page.evaluate(OPEN_STAGE_TWO)
        page.wait_for_selector(".scard[data-n='2'].sel", timeout=30_000)
        settled(page)
        for dx, to in [(200, "1"), (-40, "1"), (-200, "2"), (30, "2")]:     # right: the stage before; short: stays
            s = page.evaluate(TRACK_SWIPE_JS, [dx, 8])
            print(f"{name}: swipe {dx:+} px: lit {s['lit']}, at rest on {s['rest']}")
            assert s["rest"] == to and s["sel"] == to, s
            if s["lit"]:
                assert [n for n, _ in s["lit"]] == [to], f"lit on the way: {s['lit']}"
                assert s["lit"][0][1] < 30, f"stage {to} lit {s['lit'][0][1]:.0f} ms after the finger lifted"
        if name == "chromium":      # and a real finger (the browser's own touch handling, touch-action), a slow phone's
            cdp = ctx.new_cdp_session(page)
            cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 60, "y": 400}]})
            for x in range(90, 360, 30):
                cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": 400}]})
                page.wait_for_timeout(16)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            assert page.evaluate(f"{FOCUS}") == "1", "not lit as the finger lifted"
            settled(page)
            assert page.evaluate(f"{FOCUS}") == "1"
    finally:
        ctx.close()


# a puzzle on screen, its setup move played: then the solver's moves, each once the board is waiting for it, and the
# board's box (x, y, width, height) before the first and after the card has come up
PLAY_THE_SOLUTION = """async () => {
    const until = c => new Promise(r => { const t = setInterval(() => { if (c()) { clearInterval(t); r(); } }, 30); });
    const box = () => { const b = document.getElementById('boardbox').getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; };
    await until(() => pz.p && state.game && state.game.moves.length >= 1 && !state.exploring);
    const before = box();
    for (let i = 1; i < pz.p.moves.length; i += 2) {
        await until(() => state.game.moves.length === i && !state.exploring);
        puzzleMove(pz.p.moves[i].uci);
    }
    await until(() => pz.over === 'done');
    await new Promise(r => setTimeout(r, 300));
    return [before, box()];
}"""


def test_the_board_stays_still_as_a_puzzle_is_solved_on_a_phone(site, pwr, engine):
    """On a phone held upright the board takes the height the rows around it leave: once a puzzle is solved, Skip
    turns into "Next puzzle →", the themes and the game link come in, the daily's result card comes up. None of it may
    move the board (it did by a couple of pixels, the daily's card by 86), on a pack's puzzle, the next one, the daily.
    (WebKit reports no layout shifts: there, the board's box alone.)"""
    name, browser = engine
    ctx = browser.new_context(**phone_of(pwr, name, viewport={"width": 412, "height": 915}, device_scale_factor=2.6, is_mobile=True, has_touch=True, user_agent=LITE))
    page = ctx.new_page()
    try:
        page.goto(site)
        ready(page)
        throttle(ctx, page, name)
        # layout shifts, but the title row's: its counts come in after the first puzzle and widen with the numbers
        page.evaluate("""() => { window.shifted = 0;
            const title = n => n && n.closest && n.closest('.phead, .pzhead');
            new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.sources.some(s => s.node && !title(s.node))) window.shifted += e.value; })
                .observe({ type: 'layout-shift' }); }""")
        for name, go in [("a pack's first", "#/packs/forks/1/1"), ("the next", None), ("the daily", "#/daily")]:
            if go:
                page.evaluate(f"location.hash = '{go}'")
            else:
                page.click("#pzover [data-act=next]")
            page.wait_for_function("document.body.classList.contains('puzzle') && !!pz.p && !pz.done", timeout=30_000)
            page.evaluate("window.shifted = 0")
            before, after = page.evaluate(PLAY_THE_SOLUTION)
            assert after == before, f"{name} puzzle: the board moved from {before} to {after} as it was solved"
            assert page.evaluate("window.shifted") == 0, f"{name} puzzle: layout shift {page.evaluate('window.shifted')} as it was solved"
        assert page.locator("#pzover .dres [data-act=share]").count() == 1      # the daily's result, with its share button, on the card
    finally:
        ctx.close()


def test_on_a_phone_its_own_back_goes_where_the_back_button_did(site, pwr, engine):
    """An iPhone's Back in the header is a quiet arrow (its swipe is the main way back), and the history keeps to the levels the Back button
    goes by: Next and Skip take the puzzle's place, and back from any puzzle of a pack is its ladder. On a desktop (the
    app has no back of its own) the button stays."""
    name, browser = engine
    ctx = browser.new_context(**phone_of(pwr, name, viewport={"width": 412, "height": 915}, device_scale_factor=2.6, is_mobile=True, has_touch=True, user_agent=IPHONE))
    page = ctx.new_page()
    hash_is = lambda h: page.wait_for_function("h => location.hash === h", arg=h, timeout=30_000)
    try:
        page.goto(site)
        ready(page)
        for h in ["#/packs", "#/packs/forks", "#/packs/forks/1/1"]:
            page.evaluate(f"location.hash = '{h}'")
            hash_is(h)
        page.wait_for_function("document.body.classList.contains('puzzle') && !!pz.p", timeout=30_000)
        assert page.locator("#b-back").is_visible() and page.locator("#back-t").is_hidden()   # a quiet arrow
        assert page.locator("#b-home").is_visible()
        depth =page.evaluate("history.length")
        for n in (2, 3):
            # the puzzle the address names, on the board and waiting for a move (not the one before it, still
            # there while this one loads)
            page.wait_for_function("pz.hash === location.hash && state.game.moves.length > 0 && !state.exploring", timeout=30_000)
            page.click("#pz-next")                      # Skip: the next puzzle of the stage, in this one's place
            hash_is(f"#/packs/forks/1/{n}")
        assert page.evaluate("history.length") == depth
        for h in ["#/packs/forks", "#/packs", ""]:
            page.go_back()
            hash_is(h)
        desk = browser.new_context(viewport={"width": 1280, "height": 900})
        try:
            d = desk.new_page()
            d.goto(site + "#/packs/forks/1/1")
            d.wait_for_function("document.documentElement.classList.contains('booted') && document.body.classList.contains('puzzle') && !!pz.p", timeout=60_000)
            assert d.locator("#b-back").is_visible()
        finally:
            desk.close()
    finally:
        ctx.close()


# every frame the ladder is seen in, which stage sits in the middle of the track (with "~" when one is only near it)
FRAMES = """() => {
    window.seen = []; window.recording = true;
    const f = () => {
        const box = document.getElementById('pzpacksbox'), tr = box && box.querySelector('.sttrack');
        if (tr && box.offsetParent && getComputedStyle(box).visibility !== 'hidden') {
            const t = tr.getBoundingClientRect(), mid = t.left + t.width / 2;
            let best = null, gap = 1e9;
            for (const c of tr.children) { const r = c.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < gap) { gap = d; best = c.dataset.n; } }
            if (window.seen[window.seen.length - 1] !== best + (gap < 5 ? '' : '~')) window.seen.push(best + (gap < 5 ? '' : '~'));
        }
        if (window.recording) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
}"""


def test_a_ladder_opens_on_the_stage_you_are_at(site, pwr, engine):
    """Back from a puzzle, the ladder faces that puzzle's stage; opened from the shelf or home, the stage being worked
    on (here 2: 16 of stage 1 solved). From the first frame it's seen: no scroll there, no other stage on the way."""
    name, browser = engine
    ctx, page = ladder(browser, site, **phone_of(pwr, name, viewport={"width": 412, "height": 915}, device_scale_factor=2.6, is_mobile=True,
                                                 has_touch=True, user_agent=LITE))
    try:
        throttle(ctx, page, name)
        settled(page)

        def ladder_on(n, go):
            page.evaluate("document.querySelector('.sttrack') && (document.querySelector('.sttrack').dataset.old = 1)")
            page.evaluate(FRAMES)
            go()
            page.wait_for_function(f"location.hash === '#/packs/forks' && document.querySelector('.sttrack') && !document.querySelector('.sttrack').dataset.old && {FOCUS} === '{n}'", timeout=30_000)
            page.wait_for_timeout(500)
            seen = page.evaluate("window.recording = false, window.seen")
            assert seen == [n], f"the ladder showed {seen} on its way to stage {n}"

        def puzzle(h):
            page.evaluate(f"location.hash = '{h}'")
            page.wait_for_function("document.body.classList.contains('puzzle') && pz.hash === location.hash", timeout=30_000)

        for stage in ("1", "2", "1"):
            puzzle(f"#/packs/forks/{stage}/5")
            ladder_on(stage, page.go_back)                    # the phone's back: to the stage the puzzle is in
        page.evaluate("location.hash = '#/'")
        page.wait_for_function(READY)
        ladder_on("2", lambda: page.evaluate("location.hash = '#/packs/forks'"))   # from home: the stage being worked on
        page.evaluate("location.hash = '#/packs'")
        page.wait_for_selector(".card.pack[data-go='#/packs/forks']", timeout=30_000)
        ladder_on("2", lambda: page.click(".card.pack[data-go='#/packs/forks']"))      # from the shelf: the same
    finally:
        ctx.close()


IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36"


SEEN = {}     # phone -> (header height, board box): the same on both


@pytest.mark.parametrize("phone", ["iphone", "android"])
def test_swiping_right_goes_back_and_android_keeps_the_button(site, browser, phone):
    """A swipe right from anywhere goes back a level, as the phone's back does: not from the board, not from Safari's
    own strip along the left edge on an iPhone, not when it's mostly up or down, not when short. An iPhone's Back button
    is a quiet arrow, Android's has its word; the header is the same height either way, and so the board sits in the same place."""
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True,
                              user_agent=IPHONE if phone == "iphone" else PIXEL)
    if phone == "iphone":
        ctx.add_init_script(STANDALONE)     # its browser has its own swipe back, a home-screen app the page's
    page = ctx.new_page()
    try:
        page.goto(site)
        ready(page)
        for h in ["#/packs", "#/packs/forks", "#/packs/forks/1/1"]:
            page.evaluate(f"location.hash = '{h}'")
            page.wait_for_function("h => location.hash === h", arg=h)
            page.wait_for_selector(DRAWN.get(h, "body"))      # drawn before leaving: the swipe back's peek is its copy
        page.wait_for_function("document.body.classList.contains('puzzle') && pz.hash === location.hash && !state.exploring", timeout=30_000)
        assert page.evaluate("document.documentElement.classList.contains('pf-' + (navigator.userAgent.includes('iPhone') ? 'ios' : 'android'))")
        assert page.locator("#b-back").is_visible()                      # on an iPhone a quiet arrow
        header = page.locator("header").bounding_box()["height"]
        board = tuple(page.locator("#boardbox").bounding_box().values())
        print(f"{phone}: header {header} px, board {board}")
        SEEN[phone] = (header, board)
        assert len(set(SEEN.values())) == 1, f"the header or the board differ: {SEEN}"
        cdp = ctx.new_cdp_session(page)
        y = page.locator("#now").bounding_box()["y"] + 20

        peek = {}

        def swipe(x0, y0, dx, dy, steps=8):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": y0}]})
            for i in range(1, steps + 1):
                cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x0 + dx * i / steps, "y": y0 + dy * i / steps}]})
                page.wait_for_timeout(12)
            peek.update(page.evaluate(PEEK_JS))         # before letting go
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            page.wait_for_function("!document.documentElement.matches('.swiping, .swipeon')", timeout=5000)   # settled
            page.wait_for_timeout(50)
            return page.evaluate("location.hash")

        here = "#/packs/forks/1/1"
        assert swipe(60, y, 50, 0) == here                         # too short
        assert 0 < peek["main"] < 50 and peek["prev"] and peek["prev"]["ladder"], peek    # the screen went with it, the ladder under it
        assert page.locator("#swipeprev").count() == 0 and page.locator("main").bounding_box()["x"] == 0    # and back
        assert swipe(60, y, 150, 120) == here                      # more down than across
        assert peek["main"] == 0 and not peek["prev"], peek
        b = page.locator("#boardbox").bounding_box()
        assert swipe(b["x"] + 40, b["y"] + b["height"] / 2, 200, 0) == here     # on the board: a move, not a way back
        assert peek["main"] == 0 and not peek["prev"], peek
        assert swipe(60, y, 180, 20) == "#/packs/forks"            # back to the ladder
        assert peek["main"] > 100 and peek["prev"]["ladder"] and -390 * .3 < peek["prev"]["x"] < 0 and .5 < peek["prev"]["opacity"] < 1, peek
        page.wait_for_selector(".scard.sel", timeout=30_000)
        page.wait_for_timeout(500)
        tr = page.locator(".sttrack").bounding_box()
        assert swipe(60, tr["y"] + 120, 200, 0) == "#/packs/forks"  # on the stages: that's the stages' own swipe
        legend = page.locator(".legend").bounding_box()
        assert swipe(60, legend["y"] + 5, 200, 0) == "#/packs"     # off them: back to the shelf
        assert swipe(60, 400, 200, 0) in ("", "#/")                 # and home
        assert swipe(60, 400, 200, 0) in ("", "#/")                 # nowhere further: it stays
    finally:
        ctx.close()


# an iPhone's home-screen app (Safari's navigator.standalone): the page's own swipe back is only there
STANDALONE = "Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })"


# mid-swipe: how far the screen has gone with the finger, and the screen gone back to peeking in under it (where,
# how dimmed, and whether it is a pack's stages)
PEEK_JS = """() => {
    const prev = document.getElementById('swipeprev');
    return { main: Math.round(document.querySelector('body > main').getBoundingClientRect().x),
             prev: prev && { x: prev.getBoundingClientRect().x, opacity: +getComputedStyle(prev).opacity, ladder: !!prev.querySelector('.scard') } };
}"""


# a finger's swipe in the page itself (WebKit has no touch input to drive from outside): touch events at the element
# under the start, every 12 ms; the hash once it has settled, whether anything cancelled a move (that would stop a
# scroll), and the peek (PEEK_JS) after each move
SWIPE_JS = """([x0, y0, dx, dy, steps]) => new Promise(done => {
    const el = document.elementFromPoint(x0, y0), peek = """ + PEEK_JS + """;
    // (WPE's WebKit has no Touch constructor: an event of the touch type carrying the same fields)
    const touch = (x, y) => ({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y });
    let blocked = false, seen = [];
    const fire = (type, x, y) => { const e = new Event(type, { bubbles: true, cancelable: true, composed: true });
        const now = type === 'touchend' ? [] : [touch(x, y)];
        Object.defineProperties(e, { touches: { value: now }, targetTouches: { value: now }, changedTouches: { value: [touch(x, y)] } });
        el.dispatchEvent(e); blocked = blocked || e.defaultPrevented; };
    fire('touchstart', x0, y0);
    let i = 0;
    const step = () => {
        i++;
        fire('touchmove', x0 + dx * i / steps, y0 + dy * i / steps);
        requestAnimationFrame(() => {      // (the screen moves once a frame)
        seen.push(peek());
        if (i < steps) setTimeout(step, 12);
        else {      // then the hash once it has settled (sliding off, then a history step: it takes a moment), or after 3 s
            const t0 = performance.now();
            fire('touchend', x0 + dx, y0 + dy);
            const wait = () => !document.documentElement.matches('.swiping, .swipeon') || performance.now() - t0 > 3000
                ? done({ hash: location.hash, blocked, seen, prev: !!document.getElementById('swipeprev') }) : setTimeout(wait, 20);
            wait();
        }
        });
    };
    setTimeout(step, 12);
})"""


def test_on_an_iphone_a_swipe_right_goes_back_in_webkit(site, pwr, webkit):
    """The swipe right in WebKit, as on an iPhone: from anywhere but the board and the stages; not short, not mostly down; never blocking a scroll; the screen follows the finger, the
    ladder it goes back to peeking in under it. As a home-screen app from anywhere; in Safari itself not from the left
    edge, which is Safari's own swipe back's (the two together both moved)."""
    ctx = webkit.new_context(**phone_of(pwr, "webkit"))
    page = ctx.new_page()
    try:
        page.goto(site)
        ready(page)
        page.evaluate("location.hash = '#/packs/forks'")
        page.wait_for_selector(".scard.sel", timeout=30_000)
        legend = page.locator(".legend").bounding_box()
        edge = page.evaluate("swipeEdge()")
        assert edge >= 50
        r = page.evaluate(SWIPE_JS, [edge - 10, legend["y"] + 5, 200, 0, 8])      # from the edge: Safari's
        assert r["hash"] == "#/packs/forks" and not r["prev"] and all(s["main"] == 0 and not s["prev"] for s in r["seen"]), r
        r = page.evaluate(SWIPE_JS, [edge + 10, legend["y"] + 5, 200, 0, 8])      # from further in: the page's
        assert r["hash"] == "#/packs" and not r["prev"], r
    finally:
        ctx.close()
    ctx = webkit.new_context(**phone_of(pwr, "webkit"))
    ctx.add_init_script(STANDALONE)
    page = ctx.new_page()
    try:
        page.goto(site)
        ready(page)
        for h in ["#/packs", "#/packs/forks", "#/packs/forks/1/1"]:
            page.evaluate(f"location.hash = '{h}'")
            page.wait_for_function("h => location.hash === h", arg=h)
            page.wait_for_selector(DRAWN.get(h, "body"))      # drawn before leaving: the swipe back's peek is its copy
        page.wait_for_function("document.body.classList.contains('puzzle') && pz.hash === location.hash && !state.exploring", timeout=60_000)
        assert page.evaluate("document.documentElement.classList.contains('pf-ios')")
        assert page.locator("#b-back").is_visible() and page.locator("#back-t").is_hidden()
        swipe =lambda x, y, dx, dy, steps=8: page.evaluate(SWIPE_JS, [x, y, dx, dy, steps])
        y = page.locator("#now").bounding_box()["y"] + 20
        here = "#/packs/forks/1/1"
        r = swipe(60, y, 50, 0)            # short: back in place
        assert r["hash"] == here and not r["prev"], r
        r = swipe(60, y, 150, 120)         # mostly down: a scroll, left alone
        assert r["hash"] == here and not r["blocked"] and all(s["main"] == 0 and not s["prev"] for s in r["seen"]), r
        b = page.locator("#boardbox").bounding_box()
        assert swipe(b["x"] + 40, b["y"] + b["height"] / 2, 200, 0)["hash"] == here      # on the board
        r = swipe(60, y, 180, 20)
        assert r["hash"] == "#/packs/forks" and r["blocked"] and not r["prev"], r     # (nothing scrolls under a swipe)
        mid, last = r["seen"][3], r["seen"][-1]     # the screen with the finger, the ladder coming in under it
        assert 0 < mid["main"] < last["main"] and 100 < last["main"] <= 180 and last["prev"]["ladder"], r["seen"]
        assert mid["prev"]["x"] < last["prev"]["x"] < 0 and mid["prev"]["opacity"] < last["prev"]["opacity"] < 1, r["seen"]
        page.wait_for_selector(".scard.sel", timeout=30_000)
        tr = page.locator(".sttrack").bounding_box()
        assert swipe(60, tr["y"] + 120, 200, 0)["hash"] == "#/packs/forks"            # on the stages
        legend = page.locator(".legend").bounding_box()
        assert swipe(60, legend["y"] + 5, 200, 0)["hash"] == "#/packs"
    finally:
        ctx.close()


def test_the_home_mark_shows_no_ring_when_tapped(site, pwr, engine):
    """Tapped away from home, the Home mark goes in a little and comes back, and nothing else: no border, outline or
    focus ring in any frame after (a white 1 px border faded out over it, going home)."""
    name, browser = engine
    ctx = browser.new_context(**phone_of(pwr, name, viewport={"width": 390, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True, user_agent=PIXEL))
    page = ctx.new_page()
    try:
        page.goto(site + "#/packs")
        page.wait_for_function("document.documentElement.classList.contains('booted') && !!document.querySelector('.card.pack')", timeout=60_000)
        page.evaluate("""() => { window.frames_ = []; const a = document.getElementById('b-home'), t0 = performance.now();
            const f = () => { const s = getComputedStyle(a);
                window.frames_.push({ border: s.borderTopColor, outline: s.outlineStyle, focus: a.matches(':focus-visible'), pressed: a.classList.contains('pressed') });
                if (performance.now() - t0 < 600) requestAnimationFrame(f); };
            requestAnimationFrame(f); }""")
        # a finger stays down a moment, tap() lets go at once: the press first, then the tap
        page.evaluate("document.getElementById('b-home').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))")
        page.wait_for_timeout(80)
        page.tap("#b-home")
        page.wait_for_timeout(800)
        frames = page.evaluate("window.frames_")
        assert page.evaluate("location.hash") in ("", "#/")
        assert {f["border"] for f in frames} == {"rgba(0, 0, 0, 0)"}, {f["border"] for f in frames}
        assert {f["outline"] for f in frames} == {"none"} and not any(f["focus"] for f in frames)
        assert any(f["pressed"] for f in frames), "no press-in"
    finally:
        ctx.close()


DANISH = "#/openings/train?o=e2e4,e7e5,d2d4,e5d4,c2c3,d4c3,f1c4,c3b2,c1b2&c=white&l="
OT_MINE = "() => !ot.busy && !ot.wrong && ot.pos && (ot.pos.mine || ot.pos.end)"


DANISH_LAST = "white|e2e4 e7e5 d2d4 e5d4 c2c3 d4c3 f1c4 c3b2 c1b2"
SAVED = "ot.sending.then(() => fetch('api/trainer/progress')).then(r => r.json()).then(d => d.progress)"     # what the data folder has


def lesson(browser, site, line: str):
    """A lesson of the Danish open, animations at their fastest: (context, page)."""
    ctx = browser.new_context(user_agent=LITE, viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    page.goto(site)
    ready(page)
    page.evaluate("h => { setAnimSpeed(3); location.hash = h; }", DANISH + line)
    page.wait_for_function("l => typeof ot !== 'undefined' && ot.started && ot.g && ot.g.line.id === l", arg=line, timeout=60_000)
    return ctx, page


def click_move(page, uci: str) -> None:
    """A move as a player makes it: the piece's square clicked, its legal squares shown, then where it goes."""
    box = page.locator("#boardbox").bounding_box()
    s = box["width"] / 8
    for n, sq in enumerate((uci[:2], uci[2:4])):
        page.mouse.click(box["x"] + ("abcdefgh".index(sq[0]) + .5) * s, box["y"] + (8.5 - int(sq[1])) * s)
        if n == 0:
            page.wait_for_function("u => (state.legal || []).some(x => x.startsWith(u))", arg=uci, timeout=5000)


def play_line(page, until: str | None = None, wrong: dict | None = None) -> None:
    """The lesson's moves clicked, up to your move `until` (not played) or the end; wrong: {ply: a move to play there first}."""
    while True:
        page.wait_for_function(OT_MINE, timeout=30_000)
        n, m = page.evaluate("[state.game.moves.length, (ot.g.line.moves[state.game.moves.length] || {}).uci]")
        if m is None or m == until:
            return
        if wrong and n in wrong:
            click_move(page, wrong.pop(n))
            page.wait_for_function("ot.wrong", timeout=60_000)
            page.click("#otbox .otbtns button:has-text('Try again'), #otbox button:has-text('Try again')")
            page.wait_for_function("n => !ot.wrong && state.game.moves.length === n && ot.pos.mine", arg=n)
        click_move(page, m)
        page.wait_for_function("n => state.game.moves.length > n", arg=n, timeout=10_000)


def test_a_lesson_takes_en_passant_from_the_board(site, browser):
    """The Danish's 10.exd6 e.p. clicked on the board: the page's own positions have the en passant square (they had
    none, so the lesson could not be finished, and the position copied from it had lost the move)."""
    ctx, page = lesson(browser, site, "danish-3-nf6-ne4")
    try:
        play_line(page, until="e5d6")
        assert page.evaluate("currentFen().split(' ')[3]") == "d6"
        click_move(page, "e5d6")
        page.wait_for_function("state.game.moves.some(m => m.uci === 'e5d6')")
        assert not page.evaluate("!!parseFen(state.game.moves.find(m => m.uci === 'e5d6').fen).d5")
        # only where a pawn may really take: none beside it, or the king left in check
        ep = "([f, u]) => applyMove(f, u).fen.split(' ')[3]"
        for fen, uci, want in [
            ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e2e4", "-"),
            ("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1", "e2e4", "e3"),
            ("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1", "e2e3", "-"),
            ("8/8/8/8/k2p3R/8/4P3/4K3 w - - 0 1", "e2e4", "-"),
        ]:
            assert page.evaluate(ep, [fen, uci]) == want, (fen, uci)
    finally:
        ctx.close()


def test_a_mistake_in_a_replay_is_taken_back_and_a_flawless_one_gets_a_star(site, browser):
    """Learn, then the replay from memory: a mistake is put right on the spot and the line goes on to its end (finished, a
    tick); the replay again with none is flawless (a star). A strange move of theirs says why, in both."""
    ctx, page = lesson(browser, site, "danish-3-nf6-d5")
    try:
        play_line(page, until="f6")      # (no such move: to the end)
        page.click("#otbox button:has-text('Replay it from memory')")
        page.wait_for_function("ot.g.phase === 'replay' && state.game.moves.length === 0")
        nth = page.evaluate("ot.g.line.moves.findIndex((m, i) => i > 10 && i % 2 === 0)")
        play_line(page, until="d5f6", wrong={nth: "d1h5"})
        assert "best way out of the check" in page.text_content("#otbox")
        play_line(page)
        assert "Line finished" in page.text_content("#otbox") and "one mistake" in page.text_content("#otbox")
        assert page.evaluate(SAVED) == {"last": DANISH_LAST, "line:danish-3-nf6-d5": "through"}
        page.click("#otbox button:has-text('Replay for flawless')")
        page.wait_for_function("state.game.moves.length === 0")
        play_line(page)
        assert "Flawless" in page.text_content("#otbox")
        assert page.evaluate(SAVED) == {"last": DANISH_LAST, "line:danish-3-nf6-d5": "flawless"}
        page.click("#otbox button:has-text('All lines')")
        page.wait_for_selector(".ogline .ogtick .star", state="attached", timeout=30_000)
        assert page.evaluate("`1 of ${ogAt().lines.length}`") in page.evaluate("otDone(ogAt())")
    finally:
        ctx.close()


def test_a_position_is_analysed_and_the_lesson_goes_on_where_it_was(site, browser):
    """The menu's Analyse this position, mid-lesson, at a mistake and in Practice: the sandbox has the position on the board,
    moves played there and a visit to Settings change nothing, and Back returns to the same move of the same line."""
    ctx, page = lesson(browser, site, "danish-3-nf6-d5")
    was = "JSON.stringify([location.hash, state.game.moves.map(m => m.uci), state.ply, state.flipped, ot.mode, ot.g && ot.g.phase, ot.slips.length, !!ot.wrong, ot.msg])"

    def there_and_back(label, move=None):
        before, fen = page.evaluate(was), page.evaluate("currentFen()")
        page.click("#otbox .otdots")
        page.click("#otbox .otmenu button:has-text('Analyse this position')")
        page.wait_for_function("state.game && state.game.sandbox")
        assert page.evaluate("currentFen()") == fen
        assert page.text_content("#back-t").strip() == label
        if move:
            click_move(page, move)
            page.wait_for_function("f => currentFen() !== f", arg=fen)
            page.evaluate("location.hash = '#/settings'")
            page.wait_for_selector("#settings:not(.hidden)")
            page.click("#b-back")
            page.wait_for_function("state.game && state.game.sandbox")
        page.click("#b-back")
        page.wait_for_function("state.game && state.game.otrain && ot.started")
        assert page.evaluate(was) == before

    try:
        play_line(page, until="d1d8")
        n = page.evaluate("state.game.moves.length")
        there_and_back("Lesson", "a2a3")
        click_move(page, "a2a3")
        page.wait_for_function("ot.wrong", timeout=60_000)
        there_and_back("Lesson")
        page.click("#otbox button:has-text('Try again')")
        page.wait_for_function("n => !ot.wrong && state.game.moves.length === n && ot.pos.mine", arg=n)
        play_line(page)
        assert "End of the line" in page.text_content("#otbox")
        there_and_back("Lesson")
        page.evaluate("location.hash = otHash(ot.opening, 'practice')")
        page.wait_for_function("ot.started && ot.mode === 'test' && ot.pos && ot.pos.mine && !ot.busy", timeout=60_000)
        there_and_back("Practice", "a2a3")
        # left for good: nothing is kept
        page.evaluate("location.hash = '#/'")
        page.wait_for_function("!ot.kept")
    finally:
        ctx.close()


def drill(browser, site, ending: str):
    """The page on a fresh drill of `ending`."""
    page = browser.new_context(user_agent=DESKTOP, viewport={"width": 1400, "height": 950}).new_page()
    page.goto(f"{site}#/drills/{ending}")
    page.wait_for_function("document.documentElement.classList.contains('booted') && dr.drill && state.game && state.game.drill", timeout=60_000)
    return page


def drill_best(page) -> str:
    """The table's best move in the position on the board."""
    return page.evaluate("""async () => (await (await fetch('api/drills/line', { method: 'POST',
        body: JSON.stringify({ ending: dr.drill.ending, fen: currentFen() }) })).json()).moves[0].uci""")


def drill_play(page) -> None:
    """The best move from the board, and the defender's reply."""
    n = page.evaluate("state.game.moves.length")
    click_move(page, drill_best(page))
    page.wait_for_function("n => !dr.busy && state.game.moves.length === n + 2", arg=n, timeout=20_000)


def drill_give_up(page) -> None:
    page.click("[data-d=menu]")
    page.click("[data-d=give]")


def drill_title(page) -> str:
    return page.inner_text(".dsay h3")


def drill_move(page, test: str) -> str:
    """The first legal move whose answer from the page's own server passes `test` (JS, d the answer)."""
    return page.evaluate(f"""async () => {{ for (const u of await legalFor(currentFen())) {{
        const d = await (await fetch('api/drills/move', {{ method: 'POST', body: JSON.stringify({{ ending: dr.drill.ending,
            level: dr.drill.level, fens: [...dr.fens, applyMove(currentFen(), u).fen] }}) }})).json();
        if ({test}) return u; }} return null; }}""")


def test_stepping_back_in_a_drill_leaves_it_playable(site, browser):
    """Back through the moves and forward to the last position: your next move is played."""
    page = drill(browser, site, "KRK")
    drill_play(page)
    for _ in range(2):
        page.keyboard.press("ArrowLeft")
    assert page.evaluate("state.ply") == 0
    for _ in range(2):
        page.keyboard.press("ArrowRight")
    drill_play(page)
    assert page.evaluate("[state.ply, dr.over]") == [4, False]
    page.context.close()


def test_a_drill_thats_over_says_so_instead_of_dropping_your_move(site, browser):
    """Given up with a piece picked up, then back and forward to the last position: the piece is put down, no piece
    can be picked up any more, and the page says why."""
    page = drill(browser, site, "KRK")
    drill_play(page)
    uci = drill_best(page)
    box = page.locator("#boardbox").bounding_box()
    size = box["width"] / 8
    page.mouse.click(box["x"] + (ord(uci[0]) - 97 + .5) * size, box["y"] + (8 - int(uci[1]) + .5) * size)
    assert page.evaluate("state.sel") == uci[:2]
    drill_give_up(page)
    page.wait_for_function("dr.over")
    assert page.evaluate("state.sel") is None
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowRight")
    assert page.evaluate("[state.ply, state.game.moves.length]") == [2, 2]
    page.mouse.click(box["x"] + (ord(uci[0]) - 97 + .5) * size, box["y"] + (8 - int(uci[1]) + .5) * size)
    toast(page, "This one is over")
    assert page.evaluate("[state.sel, state.game.moves.length]") == [None, 2]
    page.click("[data-d=next]")
    page.wait_for_function("!dr.over && !state.game.moves.length", timeout=20_000)
    drill_play(page)
    page.context.close()


def test_looking_back_in_a_drill_says_so_and_leads_back(site, browser):
    """Stepped back, the panel and the board say so; the button and a press on the board both return to your move."""
    page = drill(browser, site, "KRK")
    drill_play(page)
    page.click("[data-d=prev]")
    assert drill_title(page) == "Looking back at move 1"
    assert page.is_visible("#dlook")
    page.click("[data-d=end]")
    assert [drill_title(page), page.evaluate("state.ply"), page.is_visible("#dlook")] == ["Your move", 2, False]
    page.click("[data-d=prev]")
    page.click("[data-d=prev]")
    assert drill_title(page) == "Looking back at the start"
    page.click("#boardbox")
    assert page.evaluate("state.ply") == 2
    drill_play(page)
    page.context.close()


def test_a_missed_drill_shows_the_mistake_then_the_better_move(site, browser):
    """A queen given away: the result, where it went wrong, the better move as an arrow, played out, and back. Then the
    same position again, which goes on no record."""
    page = drill(browser, site, "KQK")
    uci = drill_move(page, "d.result === 'piece_lost'")
    if not uci:      # no square beside the king to put it on: one move on
        drill_play(page)
        uci = drill_move(page, "d.result === 'piece_lost'")
    assert uci, "no move gave the queen away"
    start, moves = page.evaluate("[state.game.start_fen, state.game.moves.length]")
    click_move(page, uci)
    page.wait_for_function("dr.over && dr.acked", timeout=20_000)
    played = page.evaluate("dr.status.played")
    assert drill_title(page) == "The king took your queen"
    page.click("[data-d=mistake]")
    assert drill_title(page) == f"Move {moves // 2 + 1} was the mistake"
    assert page.evaluate("state.ply") == moves + 1
    page.click("[data-d=better]")
    page.wait_for_function("drillView() === 'better'")
    assert page.evaluate("state.ply") == moves
    assert page.locator("#arrows *").count() > 0
    page.click("[data-d=line]")
    page.wait_for_function("state.variation && state.ply > state.variation.basePly + 1", timeout=10_000)
    page.click("[data-d=end]")
    assert drill_title(page) == "The king took your queen"
    page.click("[data-d=again]")
    assert page.evaluate("[state.game.start_fen, state.game.moves.length, dr.over]") == [start, 0, False]
    assert page.inner_text(".dfree") == "Not counted"
    drill_play(page)
    drill_give_up(page)
    page.wait_for_function("dr.over")
    assert "wasn't counted" in page.inner_text(".dstand")
    page.wait_for_timeout(300)
    assert page.evaluate("async () => (await (await fetch('api/drills/status?ending=KQK')).json()).played") == played
    page.context.close()


def test_a_given_up_drill_can_be_played_on_uncounted(site, browser):
    page = drill(browser, site, "KQK")
    drill_play(page)
    drill_give_up(page)
    page.wait_for_function("dr.over && dr.acked", timeout=20_000)
    assert drill_title(page) == "You gave up"
    played = page.evaluate("dr.status.played")
    page.click("[data-d=keep]")
    assert [drill_title(page), page.inner_text(".dfree")] == ["Your move", "Not counted"]
    for _ in range(20):
        if page.evaluate("dr.over"):
            break
        click_move(page, drill_best(page))
        page.wait_for_function("!dr.busy", timeout=20_000)
    assert page.evaluate("dr.result") == "solved"
    page.wait_for_timeout(300)
    assert page.evaluate("async () => (await (await fetch('api/drills/status?ending=KQK')).json()).played") == played
    page.context.close()


def test_a_drills_board_stays_put_on_a_phone(site, browser):
    """Upright, the board keeps its place and size as the panel changes under it; on its side it all fits. Neither way
    does the page scroll sideways."""
    for w, h in ((390, 844), (844, 390)):
        page = browser.new_context(user_agent=DESKTOP, viewport={"width": w, "height": h}).new_page()
        page.goto(f"{site}#/drills/KRK")
        page.wait_for_function("document.documentElement.classList.contains('booted') && dr.drill && state.game && state.game.drill", timeout=60_000)
        place = """() => { const r = document.getElementById('boardbox').getBoundingClientRect();
            return [r.left, r.top + scrollY, r.width, r.height].map(Math.round); }"""
        at = page.evaluate(place)
        assert at[2] == at[3] and at[2] >= 300, at
        if h < w:
            assert at[1] + at[3] <= h, at
        drill_play(page)
        page.click("[data-d=prev]")
        assert page.evaluate(place) == at
        page.click("[data-d=end]")
        drill_give_up(page)
        page.wait_for_function("dr.over")
        assert page.evaluate(place) == at
        assert page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 0
        page.context.close()


def test_after_a_sign_in_the_page_stays_on_the_site(site, browser):
    """Back from Lichess or Google (?account=...), the account's data comes in and the screen is drawn again: that stepped
    the history back, out of the site to the sign-in page."""
    ctx = browser.new_context(user_agent=LITE)
    try:
        user = {"id": "u1", "identities": [{"provider": "lichess", "name": "tester"}], "progress_lines": 0, "consent_version": "2026-11-04"}
        sent = []
        ctx.route("**/account/me", lambda r: r.fulfill(json={"user": user, "providers": [{"id": "lichess", "name": "Lichess"}]}))
        ctx.route("**/account/progress", lambda r: sent.append(1) or r.fulfill(json={"files": {"lesson_progress.jsonl": ['{"id": "line:danish-3-bb4", "ts": 5, "v": "flawless"}']}}))
        page = ctx.new_page()
        page.goto(site + "privacy.html")      # stands in for the sign-in page
        page.goto(site + "?account=signed-in")
        ready(page)
        # agreed to an earlier policy: told what the account keeps now, and nothing sent before that; told once
        page.wait_for_selector("#account button:has-text('OK')", timeout=30_000)
        page.wait_for_timeout(2500)
        assert "opening lessons now sync" in page.text_content("#account") and not sent
        page.click("#account button:has-text('OK')")
        page.wait_for_function("typeof hist !== 'undefined' && fetch('api/trainer/progress').then(r => r.json()).then(d => !!d.progress['line:danish-3-bb4'])", timeout=30_000)
        page.wait_for_timeout(1500)
        assert "privacy" not in page.url and "account=" not in page.url, page.url
        page.reload()
        ready(page)
        page.wait_for_timeout(1500)
        assert not page.evaluate("document.getElementById('account').open")
    finally:
        ctx.close()


def test_lessons_learned_before_they_were_kept_in_the_account_move_in(site, browser):
    """What the browser alone had (localStorage) goes to the data folder, which syncs, the first time the trainer opens,
    and leaves localStorage only once it's there; the list shows it at once, and again after a reload."""
    ctx = browser.new_context(user_agent=LITE, viewport={"width": 1280, "height": 900})
    try:
        page = ctx.new_page()
        page.goto(site)
        ready(page)
        page.evaluate("""last => { localStorage.otThrough = '{"danish-3-bb4":2,"danish-3-nf6-d5":1}'; localStorage.otGuided = '{"danish-3-nf6-d5":1}';
            localStorage.otMisses = '{"e2e4e7e5|white|e2e4 e7e5":2}'; localStorage.otLast = last; }""", DANISH_LAST)
        want = {"last": DANISH_LAST, "line:danish-3-bb4": "through", "line:danish-3-nf6-d5": "flawless", "miss:e2e4e7e5|white|e2e4 e7e5": "2"}
        old = "['otThrough', 'otGuided', 'otMisses', 'otLast', 'otUnsent'].filter(k => localStorage.getItem(k) !== null)"
        # the data folder can't be written: nothing is lost
        page.evaluate("""window.fetch0 = window.fetch; window.fetch = (u, i) => String(u).includes('trainer/progress') ? Promise.reject(new Error('down')) : window.fetch0(u, i);
            location.hash = '#/openings/train'""")
        page.wait_for_function("typeof ot !== 'undefined' && ot.failed", timeout=60_000)
        assert len(page.evaluate(old)) == 4
        page.evaluate("window.fetch = window.fetch0; ot.again()")
        page.wait_for_selector(".otcont", timeout=60_000)
        assert "Danish Gambit" in page.text_content(".otcont") and "2 of 33" in page.text_content(".otcont")
        assert page.evaluate(SAVED) == want and page.evaluate(old) == []
        page.reload()
        page.wait_for_selector(".otcont", timeout=60_000)
        assert "2 of 33" in page.text_content(".otcont")
        # learned on another device, and here by a sync: the list says so
        page.evaluate("""fetch('api/trainer/progress', { method: 'POST', body: JSON.stringify({ set: { 'line:danish-3-qe7': 'through' } }) })
            .then(() => window.dispatchEvent(new CustomEvent('progresssynced', { detail: {} })))""")
        page.wait_for_function("document.querySelector('.otcont').textContent.includes('3 of 33')", timeout=10_000)
    finally:
        ctx.close()


ARROWS = "document.querySelectorAll('#arrows > *').length"


def test_show_me_why_plays_the_other_move_and_gives_the_lesson_back(site, browser):
    """15...Rxf6 in the Danish: the button takes the board a move back, plays 15...Kc8 16.Ne7+ with the fork's arrows, and
    Back to the lesson leaves the line where it stood, also when pressed halfway, and in the replay. A tip of yours
    (8.Ne5+) has the button too; a strange move whose reason is on the board has its arrows, but not from memory."""
    ctx, page = lesson(browser, site, "danish-3-nf6-d5")
    why, back = "#otbox button:has-text('Show me why')", "#otbox button:has-text('Back to the lesson')"
    at = "[currentFen(), state.ply, state.game.moves.length, state.exploring, !!state.variation]"

    def look() -> None:
        before = page.evaluate(at)
        page.click(why)
        page.wait_for_function("ot.peek && ot.peek.k === 2", timeout=20_000)
        assert "If 15...Kc8 instead" in page.text_content("#otbox") and "The knight forks the king and the rook" in page.text_content("#otbox")
        assert page.evaluate("parseFen(currentFen()).e7") == "N" and page.evaluate(ARROWS) == 2
        click_blocked = page.evaluate("state.exploring")
        assert click_blocked and page.locator(why).count() == 0
        page.click(back)
        assert page.evaluate(at) == before and page.evaluate(ARROWS) == 0
        page.click(why)
        page.click(back)                                   # halfway: nothing plays on afterwards
        page.wait_for_timeout(700)
        assert page.evaluate(at) == before
        page.click(why)
        page.keyboard.press("Enter")                       # the main button
        assert page.evaluate(at) == before

    try:
        play_line(page, until="d5f6")
        look()
        page.evaluate("setOtLayout('written')")
        look()
        page.evaluate("setOtLayout('quiet')")
        play_line(page)
        page.click("#otbox button:has-text('Replay it from memory')")
        page.wait_for_function("ot.g.phase === 'replay' && state.game.moves.length === 0")
        play_line(page, until="d5f6")
        look()
        play_line(page)
        assert "Flawless" in page.text_content("#otbox")
        # the menu's Restart in the middle of it
        page.evaluate("l => { location.hash = l; }", DANISH + "danish-3-d6-bg4")
        page.wait_for_function("ot.started && ot.g && ot.g.line.id === 'danish-3-d6-bg4'")
        play_line(page, until="e5g4")
        page.click(why)
        page.wait_for_function("ot.peek && ot.peek.k === 2", timeout=20_000)
        assert page.evaluate("parseFen(currentFen()).d8") == "Q"
        page.click("#otbox .otdots")
        page.click("#otbox .otmenu button:has-text('Restart line')")
        page.wait_for_function("state.game.moves.length === 0 && !ot.peek && !state.variation")
        play_line(page)
    finally:
        ctx.close()


def test_a_strange_move_shows_its_reason_with_arrows_only_while_learning(site, browser):
    ctx, page = lesson(browser, site, "danish-3-nf6-d5")
    try:
        page.evaluate("""() => { location.hash = "#/openings/train?o=" + ot.guided.find(g => g.id === 'w-italian-game').uci.join(',') + "&c=white&l=italian-nf6-d5-bc5"; }""")
        page.wait_for_function("ot.started && ot.g && ot.g.line.id === 'italian-nf6-d5-bc5'")
        play_line(page, until="g1f2")
        assert page.evaluate("otArrows()") == [["d8f6", "punish", 0.8], ["f6e5", "punish", 0.8]] and page.evaluate(ARROWS) == 2
        play_line(page)
        page.click("#otbox button:has-text('Replay it from memory')")
        page.wait_for_function("ot.g.phase === 'replay' && state.game.moves.length === 0")
        play_line(page, until="g1f2")
        assert "Here is the trick" in page.text_content("#otbox") and page.evaluate(ARROWS) == 0
    finally:
        ctx.close()


START_AT = """() => { const b = document.querySelector('.ovfoot .ovstart'), r = b && getComputedStyle(b.parentNode).display !== 'none' && b.getBoundingClientRect();
    return r && { id: b.id, disabled: b.disabled, bottom: r.bottom, nav: document.querySelector('.panel .nav').getBoundingClientRect().top }; }"""
NOTICE = "() => (document.getElementById('web-loading') || {}).textContent || ''"


def test_the_engine_loads_quietly_and_start_review_waits_for_it_on_a_phone(site, browser):
    ctx = browser.new_context(user_agent=LITE, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    held = []
    engine_wasm = re.compile(r".*stockfish.*\.wasm$")
    ctx.route(engine_wasm, lambda r: held.append(r))     # the engine's download hangs until let go
    try:
        page = ctx.new_page()
        page.goto(site)
        ready(page)
        slug = api(page, "api/pgn", {"pgn": PGN})[1]["games"][0]
        page.evaluate("s => location.hash = '#/p/pgn-pasted-games/game/' + s", slug)
        page.wait_for_selector(".ovfoot .ovstart")
        at = page.evaluate(START_AT)
        # greyed while the engine loads; on a phone just over the nav, as the game opens
        assert at["id"] == "ov-analyse" and at["disabled"], at
        assert abs(at["bottom"] - at["nav"]) <= 2, at
        assert "Stockfish" not in page.evaluate(NOTICE) and "ngine" not in page.evaluate(NOTICE)
        for r in held:
            r.continue_()
        ctx.unroute(engine_wasm)
        page.wait_for_function("() => !document.getElementById('ov-analyse').disabled", timeout=120_000)
        assert "home screen" in page.evaluate(NOTICE)       # the once-only note, as the engine first loads
        page.tap("#ov-analyse")
        page.wait_for_timeout(500)
        assert page.evaluate(START_AT) is None              # pressed: gone, on the overview too
        page.tap("#ptabs button[data-tab=overview]")
        assert page.evaluate(START_AT) is None
        page.goto(site)
        ready(page)
        page.wait_for_function("() => !document.documentElement.classList.contains('engine-loading')", timeout=60_000)
        page.wait_for_timeout(500)
        assert page.evaluate(NOTICE) == ""                  # never again
    finally:
        ctx.close()


def profile_ids(page) -> list[str]:
    return sorted(p["id"] for p in api(page, "api/profiles")[1]["profiles"])


def test_two_tabs_work_on_one_database_and_the_second_takes_over(site, browser):
    ctx = browser.new_context(user_agent=LITE)
    try:
        a = ctx.new_page()
        a.goto(site)
        ready(a)
        b = ctx.new_page()
        b.goto(site)
        ready(b)
        status, d = api(b, "api/pgn", {"pgn": PGN})              # written by the leader (tab a) for tab b
        assert status == 200, d
        slug = d["games"][0]
        assert profile_ids(a) == ["pgn-pasted-games"]
        b.goto(site + f"#/p/pgn-pasted-games/game/{slug}")       # tab b's page draws the review, answered by tab a
        b.wait_for_function("document.getElementById('crumb').textContent.length > 0", timeout=60_000)
        a.close()                                               # the leader goes: tab b opens the database itself
        assert profile_ids(b) == ["pgn-pasted-games"]
        status, d = api(b, f"p/pgn-pasted-games/games/{slug}.json")
        assert status == 200 and len(d["moves"]) > 10
        c = ctx.new_page()                                      # a tab opened later is answered by b
        c.goto(site)
        c.wait_for_function("document.querySelector('#profiles .card.profile[data-id=pgn-pasted-games]')", timeout=60_000)
        assert api(c, "api/pgn", {"pgn": PGN})[0] == 200
    finally:
        ctx.close()


def node22():
    """A Node that has node:sqlite (>= 22.13), for the desktop's server: $NODE, the PATH's, or nvm's."""
    cands = [os.environ.get("NODE"), shutil.which("node"),
             *sorted(map(str, Path.home().glob(".nvm/versions/node/*/bin/node")), reverse=True)]
    for c in filter(None, cands):
        try:
            v = subprocess.run([c, "-p", "process.versions.node"], capture_output=True, text=True, timeout=20).stdout.strip()
            if tuple(map(int, v.split(".")[:2])) >= (22, 13):
                return c
        except (OSError, ValueError):
            continue
    return None


NATIVE_REVIEW = r"""
// the desktop's server (js/server over node:sqlite and native Stockfish) reviews the PGN at NODES
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, stockfish, pgnFile, bookFile, nodes] = process.argv.slice(2);
const imp = p => import(pathToFileURL(join(root, p)).href);
const { loadBook } = await imp('js/core/book.js');
const { nodeSqlite } = await imp('js/server/db-node.js');
const { Store } = await imp('js/server/db.js');
const { nodeFiles } = await imp('js/server/profiles-files-node.js');
const { Profiles } = await imp('js/server/profiles.js');
const { serve } = await imp('js/server/router.js');
const { EnginePool } = await imp('js/desktop/engines.js');
loadBook(readFileSync(bookFile, 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'blundr-native-'));
const store = new Store(nodeSqlite(dir)), files = nodeFiles(dir);
const pool = new EnginePool({ path: stockfish });
const log = Object.assign(() => {}, { info() {}, warn() {}, error: (...a) => console.error(...a), debug() {} });
const router = await serve({ env: { store, files, profiles: new Profiles(files, store), fetch, log }, pool, nodes: +nodes, scan: false });
const call = async (m, p, b) => {
  const body = (await router.handle(m, p, b ? JSON.stringify(b) : null)).body;
  return JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body));
};
const d = await call('POST', '/api/pgn', { pgn: readFileSync(pgnFile, 'utf8') });
const slug = d.games[0];
await call('POST', `/api/p/pgn-pasted-games/analyse/${slug}`);
await new Promise(r => setTimeout(r, 200));
for (;;) {
  const s = await call('GET', '/api/status');
  if (!(s.job && ['queued', 'running', 'finishing'].includes(s.job.status))) break;
  await new Promise(r => setTimeout(r, 200));
}
const game = await call('GET', `/p/pgn-pasted-games/games/${slug}.json`);
console.log('RESULT' + JSON.stringify(game.moves.map(m => [m.san, m.label, m.best_san ?? null])));
await pool.close?.();
process.exit(0);
"""


def test_a_review_with_wasm_stockfish_has_the_desktops_labels(site, browser, tmp_path):
    node = node22()
    if node is None or not STOCKFISH.exists():
        pytest.skip("needs Node >= 22.13 and bin/stockfish for the desktop's side")
    nodes = 50_000
    pgn = tmp_path / "game.pgn"
    pgn.write_text(PGN, encoding="utf-8")
    script = tmp_path / "native.mjs"
    script.write_text(NATIVE_REVIEW, encoding="utf-8")
    run = subprocess.run([node, str(script), str(ROOT), str(STOCKFISH), str(pgn), str(ROOT / "web-dist" / "book_keys.txt"),
                          str(nodes)], capture_output=True, text=True, timeout=600)
    line = next((x for x in run.stdout.splitlines() if x.startswith("RESULT")), None)
    assert line, run.stdout + run.stderr
    desktop = json.loads(line[6:])

    ctx = browser.new_context(user_agent=DESKTOP)      # a computer: the full engine, as the desktop's
    # the desktop side's node count, through config.js (CR_CONFIG.nodes is for tests only)
    ctx.route(re.compile(r".*/web/config\.js$"), lambda route: route.fulfill(
        status=200, content_type="text/javascript", body=route.fetch().text() + f"\nself.CR_CONFIG.nodes = {nodes};\n"))
    try:
        page = ctx.new_page()
        page.on("console", lambda m: m.type in ("error", "warning") and print("console:", m.text[:500]))
        page.goto(site)
        ready(page)
        status, d = api(page, "api/pgn", {"pgn": PGN})
        assert status == 200, d
        slug = d["games"][0]
        status, d = api(page, f"api/p/pgn-pasted-games/analyse/{slug}", {})
        assert status == 200, d
        page.wait_for_timeout(500)
        st = wait_job(page, timeout_s=900)
        assert st["job"]["status"] == "done", st["job"]
        status, game = api(page, f"p/pgn-pasted-games/games/{slug}.json")
        web = [[m["san"], m["label"], m.get("best_san")] for m in game["moves"]]
        assert all(m[1] for m in web)
        assert web == desktop
    finally:
        ctx.close()


SEED_IDBFS = """async ({ files, pyodide }) => {
    // Pyodide's IDBFS at /data, as the Python build mounted it, filled with the Python data folder
    const { loadPyodide } = await import(pyodide + 'pyodide.mjs');
    const py = await loadPyodide({ indexURL: pyodide });
    py.FS.mkdirTree('/data');
    py.FS.mount(py.FS.filesystems.IDBFS, {}, '/data');
    const sync = populate => new Promise((res, rej) => py.FS.syncfs(populate, e => (e ? rej(e) : res())));
    await sync(true);
    for (const [path, b64] of Object.entries(files)) {
        py.FS.mkdirTree('/data/' + path.split('/').slice(0, -1).join('/'));
        py.FS.writeFile('/data/' + path, Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    }
    await sync(false);
    return (await indexedDB.databases()).map(d => d.name);
}"""

OPFS_TEXT = """async path => {
    let d = await navigator.storage.getDirectory();
    const ps = path.split('/');
    try {
        for (const p of ps.slice(0, -1)) d = await d.getDirectoryHandle(p);
        return await (await (await d.getFileHandle(ps.at(-1))).getFile()).text();
    } catch (e) { return null; }
}"""


def test_the_python_builds_data_moves_to_sqlite_once(site, browser, tmp_path):
    config = next(OUT.glob("v/*/web/config.js")).read_text(encoding="utf-8")     # the build's code version
    pyodide = json.loads(config[config.index("{"):config.rindex("}") + 1])["legacy"]["pyodide"]
    try:
        urllib.request.urlopen(pyodide + "pyodide.mjs", timeout=10).close()
    except Exception as e:  # noqa: BLE001
        pytest.skip(f"no network for Pyodide: {e}")
    pytest.importorskip("duckdb")
    # a data folder as the Python build left it (frozen with the export it runs: legacy/)
    data = tmp_path / "data"
    subprocess.run([sys.executable, str(ROOT / "legacy" / "make_fixture.py"), str(data)], check=True)
    files = {f.relative_to(data).as_posix(): base64.b64encode(f.read_bytes()).decode()
             for f in sorted(data.rglob("*")) if f.is_file()}
    assert "evals.duckdb" in files and "profiles/pgn-fuzz/games.parquet" in files

    ctx = browser.new_context(user_agent=LITE)
    asked = []
    ctx.on("request", lambda r: asked.append(r.url))
    try:
        page = ctx.new_page()
        page.on("console", lambda m: m.type in ("error", "warning") and print("console:", m.text[:500]))
        page.goto(site + "privacy.html")                     # the site's origin, without the app
        assert "/data" in page.evaluate(SEED_IDBFS, {"files": files, "pyodide": pyodide})
        asked.clear()
        page.goto(site)
        page.wait_for_function("document.querySelector('#profiles .card.profile[data-id=pgn-fuzz]')", timeout=300_000)
        assert any("/pyodide/" in u for u in asked) and any(u.endswith("legacy/app.zip") for u in asked)
        assert profile_ids(page) == ["pgn-fuzz", "pgn-testuser"]
        done = json.loads(page.evaluate(OPFS_TEXT, "data/pyodide-migration.json"))
        assert done["status"] == "done", done
        assert done["files"]["evals.sqlite"]["evals"] > 0
        assert page.evaluate(OPFS_TEXT, "data/sqlite-export.json") is not None
        status, d = api(page, "p/pgn-fuzz/games.json")
        assert status == 200 and len(d["games"]) > 0

        asked.clear()                                       # a reload: the data stays, Python never loads again
        page.reload()
        page.wait_for_function("document.querySelector('#profiles .card.profile[data-id=pgn-fuzz]')", timeout=60_000)
        assert not any("/pyodide/" in u or "/legacy/" in u for u in asked)
        assert profile_ids(page) == ["pgn-fuzz", "pgn-testuser"]
    finally:
        ctx.close()
