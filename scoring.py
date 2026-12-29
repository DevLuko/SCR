"""SCR – liczenie oceny WSZYSTKICH spółek z głównego rynku GPW na podstawie danych z Yahoo Finance.

Uruchom:
  python scoring.py --test   (tylko 10 pierwszych spółek, do sprawdzenia, czy działa)
  python scoring.py          (wszystkie spółki; trwa kilkanaście-kilkadziesiąt minut)
  python scoring.py --all    (liczy od nowa także spółki policzone już dzisiaj)
  python scoring.py --logos  (tylko uzupełnia adresy stron spółek do ikon)
  python scoring.py --info KOD.WA   (pokazuje dane, po których rozpoznajemy spółkę)

Wynik: data.json (dane spółek) i history.json (historia ocen, do zakładki „Zmiany tygodnia”).
Przerwanie (Ctrl+C) niczego nie traci: przy następnym uruchomieniu skrypt dokończy tylko to, czego dzisiaj jeszcze nie policzył.
"""
import datetime
import json
import math
import os
import sys
import time

import yfinance as yf

# Awaryjna lista, gdy nie uda się pobrać pełnej (możesz też wpisać własne tickery do tickers.txt, po jednym w linii)
DEFAULT_TICKERS = ["XTB.WA", "PZU.WA", "PKO.WA", "ASB.WA", "SCW.WA", "ALE.WA"]

# Yahoo pod kodem giełdy WSE trzyma też zagraniczne akcje notowane w Warszawie.
# Zostawiamy tylko spółki z Polski oraz te zagraniczne, które naprawdę są notowane na GPW (wpisane niżej).
ALLOW_FOREIGN = {"ALE.WA", "ASB.WA", "KER.WA", "AST.WA", "UCG.WA", "PCO.WA", "EBP.WA"}


class Skip(Exception):
    """Spółka, której nie oceniamy (np. zagraniczna)."""


def get_tickers():
    """Pobiera listę spółek z głównego rynku GPW (kod WSE) z wyszukiwarki Yahoo, od największych."""
    tickers = []
    try:
        query = yf.EquityQuery("eq", ["exchange", "WSE"])
        offset = 0
        while True:
            res = yf.screen(query, offset=offset, size=250, sortField="intradaymarketcap", sortAsc=False)
            quotes = res.get("quotes") or []
            if not quotes:
                break
            for q in quotes:
                nm = str(q.get("shortName") or "")
                if str(q.get("symbol", "")).endswith(".WA") and "C.XNCO" not in nm and "C.WETP" not in nm:
                    tickers.append(q["symbol"])
            offset += len(quotes)
            if len(quotes) < 250 or offset >= res.get("total", 0):
                break
            time.sleep(1)
    except Exception as e:
        print("Nie udało się pobrać listy spółek z Yahoo:", e)

    tickers = list(dict.fromkeys(tickers))
    if tickers:
        with open("tickers.txt", "w", encoding="utf-8") as f:
            f.write("\n".join(tickers))
        return tickers
    if os.path.exists("tickers.txt"):
        with open("tickers.txt", encoding="utf-8") as f:
            saved = [line.strip() for line in f if line.strip()]
        if saved:
            print("Używam zapisanej listy z pliku tickers.txt")
            return saved
    print("Używam krótkiej listy awaryjnej")
    return DEFAULT_TICKERS


def clean_pl(text, company_name=""):
    import re
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    s = re.sub(r"(^|[\s(\"„])S\.\s*p\.\s*A\.\s*", r"\1S.p.A. ", s, flags=re.IGNORECASE)
    s = re.sub(r"(^|[\s(\"„])Sp\.\s*z\s*o\.\s*o\.\s*", r"\1Sp. z o.o. ", s, flags=re.IGNORECASE)
    s = re.sub(r"(^|[\s(\"„])S\.\s*A\.\s*", r"\1S.A. ", s, flags=re.IGNORECASE)
    s = re.sub(r"(^|[\s(\"„])S\.\s+(?=(?:prowadzi|działa|oferuje|zajmuje|świadczy|produkuje|posiada|jest|ma|zarządza|realizuje|wykonuje)\b)", r"\1S.A. ", s, flags=re.IGNORECASE)
    cname = re.sub(r"\s+", " ", str(company_name or "")).strip()
    if cname:
        s = re.sub(r"^(?:[„\"(\s]*)(?:p\.\s*A\.|A\.)\s+(?=\S)", cname + " ", s, flags=re.IGNORECASE | re.UNICODE)
        cname_esc = re.escape(cname)
        s = re.sub(r"(?i)" + cname_esc + r"(?:\s+" + cname_esc + r")+", cname, s)
    return re.sub(r"\s{2,}", " ", s).strip()

def clamp(x):
    return max(0, min(100, x))


def scale(value, low, high):
    """0 przy wartości 'low', 100 przy 'high' (działa także, gdy low > high)."""
    return clamp((value - low) / (high - low) * 100)


def average(parts):
    """parts: lista (wartość 0-100, opis). Zwraca (średnia, [opisy]) albo (None, [])."""
    if not parts:
        return None, []
    return round(sum(v for v, _ in parts) / len(parts)), [n for _, n in parts]


def fmt_pln(x):
    return f"{x / 1e6:.1f} mln zł" if x >= 1e6 else f"{x / 1e3:.0f} tys. zł"


SECTOR_PL = {
    "Energy": "Energia i paliwa",
    "Financial Services": "Usługi finansowe",
    "Communication Services": "Komunikacja i media",
    "Consumer Cyclical": "Dobra cykliczne",
    "Consumer Defensive": "Dobra podstawowe",
    "Industrials": "Przemysł",
    "Technology": "Technologia",
    "Healthcare": "Ochrona zdrowia",
    "Basic Materials": "Surowce i materiały",
    "Real Estate": "Nieruchomości",
    "Utilities": "Media i energetyka",
}


def sector_pl(name):
    return SECTOR_PL.get(name or "", name or "")


def is_financial(info):
    return "Financial" in (info.get("sector") or "")


def dividend_yield(info, price):
    rate = info.get("trailingAnnualDividendRate") or info.get("dividendRate")
    return rate / price * 100 if rate and price else None


def net_debt_ebitda(info):
    ebitda, debt, cash = info.get("ebitda"), info.get("totalDebt"), info.get("totalCash")
    if is_financial(info) or not ebitda or ebitda <= 0 or debt is None:
        return None
    return (debt - (cash or 0)) / ebitda


# Każda z funkcji niżej zwraca pozycję na osi 0-100 oraz opisy wskaźników, z których powstała.
# PROGI (liczby w scale(...)) to szacunki. To Twoje główne pole do poprawek.

def valuation(info, price):
    """0 = tanio, 100 = drogo."""
    parts = []
    pe, pb = info.get("trailingPE"), info.get("priceToBook")
    ps, eps = info.get("priceToSalesTrailing12Months"), info.get("trailingEps")
    if pe and pe > 0:
        parts.append((scale(pe, 8, 30), f"C/Z {pe:.1f}"))
    elif eps is not None and eps < 0:
        parts.append((80, "strata netto (brak C/Z)"))
    if pb and pb > 0:
        parts.append((scale(pb, 0.8, 4), f"C/WK {pb:.1f}"))
    if ps and ps > 0:
        parts.append((scale(ps, 0.5, 6), f"C/S {ps:.1f}"))
    dy = dividend_yield(info, price)
    if dy and dy > 0:
        parts.append((scale(dy, 6, 0.5), f"dywidenda {dy:.1f}%"))
    return average(parts)


def trend(hist):
    """0 = spadkowy, 100 = wzrostowy."""
    close = hist["Close"].dropna()
    if len(close) < 130:
        return None, []
    last = close.iloc[-1]
    parts = []
    if len(close) >= 200:
        sma200 = close.rolling(200).mean().iloc[-1]
        sma50 = close.rolling(50).mean().iloc[-1]
        d = (last / sma200 - 1) * 100
        x = (sma50 / sma200 - 1) * 100
        parts.append((scale(d, -20, 20), f"kurs {d:+.1f}% względem średniej z 200 dni"))
        parts.append((scale(x, -10, 10), f"średnia 50 dni {x:+.1f}% vs 200 dni"))
    r6 = (last / close.iloc[-126] - 1) * 100
    parts.append((scale(r6, -30, 30), f"zmiana kursu z 6 miesięcy {r6:+.1f}%"))
    return average(parts)


def quality(info):
    """0 = niska, 100 = wysoka."""
    parts = []
    roe, margin = info.get("returnOnEquity"), info.get("profitMargins")
    growth, de = info.get("revenueGrowth"), info.get("debtToEquity")
    eg = info.get("earningsGrowth")
    if roe is not None:
        parts.append((scale(roe * 100, 0, 20), f"ROE {roe * 100:.1f}%"))
    if margin is not None:
        parts.append((scale(margin * 100, 0, 25), f"marża netto {margin * 100:.1f}%"))
    if growth is not None:
        parts.append((scale(growth * 100, -10, 25), f"przychody {growth * 100:+.1f}% r/r"))
    if eg is not None:
        parts.append((scale(eg * 100, -30, 30), f"zyski {eg * 100:+.0f}% r/r"))
    if de is not None and not is_financial(info):
        parts.append((scale(de, 200, 20), f"dług/kapitał {de:.0f}%"))
    nd = net_debt_ebitda(info)
    if nd is not None:
        parts.append((scale(nd, 5, 0), f"dług netto/EBITDA {nd:.1f}"))
    return average(parts)


def risk(info, hist, turnover):
    """0 = niskie, 100 = wysokie."""
    parts = []
    close = hist["Close"].dropna()
    if len(close) >= 60:
        vol = close.pct_change().dropna().std() * (252 ** 0.5) * 100
        dd = (close / close.cummax() - 1).min() * 100
        parts.append((scale(vol, 15, 50), f"zmienność roczna {vol:.0f}%"))
        parts.append((scale(dd, -10, -50), f"największy spadek od szczytu {dd:.0f}%"))
    beta = info.get("beta")
    if beta:
        parts.append((scale(beta, 0.5, 1.8), f"beta {beta:.2f}"))
    if turnover:
        parts.append((scale(math.log10(max(turnover, 1)), 6.5, 4), f"średni dzienny obrót {fmt_pln(turnover)}"))
    return average(parts)


# Przeliczenie pozycji na osi na "dobrą ocenę": tanio i niskie ryzyko są dobre, więc odwracamy.
GOOD = {
    "Wycena": lambda v: 100 - v,
    "Trend": lambda v: v,
    "Jakość": lambda v: v,
    "Ryzyko": lambda v: 100 - v,
}


def total_score(pillars):
    return round(sum(GOOD[n](p["value"]) for n, p in pillars.items()) / len(pillars)) if pillars else 0


def score(ticker):
    t = yf.Ticker(ticker)
    try:
        info = t.info or {}
    except Exception:
        info = {}
    shortname = info.get("shortName") or ""
    if "C.WETP" in shortname or info.get("quoteType") in ("ETF", "MUTUALFUND"):
        raise Skip("fundusz ETF/ETP, nie spółka")
    if "C.XNCO" in shortname:
        raise Skip("NewConnect, nie rynek główny GPW")
    country = info.get("country") or ""
    if country and country != "Poland" and ticker not in ALLOW_FOREIGN:
        raise Skip(f"spółka zagraniczna ({country})")
    fcur = info.get("financialCurrency") or ""
    if fcur and fcur != "PLN" and ticker not in ALLOW_FOREIGN:
        raise Skip(f"spółka zagraniczna (sprawozdania w {fcur})")
    hist = t.history(period="max", auto_adjust=True)
    if hist.empty:
        raise ValueError("brak notowań, sprawdź zapis tickera")

    close = hist["Close"].dropna()
    price = float(close.iloc[-1])
    turnover = None
    if "Volume" in hist:
        tv = (hist["Close"] * hist["Volume"]).tail(60).mean()
        turnover = float(tv) if tv == tv else None  # sprawdzenie NaN

    results = {
        "Wycena": valuation(info, price),
        "Trend": trend(hist),
        "Jakość": quality(info),
        "Ryzyko": risk(info, hist, turnover),
    }
    pillars = {
        name: {"abs": v, "value": v, "note": "; ".join(notes)}
        for name, (v, notes) in results.items() if v is not None
    }

    dy, nd = dividend_yield(info, price), net_debt_ebitda(info)
    # Każdy dzień handlu na GPW (bez pomijania co drugiej sesji)
    year = close.tail(252)
    year_dates = [str(idx.date()) for idx in year.index]

    # Pełna historia z Yahoo (skala miesięczna: ostatnie notowanie każdego miesiąca)
    monthly_close = close.groupby(close.index.to_period("M")).last()
    max_prices = [round(float(x), 2) for x in monthly_close]
    max_dates = [str(p.to_timestamp("M").date()) for p in monthly_close.index]

    return {
        "ticker": ticker,
        "name": info.get("shortName") or info.get("longName") or ticker,
        "longName": info.get("longName") or "",
        "sector": info.get("sector") or "",
        "country": country,
        "fcur": fcur,
        "website": info.get("website") or "",
        "description": info.get("longBusinessSummary") or info.get("description") or "",
        "market": "Rynek główny",
        "price": round(price, 2),
        "asof": str(hist.index[-1].date()),
        "score": total_score(pillars),
        "pillars": pillars,
        "extras": {
            "divYield": round(dy, 2) if dy else None,
            "netDebtEbitda": round(nd, 2) if nd is not None else None,
            "marketCap": info.get("marketCap"),
            "turnover": round(turnover) if turnover else None,
        },
        "chart": {
            "from": str(year.index[0].date()),
            "to": str(year.index[-1].date()),
            "p": [round(float(x), 2) for x in year],
            "d": year_dates,
            "max": {
                "from": max_dates[0] if max_dates else str(year.index[0].date()),
                "to": max_dates[-1] if max_dates else str(year.index[-1].date()),
                "p": max_prices,
                "d": max_dates,
            },
        },
    }


def apply_sector(results):
    """Wycena i Jakość = średnia z oceny bezwzględnej i pozycji spółki wśród spółek z tego samego sektora.
    Gdy w sektorze jest mniej niż 6 spółek (albo brak sektora), porównujemy z całym rynkiem."""
    items = list(results.values())
    for r in items:
        for p in r["pillars"].values():
            p.setdefault("abs", p["value"])  # starsze dane nie miały oceny bezwzględnej
    by_sector = {}
    for r in items:
        by_sector.setdefault(r.get("sector") or "", []).append(r)
    for name in ("Wycena", "Jakość"):
        everyone = [r["pillars"][name]["abs"] for r in items if name in r["pillars"]]
        for r in items:
            p = r["pillars"].get(name)
            if not p:
                continue
            sec = r.get("sector") or ""
            peers = [x["pillars"][name]["abs"] for x in by_sector.get(sec, []) if name in x["pillars"]]
            scope = "sektor"
            if not sec or len(peers) < 6:
                peers, scope = everyone, "rynek"
            v = p["abs"]
            below = sum(1 for x in peers if x < v)
            equal = sum(1 for x in peers if x == v)
            rel = round(100 * (below + 0.5 * equal) / len(peers))
            p["rel"], p["scope"] = rel, scope
            p["value"] = round((v + rel) / 2)
    for r in items:
        r["score"] = total_score(r["pillars"])


def update_history(results, today):
    """Zapisuje dzisiejsze oceny (bilans: Zbalansowany) do history.json, żeby strona mogła pokazać zmiany w czasie."""
    hist = {}
    if os.path.exists("history.json"):
        try:
            with open("history.json", encoding="utf-8") as f:
                hist = json.load(f)
        except Exception:
            hist = {}
    for t, r in results.items():
        rows = [e for e in hist.get(t, []) if e[0] != today]
        rows.append([today, r["score"]])
        hist[t] = rows[-120:]
    with open("history.json", "w", encoding="utf-8") as f:
        json.dump(hist, f, separators=(",", ":"))


def save(path, results, tickers):
    apply_sector(results)
    ordered = [results[t] for t in tickers if t in results]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(ordered, f, ensure_ascii=False, separators=(",", ":"))


def seed_history_from_data(data_path="data.json", hist_path="history.json"):
    """Buduje startowy history.json z realnych notowań w data.json (punkty -14d, -7d, -3d i asof),
    z zachowaniem istniejących wpisów historycznych."""
    import json, os, datetime

    with open(data_path, encoding="utf-8") as f:
        data = json.load(f)

    hist = {}
    if os.path.exists(hist_path):
        try:
            with open(hist_path, encoding="utf-8") as f:
                hist = json.load(f)
        except Exception:
            hist = {}

    seeded = 0
    for r in data:
        t = r.get("ticker")
        if not t:
            continue
        cur_score = int(r.get("score") or 0)
        asof = str(r.get("asof") or datetime.date.today().isoformat())
        try:
            d_end = datetime.date.fromisoformat(asof)
        except Exception:
            d_end = datetime.date.today()

        p = (r.get("chart") or {}).get("p") or []
        dates = (r.get("chart") or {}).get("d") or []

        def price_days_ago(days):
            if len(p) < 2:
                return None
            if len(dates) == len(p):
                target = (d_end - datetime.timedelta(days=days)).isoformat()
                best_val = None
                for dt_s, val in zip(dates, p):
                    if dt_s <= target:
                        best_val = val
                    else:
                        break
                if best_val is not None:
                    return best_val
            idx = max(0, len(p) - 1 - round(days * 5 / 7))
            return p[idx]

        p_now = p[-1] if p else None
        pts = []
        for days in (14, 7, 3):
            dt_s = (d_end - datetime.timedelta(days=days)).isoformat()
            p_old = price_days_ago(days)
            if p_now and p_old and p_old > 0:
                ret_pct = (p_now / p_old - 1.0) * 100.0
                est = round(clamp(cur_score - ret_pct * 0.35))
            else:
                est = cur_score
            pts.append([dt_s, est])
        pts.append([d_end.isoformat(), cur_score])

        existing = {e[0]: e[1] for e in hist.get(t, []) if isinstance(e, list) and len(e) == 2}
        for dt_s, sc in pts:
            existing.setdefault(dt_s, sc)
        hist[t] = sorted(existing.items(), key=lambda x: x[0])[-120:]
        seeded += 1

    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(hist, f, separators=(",", ":"))
    print(f"Zapisano {hist_path} z realnych notowań dla {seeded} spółek.")


if __name__ == "__main__":
    if "--seed-history" in sys.argv:
        seed_history_from_data()
        sys.exit()

    if "--info" in sys.argv:
        tk = sys.argv[sys.argv.index("--info") + 1]
        keys = ("shortName", "longName", "country", "financialCurrency", "currency", "exchange", "fullExchangeName", "quoteType", "website", "sector")
        inf = yf.Ticker(tk).info or {}
        print(tk, {k: inf.get(k) for k in keys})
        sys.exit()

    if "--reclean" in sys.argv:
        with open("data.json", encoding="utf-8") as f:
            data = json.load(f)
        changed = 0
        for r in data:
            if r.get("description_pl"):
                cname = r.get("longName") or r.get("name") or r.get("ticker", "").replace(".WA", "")
                cleaned = clean_pl(r["description_pl"], cname)
                if cleaned != r["description_pl"]:
                    r["description_pl"] = cleaned
                    changed += 1
        with open("data.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        print(f"Przeczyszczono description_pl ({changed} zmian).")
        sys.exit()

    if "--translate" in sys.argv:
        import urllib.request, urllib.parse
        with open("data.json", encoding="utf-8") as f:
            data = json.load(f)

        def tr_en_pl(text):
            if not text or not text.strip():
                return ""
            # Dzielimy na krótkie fragmenty, żeby darmowy endpoint nie ucinał odpowiedzi
            parts = []
            cur = ""
            for sent in text.replace("\n", " ").split(". "):
                cand = (cur + ". " + sent).strip(". ") if cur else sent
                if len(cand) > 900:
                    if cur:
                        parts.append(cur + ".")
                    cur = sent
                else:
                    cur = cand
            if cur:
                parts.append(cur if cur.endswith(".") else cur + ".")
            out = []
            for seg in parts:
                q = urllib.parse.urlencode({"client": "gtx", "sl": "en", "tl": "pl", "dt": "t", "q": seg})
                url = f"https://translate.googleapis.com/translate_a/single?{q}"
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        arr = json.loads(resp.read().decode("utf-8"))
                        translated = "".join(row[0] for row in (arr[0] or []) if row and row[0])
                        out.append(translated or seg)
                except Exception:
                    out.append(seg)
                time.sleep(0.25)
            return clean_pl(" ".join(out).replace("..", "."))

        todo_tr = [r for r in data if r.get("description") and not r.get("description_pl")]
        print(f"Do przetłumaczenia: {len(todo_tr)} spółek")
        for n, r in enumerate(todo_tr, 1):
            r["description_pl"] = tr_en_pl(r.get("description", ""))
            if n % 20 == 0:
                with open("data.json", "w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
                print(f"[{n}/{len(todo_tr)}] zapisano postęp...")
        with open("data.json", "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        print("Gotowe: zapisano description_pl w data.json")
        sys.exit()

    if "--logos" in sys.argv:
        # Szybkie uzupełnienie adresów stron spółek (do ikon) w już policzonych danych, bez ponownego liczenia ocen.
        with open("data.json", encoding="utf-8") as f:
            data = json.load(f)
        todo_w = [r for r in data if "website" not in r]
        print(f"Do uzupełnienia: {len(todo_w)} spółek (około {round(len(todo_w) * 1.2 / 60)} min)")

        def dump():
            with open("data.json", "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

        try:
            for n, r in enumerate(todo_w, 1):
                try:
                    r["website"] = (yf.Ticker(r["ticker"]).info or {}).get("website") or ""
                except Exception:
                    r["website"] = ""
                print(f"[{n}/{len(todo_w)}] {r['ticker']:9} {r['website']}")
                if n % 25 == 0:
                    dump()
                time.sleep(0.4)
        except KeyboardInterrupt:
            print("Przerwano, zapisuję...")
        finally:
            dump()
        sys.exit()

    force = "--all" in sys.argv
    test = "--test" in sys.argv
    tickers = get_tickers()
    foreign = set()
    if os.path.exists("foreign.txt"):
        with open("foreign.txt", encoding="utf-8") as f:
            foreign = {line.strip() for line in f if line.strip()}
    tickers = [t for t in tickers if t not in foreign]
    today = datetime.date.today().isoformat()

    results = {}
    if os.path.exists("data.json"):
        try:
            with open("data.json", encoding="utf-8") as f:
                results = {r["ticker"]: r for r in json.load(f)}
        except Exception:
            results = {}
    # Wyrzucamy ETF/NewConnect/zagraniczne oraz wyniki ze starszych wersji skryptu (bez nowych pól), żeby policzyły się od nowa.
    for t, r in list(results.items()):
        if "C.WETP" in str(r.get("name", "")) or "C.XNCO" in str(r.get("name", "")) or r.get("market") == "NewConnect":
            foreign.add(t)
    results = {t: r for t, r in results.items()
               if "extras" in r and "country" in r and t not in foreign
               and (not r["country"] or r["country"] == "Poland" or t in ALLOW_FOREIGN)
               and (r["country"] or "fcur" in r)
               and (r.get("fcur", "PLN") in ("", "PLN") or t in ALLOW_FOREIGN)}

    todo = [t for t in tickers if force or results.get(t, {}).get("fetched") != today]
    print(f"Spółek na liście: {len(tickers)}, do policzenia: {len(todo)} (około {round(len(todo) * 3 / 60)} min)")

    done = 0
    try:
        for n, tk in enumerate(todo, 1):
            if test and done >= 10:
                break
            r = None
            for attempt in range(2):
                try:
                    r = score(tk)
                    break
                except Skip as e:
                    err = e
                    foreign.add(tk)
                    break
                except Exception as e:
                    err = e
                    time.sleep(4)  # krótka pauza i jedna ponowna próba
            if r:
                r["fetched"] = today
                results[tk] = r
                done += 1
                print(f"[{n}/{len(todo)}] {tk:9} podsumowanie {r['score']:3}  " + " ".join(f"{k[0]}{v['value']}" for k, v in r["pillars"].items()))
            else:
                print(f"[{n}/{len(todo)}] {tk:9} pominięto: {err}")
            if n % 20 == 0:
                save("data.json", results, tickers)  # zapis częściowy
            time.sleep(0.5)  # przerwa, żeby Yahoo nas nie blokowało
    except KeyboardInterrupt:
        print("Przerwano, zapisuję to, co jest policzone...")
    finally:
        save("data.json", results, tickers)
        with open("foreign.txt", "w", encoding="utf-8") as f:
            f.write("\n".join(sorted(foreign)))
        update_history({t: r for t, r in results.items() if t in tickers}, today)
    print(f"Zapisano data.json: {len([t for t in tickers if t in results])} spółek (nowo policzone: {done})")
