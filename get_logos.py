"""SCR – pobiera logotypy spółek do folderu logos/ (na podstawie adresów stron zapisanych w data.json).

Najpierw uzupełnij adresy stron:   python scoring.py --logos
Potem uruchom:                     python get_logos.py
Ponowne uruchomienie dobiera tylko brakujące logo (--all pobiera wszystkie od nowa).
Wymaga biblioteki Pillow:          python -m pip install pillow
"""
import io
import json
import os
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from urllib.parse import urljoin, urlparse

try:
    from PIL import Image
except ImportError:
    sys.exit("Brak biblioteki Pillow. Wpisz:  python -m pip install pillow   i uruchom skrypt ponownie.")

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}
MIN_SIDE = 48  # logo mniejsze niż 48 px wyglądałoby na stronie rozmyte, więc go nie bierzemy


def get(url, timeout=8):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(3_000_000)


FAKE_SITE = "zzz-nie-istnieje-84217.com"
PLACEHOLDERS = []  # wzorce "pustych" ikon (szary globus), które serwisy zwracają, gdy nie mają logo


def flat(im):
    """Obraz na białym tle, w RGB (żeby przezroczystość nie zakłócała porównania)."""
    bg = Image.new("RGBA", im.size, "white")
    bg.alpha_composite(im.convert("RGBA"))
    return bg.convert("RGB")


def signature(im):
    return list(flat(im).resize((16, 16)).getdata())


def is_placeholder(im):
    sig = signature(im)
    for ph in PLACEHOLDERS:
        diff = sum(abs(a - b) for p, q in zip(sig, ph) for a, b in zip(p, q)) / (len(sig) * 3)
        if diff < 8:
            return True
    return False


def load_placeholders():
    for url in (
        f"https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url=https://{FAKE_SITE}/&size=128",
        f"https://www.google.com/s2/favicons?domain={FAKE_SITE}&sz=128",
        f"https://icons.duckduckgo.com/ip3/{FAKE_SITE}.ico",
    ):
        try:
            im = Image.open(io.BytesIO(get(url)))
            im.load()
            PLACEHOLDERS.append(signature(im))
        except Exception:
            pass


def clean_logos():
    """Usuwa z folderu logos/ pliki, które są tylko szarym globusem."""
    removed = 0
    for name in os.listdir("logos"):
        path = os.path.join("logos", name)
        try:
            im = Image.open(path)
            im.load()
        except Exception:
            continue
        if is_placeholder(im):
            os.remove(path)
            removed += 1
    return removed


def to_png(raw):
    """Zamienia obraz na PNG. Zwraca None, gdy jest za mały, to pusta ikona albo nie da się go odczytać."""
    im = Image.open(io.BytesIO(raw))
    im.load()
    if min(im.size) < MIN_SIDE or is_placeholder(im):
        return None
    im = im.convert("RGBA")
    im.thumbnail((256, 256))
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def base_url(website):
    w = website.strip()
    if not re.match(r"https?://", w, re.I):
        w = "https://" + w
    p = urlparse(w)
    return f"{p.scheme}://{p.netloc}/"


def candidates(website):
    """Adresy możliwych ikon: najpierw te zadeklarowane na stronie (apple-touch-icon bywa 180 px), potem serwisy zewnętrzne."""
    base = base_url(website)
    urls = []
    try:
        html = get(base).decode("utf-8", "ignore")
        found = []
        for tag in re.findall(r"<link\b[^>]*>", html, re.I):
            rel = re.search(r'rel=["\']([^"\']*)["\']', tag, re.I)
            href = re.search(r'href=["\']([^"\']+)["\']', tag, re.I)
            if not rel or not href or "icon" not in rel.group(1).lower():
                continue
            size = re.search(r'sizes=["\'](\d+)x\d+', tag, re.I)
            apple = "apple" in rel.group(1).lower()
            found.append((apple, int(size.group(1)) if size else 0, urljoin(base, unescape(href.group(1)))))
        found.sort(key=lambda x: (not x[0], -x[1]))  # apple-touch najpierw, potem największe
        urls += [u for _, _, u in found]
    except Exception:
        pass
    host = urlparse(base).netloc
    urls += [
        urljoin(base, "/apple-touch-icon.png"),
        f"https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url={base}&size=128",
        f"https://icons.duckduckgo.com/ip3/{host}.ico",
        urljoin(base, "/favicon.ico"),
    ]
    return list(dict.fromkeys(urls))[:8]


def download(item):
    code, website = item
    for url in candidates(website):
        try:
            png = to_png(get(url))
        except Exception:
            continue
        if png:
            with open(os.path.join("logos", f"{code}.png"), "wb") as f:
                f.write(png)
            return code, True
    return code, False


if __name__ == "__main__":
    with open("data.json", encoding="utf-8") as f:
        data = json.load(f)
    os.makedirs("logos", exist_ok=True)
    force = "--all" in sys.argv
    load_placeholders()
    if PLACEHOLDERS:
        n = clean_logos()
        print(f"Usunięto {n} pustych ikon (szary globus)" if n else "Brak pustych ikon do usunięcia")
    else:
        print("Uwaga: nie udało się pobrać wzorca pustej ikony, więc nie odfiltruję globusów.")

    todo = []
    for r in data:
        code = r["ticker"].replace(".WA", "")
        if r.get("website") and (force or not os.path.exists(os.path.join("logos", f"{code}.png"))):
            todo.append((code, r["website"]))
    no_site = sum(1 for r in data if not r.get("website"))
    if no_site == len(data):
        sys.exit("W data.json nie ma adresów stron. Najpierw wpisz:  python scoring.py --logos")
    print(f"Do pobrania: {len(todo)} logo (spółek bez adresu strony: {no_site})")

    ok = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        for n, (code, success) in enumerate(pool.map(download, todo), 1):
            ok += success
            print(f"[{n}/{len(todo)}] {code:9} {'ok' if success else 'brak logo'}")
    print(f"Gotowe: pobrano {ok} z {len(todo)}. Reszta zostaje z kolorowym monogramem. Odśwież stronę (Ctrl + F5).")
