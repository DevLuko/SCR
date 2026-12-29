// ===== Konfiguracja =====
// Osie oceny. invert = true oznacza, że niski koniec osi jest dobry (tanio, niskie ryzyko).
const AXES = {
  "Wycena": { low: "Tanio",    high: "Drogo",     invert: true,  words: ["Tanio", "Uczciwie", "Drogo"] },
  "Trend":  { low: "Spadkowy", high: "Wzrostowy", invert: false, words: ["Spadkowy", "Boczny", "Wzrostowy"] },
  "Jakość": { low: "Niska",    high: "Wysoka",    invert: false, words: ["Niska", "Przeciętna", "Wysoka"] },
  "Ryzyko": { low: "Niskie",   high: "Wysokie",   invert: true,  words: ["Niskie", "Średnie", "Wysokie"] }
};
const NAMES = Object.keys(AXES);

// Wagi do podsumowania. Zbalansowany = zwykła średnia. Możesz je zmieniać.
const PROFILES = {
  "Zbalansowany": { "Wycena": .25, "Trend": .25, "Jakość": .25, "Ryzyko": .25 }
};

// Nazwy sortowania dla poszczególnych wskaźników: [rosnąco, malejąco] (rosnąco = od lewego końca osi)
const SORT_AXES = {
  "Wycena": ["od najtańszych", "od najdroższych"],
  "Trend":  ["od spadkowych", "od wzrostowych"],
  "Jakość": ["od najniższej", "od najwyższej"],
  "Ryzyko": ["od najniższego", "od najwyższego"]
};

// Szybkie filtry (łączą się: spółka musi spełniać wszystkie zaznaczone)
const pv = (c, n) => c.pillars[n]?.value ?? null;
const PRESETS = {
  cheap:   { label: "Tanie",         test: c => pv(c, "Wycena") != null && pv(c, "Wycena") <= 40 },
  quality: { label: "Jakościowe",    test: c => pv(c, "Jakość") != null && pv(c, "Jakość") >= 60 },
  div:     { label: "Dywidendowe",   test: c => (c.extras?.divYield ?? 0) > 0 },
  lowrisk: { label: "Niskie ryzyko", test: c => pv(c, "Ryzyko") != null && pv(c, "Ryzyko") <= 40 },
  growth:  { label: "Trend wzrostowy", test: c => pv(c, "Trend") != null && pv(c, "Trend") >= 65 }
};

// Własne nazwy dla wybranych spółek. Pozostałe dostają nazwę z dane rynkowe. Dopisz: "TICKER.WA": { name: "Nazwa" }
const META = {
  "XTB.WA": { name: "XTB" }, "PZU.WA": { name: "PZU" }, "PKO.WA": { name: "PKO Bank Polski" },
  "ASB.WA": { name: "Asbis" }, "SCW.WA": { name: "Scanway" }, "ALE.WA": { name: "Allegro" }
};
const MAX_COMPARE = 3;

// ===== Stan =====
const loadWatch = () => { try { return JSON.parse(localStorage.getItem("scr.watch") || "[]"); } catch { return []; } };
const saveWatch = () => { try { localStorage.setItem("scr.watch", JSON.stringify([...watch])); } catch { /* brak dostępu do pamięci przeglądarki */ } };

let companies = [], histData = {}, profile = "Zbalansowany", selected = null, query = "";
let sortId = "mcap:desc", sector = "", minScore = 0, presets = new Set(), onlyWatch = false, view = "detail", compare = [];
let watch = new Set(loadWatch());
let chartRange = "1Y"; // "1M" | "3M" | "6M" | "1Y" | "MAX"
let chartOffset = 0; // przesuniecie okna w punktach (0 = najnowsze)
let changesPeriod = "1W"; // "1W" | "1M" | "1Y"

// ===== Pomocnicze =====
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l").toLowerCase();
const good = (name, v) => AXES[name].invert ? 100 - v : v;
const color = g => g == null ? "var(--muted)" : g >= 65 ? "var(--good)" : g >= 40 ? "var(--mid)" : "var(--bad)";
const word = (name, v) => AXES[name].words[v < 35 ? 0 : v > 65 ? 2 : 1];
const label = v => v >= 65 ? "Wysoka ocena" : v >= 45 ? "Ocena średnia" : "Ocena niska";
const fmt = v => v == null ? "–" : v;
const fmtDatePL = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || "");
};
const fmtMonthPL = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  const months = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];
  return `${months[+m[2] - 1] || m[2]} ${m[1]}`;
};
const money = x => x == null ? "–" : x >= 1e9 ? (x / 1e9).toFixed(1) + " mld zł" : x >= 1e6 ? (x / 1e6).toFixed(0) + " mln zł" : Math.round(x / 1e3) + " tys. zł";
const gradient = n => AXES[n].invert ? ["var(--good)", "var(--bad)"] : ["var(--bad)", "var(--good)"];

const code = c => c.ticker.replace(/\.WA$/, "");
const clean = s => String(s || "").replace(/\s+C\.[A-Z]{4}\s+PLN$/i, "").replace(/\s+(S\.A\.?|SA|SPÓŁKA AKCYJNA|Spółka Akcyjna)$/i, "").trim();
const nameOf = c => {
  if (META[c.ticker]) return META[c.ticker].name;
  const short = clean(c.name);
  return short && norm(short) !== norm(code(c)) ? short : clean(c.longName) || code(c);
};
const market = c => c.market || (/C\.WETP/.test(c.name || "") ? "ETF" : /C\.XNCO/.test(c.name || "") ? "NewConnect" : "Rynek główny");

const HUES = [265, 215, 195, 170, 145, 40, 20, 355, 330, 285];  // różne kolory monogramów
const hue = c => HUES[[...code(c)].reduce((a, ch) => a + ch.charCodeAt(0) * 31, 0) % HUES.length];
const initials = s => { const w = String(s).split(/[\s\-–\/&.]+/).filter(x => /\p{L}/u.test(x)); return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || "?").slice(0, 2)).toUpperCase(); };

// Ikona: własny plik z folderu logos/ (pobiera go get_logos.py; może też być logos/KOD.svg lub .jpg).
// Spółki bez logo mają kolorowy monogram z inicjałami nazwy.
const ico = (c, big) => {
  const k = code(c);
  return `<span class="ico${big ? " big" : ""}" style="--h:${hue(c)}">${esc(initials(nameOf(c)))}<img src="logos/${esc(k)}.png" alt="" loading="lazy" data-next="${esc(`logos/${k}.svg|logos/${k}.jpg`)}" onerror="icoFail(this)"></span>`;
};
function icoFail(img) {
  const list = img.dataset.next ? img.dataset.next.split("|") : [];
  if (list.length) { img.src = list.shift(); img.dataset.next = list.join("|"); } else img.remove();
}

// Podsumowanie = średnia ważona "dobrych" wartości dostępnych wskaźników (null, gdy brak jakichkolwiek danych)
function total(c, prof = profile) {
  let sum = 0, w = 0;
  for (const n of NAMES) {
    const p = c.pillars[n];
    if (p) { sum += good(n, p.value) * PROFILES[prof][n]; w += PROFILES[prof][n]; }
  }
  return w ? Math.round(sum / w) : null;
}
const yearChange = c => { const p = c.chart?.p; return p && p.length > 1 ? (p[p.length - 1] / p[0] - 1) * 100 : null; };

// ===== Sortowanie i filtrowanie =====
function sortOptions() {
  const groups = [["Alfabetycznie", [["az", "A–Z (rosnąco)"], ["za", "Z–A (malejąco)"]]]];
  groups.push(["Ocena", [["p:Zbalansowany:desc", "malejąco (od najwyższej)"], ["p:Zbalansowany:asc", "rosnąco (od najniższej)"]]]);
  for (const [n, [lo, hi]] of Object.entries(SORT_AXES)) groups.push([`Wskaźnik: ${n}`, [[`a:${n}:asc`, lo], [`a:${n}:desc`, hi]]]);
  groups.push(["Kapitalizacja", [["mcap:desc", "malejąco (od największej)"], ["mcap:asc", "rosnąco (od najmniejszej)"]]]);
  groups.push(["Dywidenda", [["d:desc", "malejąco (od największej)"], ["d:asc", "rosnąco (od najmniejszej)"]]]);
  return groups;
}

function comparator() {
  const byName = (x, y) => nameOf(x).localeCompare(nameOf(y), "pl");
  if (sortId === "az") return byName;
  if (sortId === "za") return (x, y) => byName(y, x);
  const [kind, arg, dir] = sortId.split(":");
  const sign = dir === "asc" ? 1 : -1;
  const key = kind === "p" ? c => total(c, arg) : kind === "a" ? c => pv(c, arg) : kind === "mcap" ? c => c.extras?.marketCap ?? null : c => c.extras?.divYield ?? null;
  return (x, y) => {
    const kx = key(x), ky = key(y);
    if (kx == null && ky == null) return byName(x, y);
    if (kx == null) return 1;
    if (ky == null) return -1;
    return (kx - ky) * sign || byName(x, y);
  };
}

function visible() {
  const q = norm(query.trim());
  const rows = companies.filter(c =>
    (!onlyWatch || watch.has(c.ticker)) &&
    (!sector || sectorPL(c.sector) === sector) &&
    (!minScore || (total(c) ?? -1) >= minScore) &&
    [...presets].every(p => PRESETS[p].test(c)) &&
    (!q || norm([nameOf(c), code(c), c.longName, c.sector, sectorPL(c.sector)].join(" ")).includes(q)));
  return rows.sort(comparator());
}

// ===== Lista spółek =====
function renderList() {
  const rows = visible();
  document.getElementById("count").textContent = `Pokazano ${rows.length} z ${companies.length} spółek`;
  const alpha = sortId === "az" || sortId === "za";
  let prevLetter = "", html = "";
  for (const c of rows) {
    if (alpha) {
      const L = nameOf(c).charAt(0).toUpperCase() || "#";
      if (L !== prevLetter) { html += `<li class="letter" aria-hidden="true">${esc(L)}</li>`; prevLetter = L; }
    }
    const v = total(c), t = c.ticker, star = watch.has(t), inCmp = compare.includes(t);
    html += `<li class="entry"><button class="item" aria-pressed="${t === selected}" data-t="${esc(t)}">
      ${ico(c)}
      <span class="txt"><span class="n"><span class="nm">${esc(nameOf(c))}</span><span class="code">${esc(code(c))}</span></span>
      <span class="s">${c.price ? c.price + " zł" : ""}</span></span>
      <span class="num" style="color:${color(v)}">${fmt(v)}</span></button>
      <div class="acts">
        <button class="act${star ? " on" : ""}" data-star="${esc(t)}" aria-pressed="${star}" aria-label="Obserwuj: ${esc(nameOf(c))}" title="Obserwuj">${star ? "★" : "☆"}</button>
        <button class="act${inCmp ? " on" : ""}" data-cmp="${esc(t)}" aria-pressed="${inCmp}" aria-label="Porównaj: ${esc(nameOf(c))}" title="Dodaj do porównania">⇄</button>
      </div></li>`;
  }
  document.getElementById("list").innerHTML = html || `<li class="empty">Brak spółek spełniających kryteria${query ? ` dla „${esc(query)}”` : ""}.</li>`;
}

// ===== Filtry i przyciski =====
function renderFilters() {
  document.getElementById("chips").innerHTML =
    `<button class="chip${onlyWatch ? " on" : ""}" data-watchfilter="1" aria-pressed="${onlyWatch}">★ Obserwowane (${watch.size})</button>` +
    Object.entries(PRESETS).map(([id, p]) => `<button class="chip${presets.has(id) ? " on" : ""}" data-preset="${id}" aria-pressed="${presets.has(id)}">${p.label}</button>`).join("") +
    `<button class="chip clear" data-clear="1">Wyczyść filtry</button>`;
  const n = (sector ? 1 : 0) + (minScore ? 1 : 0) + presets.size + (onlyWatch ? 1 : 0);
  document.getElementById("fcount").textContent = n ? `(${n})` : "";
}
function renderProfiles() {
  const el = document.getElementById("profiles");
  if (el) { el.innerHTML = ""; el.style.display = "none"; }
}

// ===== Panel: wspólne elementy =====
const spec = (n, val, small) => { const [a, b] = gradient(n); return `<div class="spec${small ? " sm" : ""}" style="--a:${a};--b:${b}"><i class="mk" style="left:${val}%"></i></div>`; };

const relText = (n, p, c) => {
  if (p.rel == null) return "";
  const where = p.scope === "sektor" ? `z sektora ${sectorPL(c.sector)}` : "z całego rynku";
  if (n === "Wycena") return p.rel < 50 ? `tańsza niż ${100 - p.rel}% spółek ${where}` : `droższa niż ${p.rel}% spółek ${where}`;
  if (n === "Jakość") return `jakość wyższa niż ${p.rel}% spółek ${where}`;
  return "";
};

function buildDates(src, len) {
  const explicit = Array.isArray(src?.d) ? src.d : (Array.isArray(src?.dates) ? src.dates : null);
  if (explicit && explicit.length === len) return explicit.slice();
  const fromStr = src?.from || "", toStr = src?.to || "";
  const t0 = Date.parse(fromStr), t1 = Date.parse(toStr);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0 || len < 2) {
    return Array.from({ length: len }, (_, i) => i === 0 ? fromStr : (i === len - 1 ? toStr : ""));
  }
  return Array.from({ length: len }, (_, i) => new Date(t0 + (t1 - t0) * (i / (len - 1))).toISOString().slice(0, 10));
}

function resampleByGranularity(values, dates, range) {
  if (!values.length) return { p: [], dates: [] };
  if (range === "1M" || range === "3M") {
    return { p: values.slice(), dates: dates.slice() };
  }
  if (range === "6M" || range === "1Y") {
    const buckets = new Map();
    for (let i = 0; i < values.length; i++) {
      const dStr = dates[i] || "";
      const dt = new Date(dStr + "T00:00:00Z");
      let key = "";
      if (Number.isFinite(dt.getTime())) {
        const day = dt.getUTCDay() || 7;
        const mon = new Date(dt.getTime() - (day - 1) * 86400000);
        key = mon.toISOString().slice(0, 10);
      } else {
        key = "w_" + Math.floor(i / 5);
      }
      buckets.set(key, { v: values[i], d: dStr });
    }
    const rows = [...buckets.values()];
    return { p: rows.map(r => r.v), dates: rows.map(r => r.d) };
  }
  const buckets = new Map();
  for (let i = 0; i < values.length; i++) {
    const dStr = dates[i] || "";
    const key = /^\d{4}-\d{2}/.test(dStr) ? dStr.slice(0, 7) : "m_" + Math.floor(i / 22);
    buckets.set(key, { v: values[i], d: dStr });
  }
  const rows = [...buckets.values()];
  return { p: rows.map(r => r.v), dates: rows.map(r => r.d) };
}

function sliceChartSeries(chart, range, offset = 0) {
  const hasMax = chart?.max?.p?.length >= 2;
  const src = (range === "MAX" && hasMax) ? chart.max : chart;
  const fullP = src?.p || [];
  if (fullP.length < 2) return { p: [], dates: [], from: src?.from || "", to: src?.to || "", totalLen: 0, startIdx: 0, maxOff: 0, off: 0 };

  const fullDates = buildDates(src, fullP.length);
  let baseP = fullP, baseDates = fullDates;

  if (range !== "MAX") {
    const daysMap = { "1M": 31, "3M": 92, "6M": 183, "1Y": 366 };
    const spanDays = daysMap[range] ?? 366;
    const tEnd = Date.parse(fullDates[fullDates.length - 1]);
    if (Number.isFinite(tEnd)) {
      const cut = tEnd - spanDays * 86400000;
      let sIdx = 0;
      while (sIdx < fullDates.length - 2 && Date.parse(fullDates[sIdx]) < cut) sIdx++;
      baseP = fullP.slice(sIdx);
      baseDates = fullDates.slice(sIdx);
    }
  }

  const agg = resampleByGranularity(baseP, baseDates, range);
  const spanMap = { "1M": 23, "3M": 66, "6M": 26, "1Y": 52, "MAX": agg.p.length };
  const win = Math.min(agg.p.length, Math.max(2, spanMap[range] ?? agg.p.length));
  const maxOff = Math.max(0, agg.p.length - win);
  const off = Math.max(0, Math.min(maxOff, offset));
  const endIdx = agg.p.length - off;
  const startIdx = Math.max(0, endIdx - win);

  const p = agg.p.slice(startIdx, endIdx);
  const dates = agg.dates.slice(startIdx, endIdx);
  return {
    p,
    dates,
    from: dates[0] || "",
    to: dates[dates.length - 1] || "",
    totalLen: agg.p.length,
    startIdx,
    maxOff,
    off
  };
}

function chartHTML(c) {
  const rawP = c.chart?.p;
  if (!rawP || rawP.length < 10) return "";
  const winData = sliceChartSeries(c.chart, chartRange, chartOffset);
  const p = winData.p;
  const W = 600, H = 176, padX = 6, padY = 12;
  const min = Math.min(...p), max = Math.max(...p), rng = max - min || 1;
  const x = i => padX + (W - 2 * padX) * i / (p.length - 1);
  const y = v => padY + (H - 2 * padY) * (1 - (v - min) / rng);
  const coords = p.map((v, i) => [x(i), y(v)]);
  const chg = p.length > 1 ? (p[p.length - 1] / p[0] - 1) * 100 : 0;
  const upCol = "#22C55E", dnCol = "#EF4444", flatCol = "#94A3B8";
  const segs = [];
  for (let i = 1; i < coords.length; i++) {
    const [x1, y1] = coords[i - 1], [x2, y2] = coords[i];
    const d = p[i] - p[i - 1];
    const col = d > 0 ? upCol : d < 0 ? dnCol : flatCol;
    segs.push(`<line pathLength="1" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="2.4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`);
  }
  const poly = coords.map(([xi, yi]) => `${xi.toFixed(1)},${yi.toFixed(1)}`).join(" ");
  const gradId = "cg_" + code(c).replace(/[^a-zA-Z0-9]/g, "_");
  const baseCol = chg >= 0 ? upCol : dnCol;
  const grids = [0.25, 0.5, 0.75].map(r => {
    const gy = (padY + (H - 2 * padY) * r).toFixed(1);
    return `<line x1="${padX}" y1="${gy}" x2="${W - padX}" y2="${gy}" class="cGrid"/>`;
  }).join("");
  const minY = y(min).toFixed(1), maxY = y(max).toFixed(1);
  const ranges = ["1M", "3M", "6M", "1Y", "MAX"];
  const rangeBtns = ranges.map(r => `<button type="button" class="rBtn${chartRange === r ? " on" : ""}" data-range="${r}">${r}</button>`).join("");
  const encoded = encodeURIComponent(JSON.stringify({ p: p.map(Number), dates: winData.dates, range: chartRange, from: winData.from, to: winData.to, maxOff: winData.maxOff, off: winData.off }));
  const footFmt = chartRange === "MAX" ? fmtMonthPL : fmtDatePL;
  return `<div class="chart" data-chart="${encoded}">
    <div class="chartHead">
      <div class="chartLeft"><span>Kurs (${esc(chartRange)})</span><div class="rangeBar">${rangeBtns}</div></div>
      <span class="chgBadge ${chg >= 0 ? "up" : "dn"}">${chg >= 0 ? "+" : ""}${chg.toFixed(1)}%</span>
    </div>
    <div class="chartStage">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Wykres kursu">
        <defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${baseCol};stop-opacity:.26"/><stop offset="1" style="stop-color:${baseCol};stop-opacity:0"/></linearGradient></defs>
        ${grids}
        <line x1="${padX}" y1="${maxY}" x2="${W - padX}" y2="${maxY}" class="cRef max"/>
        <line x1="${padX}" y1="${minY}" x2="${W - padX}" y2="${minY}" class="cRef min"/>
        <path d="M${coords[0][0].toFixed(1)},${H - padY} L${poly.replace(/ /g, " L")} L${coords[coords.length - 1][0].toFixed(1)},${H - padY}Z" style="fill:url(#${gradId})"/>
        <g class="segLines">${segs.join("")}</g>
      </svg>
      <div class="cCrossX" aria-hidden="true"></div>
      <div class="cDot" aria-hidden="true"></div>
      <div class="cTip" role="tooltip"></div>
    </div>
    <div class="chartFoot"><span>${esc(footFmt(winData.from))}</span><span>min ${min.toFixed(2)} · max ${max.toFixed(2)} zł</span><span>${esc(footFmt(winData.to))}</span></div>
  </div>`;
}

// ===== Panel: Szczegóły =====
function detailHTML() {
  const c = companies.find(x => x.ticker === selected) || companies[0];
  if (!c) return "";
  const v = total(c), L = 251.33, t = c.ticker, ex = c.extras || {};
  const rows = NAMES.filter(n => c.pillars[n]).map(n => {
    const a = AXES[n], p = c.pillars[n], rel = relText(n, p, c);
    return `<div class="pillar">
      <div class="row"><span>${n}</span><span class="w" style="color:${color(good(n, p.value))}">${word(n, p.value)}</span></div>
      ${spec(n, p.value)}
      <div class="ends"><span>${a.low}</span><span>${a.high}</span></div>
      ${p.note ? `<p>${esc(p.note)}</p>` : ""}${rel ? `<p class="rel">${esc(rel)}</p>` : ""}</div>`;
  }).join("");
  const missing = NAMES.filter(n => !c.pillars[n]);
  const chips = [
    ["Dywidenda", ex.divYield != null ? ex.divYield + "%" : null],
    ["Dług netto/EBITDA", ex.netDebtEbitda != null ? ex.netDebtEbitda : null],
    ["Kapitalizacja", ex.marketCap ? money(ex.marketCap) : null],
    ["Obrót dziennie", ex.turnover ? money(ex.turnover) : null]
  ].filter(x => x[1] != null).map(([k, val]) => `<span class="chip stat"><b>${k}</b> ${esc(val)}</span>`).join("");
  const lowLiq = ex.turnover != null && ex.turnover < 100000;
  const star = watch.has(t), inCmp = compare.includes(t);
  return `
    <div class="head">
      <svg class="gauge" viewBox="0 0 200 120" role="img" aria-label="Podsumowanie ${fmt(v)} na 100">
        <path class="t" d="M20 100 A80 80 0 0 1 180 100"/>
        <path class="v" d="M20 100 A80 80 0 0 1 180 100" stroke="${color(v)}" stroke-dasharray="${L}" stroke-dashoffset="${L * (1 - (v ?? 0) / 100)}"/>
        <text x="100" y="98">${fmt(v)}</text>
      </svg>
      <div class="who">${ico(c, true)}<div><h2>${esc(nameOf(c))}<span class="code">${esc(code(c))}</span></h2>
      <p class="verdict">${v == null ? "Brak danych do oceny tej spółki." : `Podsumowanie: ${label(v).toLowerCase()}.`}${c.sector ? " Sektor: " + esc(sectorPL(c.sector)) + "." : ""}</p></div></div>
      <div class="btns"><button class="btn${star ? " on" : ""}" data-star="${esc(t)}" aria-pressed="${star}">${star ? "★ Obserwujesz" : "☆ Obserwuj"}</button>
      <button class="btn${inCmp ? " on" : ""}" data-cmp="${esc(t)}" aria-pressed="${inCmp}">⇄ ${inCmp ? "W porównaniu" : "Porównaj"}</button></div>
    </div>
    ${lowLiq ? `<div class="warn"><b>Niska płynność.</b> Średni obrót to tylko ok. ${money(ex.turnover)} dziennie. Kurs takiej spółki może gwałtownie skakać, a jej ocena jest mniej wiarygodna.</div>` : ""}
    ${chips ? `<div class="chips stats">${chips}</div>` : ""}
    ${chartHTML(c)}
    <div class="pillars">${rows}</div>
    ${(() => {
      const scored = NAMES.filter(n => c.pillars[n]).map(n => ({
        name: n,
        g: good(n, c.pillars[n].value),
        w: word(n, c.pillars[n].value)
      }));
      const best = scored.filter(x => x.g >= 65).sort((a, b) => b.g - a.g);
      const weak = scored.filter(x => x.g < 40).sort((a, b) => a.g - b.g);
      const peers = companies
        .filter(x => x.ticker !== c.ticker && x.sector === c.sector && total(x) != null)
        .sort((a, b) => Math.abs((total(b) ?? 0) - (v ?? 0)) - Math.abs((total(a) ?? 0) - (v ?? 0)))
        .slice(0, 3);
      return `<div class="scrInsights">
        <div class="scrBox">
          <div class="scrBoxTitle">Szybki bilans spółki</div>
          <div class="scrPillList">
            ${best.length ? best.map(x => `<span class="scrPill good">▲ ${esc(x.name)}: ${esc(x.w)}</span>`).join("") : `<span class="scrPill mid">Brak wyraźnych mocnych stron</span>`}
            ${weak.length ? weak.map(x => `<span class="scrPill bad">▼ ${esc(x.name)}: ${esc(x.w)}</span>`).join("") : ""}
          </div>
          <div class="scrActionRow">
            <button type="button" class="scrMiniBtn" data-v="changes">Zobacz zmiany (7d/30d/1R)</button>
            <button type="button" class="scrMiniBtn" data-v="about">Pełny opis spółki</button>
          </div>
        </div>
        <div class="scrBox">
          <div class="scrBoxTitle">Podobne w sektorze (${esc(sectorPL(c.sector))})</div>
          <div class="scrPillList">
            ${peers.length
              ? peers.map(p => `<button type="button" class="scrPill mid" data-t="${esc(p.ticker)}" style="cursor:pointer">${esc(nameOf(p))} · ${total(p)}</button>`).join("")
              : `<span class="scrPill mid">Brak innych spółek w tym sektorze</span>`}
          </div>
        </div>
      </div>`;
    })()}
    ${missing.length && v != null ? `<p class="foot">Brak danych dla: ${missing.join(", ")}. Podsumowanie liczone z pozostałych wskaźników.</p>` : ""}`;
}

// ===== Panel: Porównanie =====
function compareHTML() {
  const list = compare.map(t => companies.find(c => c.ticker === t)).filter(Boolean);
  if (!list.length) return `<p class="hint">Wybierz 2–3 spółki przyciskiem <b>⇄</b> na liście (albo „Porównaj” w szczegółach), a pojawi się tu zestawienie obok siebie.</p>`;
  const cell = (inner, cls = "") => `<div class="cell ${cls}">${inner}</div>`;
  let h = cell("", "corner");
  for (const c of list) h += cell(`<div class="ch">${ico(c)}<div><b>${esc(nameOf(c))}</b><span class="code">${esc(code(c))}</span></div><button class="x" data-rm="${esc(c.ticker)}" aria-label="Usuń z porównania: ${esc(nameOf(c))}">×</button></div>`, "head");
  h += cell("Podsumowanie", "lab");
  for (const c of list) { const v = total(c); h += cell(`<span class="big" style="color:${color(v)}">${fmt(v)}</span>`); }
  for (const n of NAMES) {
    h += cell(n, "lab");
    for (const c of list) { const p = c.pillars[n]; h += cell(p ? `<span style="color:${color(good(n, p.value))};font-weight:500">${word(n, p.value)}</span>${spec(n, p.value, true)}` : `<span class="muted">brak danych</span>`); }
  }
  const extra = [["Dywidenda", c => c.extras?.divYield != null ? c.extras.divYield + "%" : "–"], ["Kapitalizacja", c => money(c.extras?.marketCap)], ["Zmiana kursu 1 rok", c => { const y = yearChange(c); return y == null ? "–" : (y >= 0 ? "+" : "") + y.toFixed(1) + "%"; }], ["Sektor", c => esc(sectorPL(c.sector))]];
  for (const [k, f] of extra) { h += cell(k, "lab"); for (const c of list) h += cell(f(c)); }
  return `<div class="cmp" style="--n:${list.length}">${h}</div>` + (list.length < 2 ? `<p class="hint">Dodaj jeszcze jedną spółkę, żeby je porównać.</p>` : "");
}

// ===== Panel: Zmiany =====
(function injectChangesStyles() {
  if (document.getElementById("scr-changes-style")) return;
  const st = document.createElement("style");
  st.id = "scr-changes-style";
  st.textContent = `
    @keyframes chgFadeUp {
      from { opacity: 0; transform: translateY(8px) scale(0.99); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }
    @keyframes chgDrawLine {
      to { stroke-dashoffset: 0; }
    }
    @keyframes chgAreaIn {
      from { opacity: 0; }
      to   { opacity: 1; }
    }
    @keyframes chgPulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(124, 58, 237, 0.35); }
      50%      { box-shadow: 0 0 18px 2px rgba(124, 58, 237, 0.25); }
    }
    .chgWrap {
      display: flex;
      flex-direction: column;
      gap: 14px;
      margin-top: 12px;
      animation: chgFadeUp 0.32s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .chgTop {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 12px 14px;
      border-radius: 14px;
      background: linear-gradient(135deg, rgba(124,58,237,0.14), rgba(59,130,246,0.06));
      border: 1px solid rgba(139, 92, 246, 0.25);
      backdrop-filter: blur(8px);
    }
    .chgTitle {
      font-size: 16px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
      letter-spacing: -0.01em;
    }
    .chgSeg {
      position: relative;
      display: inline-flex;
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.2);
      border-radius: 12px;
      padding: 3px;
      gap: 3px;
      box-shadow: inset 0 1px 2px rgba(0,0,0,0.45);
    }
    .chgSegBtn {
      position: relative;
      background: transparent;
      border: 0;
      color: #94a3b8;
      padding: 7px 14px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.18s ease, color 0.18s ease, background 0.22s ease, box-shadow 0.22s ease;
    }
    .chgSegBtn:hover {
      color: #f8fafc;
      background: rgba(255, 255, 255, 0.07);
      transform: translateY(-1px);
    }
    .chgSegBtn:active {
      transform: scale(0.96);
    }
    .chgSegBtn.on {
      color: #fff;
      background: linear-gradient(135deg, #7c3aed, #4f46e5);
      box-shadow: 0 4px 14px rgba(124, 58, 237, 0.45), inset 0 1px 0 rgba(255,255,255,0.25);
      animation: chgPulse 2.6s ease-in-out infinite;
    }
    .chgCards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    @media (min-width: 720px) {
      .chgCards { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    }
    .chgCard {
      position: relative;
      overflow: hidden;
      background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.015));
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 14px;
      padding: 12px 13px;
      transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.22s ease, box-shadow 0.22s ease;
      animation: chgFadeUp 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .chgCard:nth-child(2) { animation-delay: 0.04s; }
    .chgCard:nth-child(3) { animation-delay: 0.08s; }
    .chgCard:nth-child(4) { animation-delay: 0.12s; }
    .chgCard:hover {
      transform: translateY(-3px);
      border-color: rgba(139, 92, 246, 0.48);
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(139, 92, 246, 0.18);
    }
    .chgVal {
      font-size: 19px;
      font-weight: 800;
      margin: 4px 0 3px;
      letter-spacing: -0.02em;
    }
    .chgChartBox {
      position: relative;
      background: radial-gradient(circle at top left, rgba(124,58,237,0.12), transparent 55%), rgba(15, 23, 42, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 14px;
      padding: 12px 14px 10px;
      box-shadow: inset 0 1px 0 rgba(255,255,255,0.05);
    }
    .chgSvg {
      width: 100%;
      height: 152px;
      display: block;
      overflow: visible;
    }
    .chgGrid {
      stroke: rgba(148, 163, 184, 0.16);
      stroke-dasharray: 4 4;
      stroke-width: 1;
    }
    .chgArea {
      animation: chgAreaIn 0.7s ease-out both;
    }
    .chgLine {
      stroke-dasharray: 1400;
      stroke-dashoffset: 1400;
      animation: chgDrawLine 0.85s cubic-bezier(0.22, 1, 0.36, 1) forwards;
      filter: drop-shadow(0 0 8px currentColor);
    }
    .chgAxis {
      display: flex;
      justify-content: space-between;
      font-size: 11px;
      color: #94a3b8;
      margin-top: 8px;
      gap: 8px;
      flex-wrap: wrap;
    }
    .chgMetaGrid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 9px;
    }
    @media (min-width: 720px) {
      .chgMetaGrid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    .chgMetaItem {
      background: rgba(255,255,255,0.03);
      border: 1px solid rgba(148, 163, 184, 0.14);
      border-radius: 12px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 3px;
      font-size: 12px;
      transition: border-color 0.2s ease, transform 0.2s ease;
    }
    .chgMetaItem:hover {
      border-color: rgba(139, 92, 246, 0.4);
      transform: translateY(-2px);
    }
    .chgMetaItem span { color: #94a3b8; }
    .chgHistCard {
      background: rgba(15, 23, 42, 0.55);
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 14px;
      overflow: hidden;
    }
    .chgHistHead {
      display: flex;
      justify-content: space-between;
      padding: 10px 14px;
      font-size: 12px;
      color: #cbd5e1;
      background: rgba(255,255,255,0.03);
      border-bottom: 1px solid rgba(148, 163, 184, 0.12);
    }
    .chgHistList { display: flex; flex-direction: column; }
    .chgHistRow {
      display: grid;
      grid-template-columns: 1fr auto auto;
      gap: 14px;
      align-items: center;
      padding: 9px 14px;
      font-size: 13px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.08);
      transition: background 0.16s ease, padding-left 0.16s ease;
    }
    .chgHistRow:hover {
      background: rgba(124, 58, 237, 0.12);
      padding-left: 18px;
    }
    .chgHistRow:last-child { border-bottom: 0; }
    .scrInsights {
      margin-top: 14px;
      display: grid;
      grid-template-columns: 1fr;
      gap: 10px;
    }
    @media (min-width: 720px) {
      .scrInsights { grid-template-columns: 1.2fr 1fr; }
    }
    .scrBox {
      background: linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.015));
      border: 1px solid rgba(148, 163, 184, 0.16);
      border-radius: 14px;
      padding: 12px 14px;
    }
    .scrBoxTitle {
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #cbd5e1;
      margin-bottom: 8px;
    }
    .scrPillList {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .scrPill {
      font-size: 12px;
      padding: 5px 9px;
      border-radius: 999px;
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: rgba(15, 23, 42, 0.55);
    }
    .scrPill.good { border-color: rgba(34, 197, 94, 0.45); color: #86efac; }
    .scrPill.bad  { border-color: rgba(239, 68, 68, 0.45); color: #fca5a5; }
    .scrPill.mid  { border-color: rgba(148, 163, 184, 0.35); color: #e2e8f0; }
    .scrActionRow {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }
    .scrMiniBtn {
      background: rgba(124, 58, 237, 0.16);
      border: 1px solid rgba(139, 92, 246, 0.4);
      color: #f8fafc;
      padding: 6px 11px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .scrMiniBtn:hover { background: rgba(124, 58, 237, 0.28); }
  `;
  document.head.appendChild(st);
})();

function changesHTML() {
  const c = companies.find(x => x.ticker === selected) || companies[0];
  if (!c) return `<p class="hint">Brak wybranej spółki.</p>`;

  const cfg = {
    "1W": { label: "Tygodniowa", days: 7,   short: "7d" },
    "1M": { label: "Miesięczna", days: 30,  short: "30d" },
    "1Y": { label: "Roczna",     days: 365, short: "1R" }
  };
  const per = cfg[changesPeriod] || cfg["1W"];

  const cp = Array.isArray(c.chart?.p) ? c.chart.p : [];
  const cd = Array.isArray(c.chart?.d) ? c.chart.d : [];
  const lastDateStr = c.asof || (cd.length ? cd[cd.length - 1] : new Date().toISOString().slice(0, 10));
  const lastMs = Date.parse(lastDateStr + "T00:00:00Z") || Date.now();
  const cutoffIso = new Date(lastMs - per.days * 86400000).toISOString().slice(0, 10);

  let pBase = null, pLast = null, pDateBase = "", pDateLast = "";
  let pSlice = [], dSlice = [];
  if (cp.length >= 2) {
    if (cd.length === cp.length) {
      const idxStart = Math.max(0, cd.findIndex(dt => dt >= cutoffIso));
      pSlice = cp.slice(idxStart);
      dSlice = cd.slice(idxStart);
    } else {
      const approx = Math.min(cp.length, Math.max(2, Math.round(per.days * 0.72)));
      pSlice = cp.slice(-approx);
      dSlice = Array.from({ length: pSlice.length }, (_, i) => `#${i + 1}`);
    }
    if (pSlice.length >= 2) {
      pBase = Number(pSlice[0]);
      pLast = Number(pSlice[pSlice.length - 1]);
      pDateBase = dSlice[0];
      pDateLast = dSlice[dSlice.length - 1];
    }
  }

  const priceChgPct = (pBase && pLast && pBase > 0) ? ((pLast / pBase - 1) * 100) : null;
  const priceDelta = (pBase != null && pLast != null) ? (pLast - pBase) : null;

  let trendWord = "Boczny", trendColor = "var(--mid)";
  if (priceChgPct != null) {
    if (priceChgPct >= 5) { trendWord = "Wzrostowy"; trendColor = "var(--good)"; }
    else if (priceChgPct <= -5) { trendWord = "Spadkowy"; trendColor = "var(--bad)"; }
    else { trendWord = "Boczny"; trendColor = "var(--mid)"; }
  }

  const hAll = (histData && histData[c.ticker]) || [];
  const hPeriod = hAll.filter(e => String(e[0]) >= cutoffIso);
  let scoreFirst = null, scoreLast = null, scoreDelta = null;
  if (hPeriod.length >= 2) {
    scoreFirst = Number(hPeriod[0][1]);
    scoreLast = Number(hPeriod[hPeriod.length - 1][1]);
    scoreDelta = scoreLast - scoreFirst;
  } else if (hAll.length >= 1) {
    scoreLast = Number(hAll[hAll.length - 1][1]);
  }

  const ex = c.extras || {};
  const divStr = ex.divYield != null ? `${ex.divYield}%` : "–";
  const ndStr = ex.netDebtEbitda != null ? String(ex.netDebtEbitda) : "–";

  let hiStr = "–", loStr = "–", volStr = "–";
  let maxDdPct = null, posSessionsPct = null, avgStepPct = null, rangePosPct = null, streakUp = 0, streakDn = 0;
  let scoreMin = null, scoreMax = null;

  if (hPeriod.length) {
    const scVals = hPeriod.map(e => Number(e[1])).filter(Number.isFinite);
    if (scVals.length) {
      scoreMin = Math.min(...scVals);
      scoreMax = Math.max(...scVals);
    }
  }

  if (pSlice.length >= 2) {
    const nums = pSlice.map(Number);
    const hi = Math.max(...nums);
    const lo = Math.min(...nums);
    hiStr = `${hi.toFixed(2)} zł`;
    loStr = `${lo.toFixed(2)} zł`;
    if (hi > lo) rangePosPct = ((nums[nums.length - 1] - lo) / (hi - lo)) * 100;

    let peak = nums[0], worstDd = 0;
    const rets = [];
    let upCnt = 0, curUp = 0, curDn = 0;
    for (let i = 1; i < nums.length; i++) {
      const a = nums[i - 1], b = nums[i];
      if (a > 0) {
        const r = (b / a - 1) * 100;
        rets.push(r);
        if (r > 0) { upCnt++; curUp++; curDn = 0; streakUp = Math.max(streakUp, curUp); }
        else if (r < 0) { curDn++; curUp = 0; streakDn = Math.max(streakDn, curDn); }
        else { curUp = 0; curDn = 0; }
      }
      if (b > peak) peak = b;
      if (peak > 0) {
        const dd = ((b - peak) / peak) * 100;
        if (dd < worstDd) worstDd = dd;
      }
    }
    maxDdPct = worstDd;
    if (rets.length) {
      posSessionsPct = (upCnt / rets.length) * 100;
      avgStepPct = rets.reduce((s, x) => s + x, 0) / rets.length;
      const avg = avgStepPct;
      const sd = Math.sqrt(rets.reduce((s, x) => s + (x - avg) ** 2, 0) / rets.length);
      volStr = `±${sd.toFixed(1)}%`;
    }
  }

  // 4. karta KPI — zależna wyłącznie od wybranego interwału czasowego
  const fourthCard = changesPeriod === "1W"
    ? {
        label: "Sesje na plusie (7d)",
        val: posSessionsPct != null ? `${posSessionsPct.toFixed(0)}%` : "–",
        valCol: posSessionsPct == null ? "var(--muted)" : (posSessionsPct >= 50 ? "var(--good)" : "var(--bad)"),
        sub: `Max seria: ↑${streakUp} / ↓${streakDn}`
      }
    : changesPeriod === "1M"
      ? {
          label: "Max obsunięcie (30d)",
          val: maxDdPct != null ? `${maxDdPct.toFixed(1)}%` : "–",
          valCol: maxDdPct == null ? "var(--muted)" : (maxDdPct > -8 ? "var(--mid)" : "var(--bad)"),
          sub: avgStepPct != null ? `Śr. krok: ${avgStepPct >= 0 ? "+" : ""}${avgStepPct.toFixed(2)}%` : "brak serii"
        }
      : {
          label: "Pozycja w zakresie (1R)",
          val: rangePosPct != null ? `${rangePosPct.toFixed(0)}%` : "–",
          valCol: rangePosPct == null ? "var(--muted)" : (rangePosPct >= 65 ? "var(--good)" : rangePosPct <= 35 ? "var(--bad)" : "var(--mid)"),
          sub: `Max DD: ${maxDdPct != null ? `${maxDdPct.toFixed(1)}%` : "–"}`
        };

  let chartSvg = "";
  if (pSlice.length >= 2) {
    const nums = pSlice.map(Number);
    const minV = Math.min(...nums), maxV = Math.max(...nums), span = Math.max(0.01, maxV - minV);
    const W = 560, H = 152, px = 10, py = 14;
    const coords = nums.map((v, i) => {
      const x = px + ((W - 2 * px) * i) / (nums.length - 1);
      const y = py + ((H - 2 * py) * (1 - (v - minV) / span));
      return [x, y];
    });
    const isUp = (priceChgPct ?? 0) >= 0;
    const stroke = isUp ? "#22C55E" : "#EF4444";
    const poly = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const area = `M${coords[0][0].toFixed(1)},${H - py} L${poly.replace(/ /g, " L")} L${coords[coords.length - 1][0].toFixed(1)},${H - py}Z`;
    const gid = "chgGrad_" + code(c).replace(/[^a-zA-Z0-9]/g, "_") + "_" + changesPeriod;
    const lastPt = coords[coords.length - 1];
    chartSvg = `
      <div class="chgChartBox">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chgSvg" role="img" aria-label="Wykres zmian ${esc(per.label)}">
          <defs>
            <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${stroke}" stop-opacity="0.34"/>
              <stop offset="100%" stop-color="${stroke}" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <line x1="${px}" y1="${(H * 0.25).toFixed(1)}" x2="${W - px}" y2="${(H * 0.25).toFixed(1)}" class="chgGrid"/>
          <line x1="${px}" y1="${(H * 0.5).toFixed(1)}" x2="${W - px}" y2="${(H * 0.5).toFixed(1)}" class="chgGrid"/>
          <line x1="${px}" y1="${(H * 0.75).toFixed(1)}" x2="${W - px}" y2="${(H * 0.75).toFixed(1)}" class="chgGrid"/>
          <path class="chgArea" d="${area}" fill="url(#${gid})"/>
          <polyline class="chgLine" fill="none" stroke="${stroke}" style="color:${stroke}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" points="${poly}"/>
          <circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="4.5" fill="${stroke}" stroke="#0f172a" stroke-width="2"/>
        </svg>
        <div class="chgAxis">
          <span>${esc(fmtDatePL(pDateBase))}</span>
          <span>Min ${loStr} · Max ${hiStr}</span>
          <span>${esc(fmtDatePL(pDateLast))}</span>
        </div>
      </div>`;
  }

  const pCol = priceChgPct == null ? "var(--muted)" : (priceChgPct >= 0 ? "var(--good)" : "var(--bad)");
  const pSign = priceChgPct == null ? "" : (priceChgPct > 0 ? "+" : "");
  const sCol = scoreDelta == null ? "var(--muted)" : (scoreDelta > 0 ? "var(--good)" : scoreDelta < 0 ? "var(--bad)" : "var(--muted)");
  const sSign = scoreDelta == null ? "" : (scoreDelta > 0 ? "+" : "");

  const metaItems = [
    ["Zakres " + per.short, `${loStr} – ${hiStr}`],
    ["Max obsunięcie " + per.short, maxDdPct != null ? `${maxDdPct.toFixed(1)}%` : "–"],
    ["Śr. zmiana kroku", avgStepPct != null ? `${avgStepPct >= 0 ? "+" : ""}${avgStepPct.toFixed(2)}%` : "–"],
    ["Udział sesji ↑", posSessionsPct != null ? `${posSessionsPct.toFixed(0)}%` : "–"],
    ["Serie ↑ / ↓", `↑${streakUp} / ↓${streakDn}`],
    ["Zakres ocen " + per.short, (scoreMin != null && scoreMax != null) ? `${scoreMin} – ${scoreMax} pkt` : "–"],
    ["Liczba notowań", pSlice.length ? `${pSlice.length} pkt` : "–"],
    ["Dywidenda (stat.)", divStr],
    ["Dług netto/EBITDA", ndStr]
  ];

  const histRows = hPeriod.length
    ? hPeriod.slice().reverse().map((e, idx, arr) => {
        const prev = arr[idx + 1];
        const diff = prev ? Number(e[1]) - Number(prev[1]) : null;
        const dTxt = diff == null ? "start" : (diff > 0 ? `+${diff}` : `${diff}`);
        const dCol = diff == null ? "var(--muted)" : (diff > 0 ? "var(--good)" : diff < 0 ? "var(--bad)" : "var(--muted)");
        return `<div class="chgHistRow"><span>${esc(fmtDatePL(e[0]))}</span><b>${e[1]} pkt</b><span style="color:${dCol}">${dTxt}</span></div>`;
      }).join("")
    : `<div class="muted" style="padding:10px 14px;">Brak zapisów oceny w historii dla tego okresu.</div>`;

  const btns = [
    ["1W", "Tygodniowa"],
    ["1M", "Miesięczna"],
    ["1Y", "Roczna"]
  ].map(([id, lbl]) => `<button type="button" class="chgSegBtn${changesPeriod === id ? " on" : ""}" data-chgperiod="${id}" aria-pressed="${changesPeriod === id}">${lbl}</button>`).join("");

  return `
    <div class="chgWrap" key="${esc(changesPeriod)}">
      <div class="chgTop">
        <div>
          <div class="chgTitle">${esc(nameOf(c))} <span class="code">${esc(code(c))}</span></div>
          <div class="s">Okres: ${esc(per.label)} (${esc(fmtDatePL(cutoffIso))} – ${esc(fmtDatePL(lastDateStr))})</div>
        </div>
        <div class="chgSeg" role="group" aria-label="Okres zmian">${btns}</div>
      </div>

      <div class="chgCards">
        <div class="chgCard">
          <div class="s">Zmiana kursu (${per.short})</div>
          <div class="chgVal" style="color:${pCol}">${priceChgPct != null ? `${pSign}${priceChgPct.toFixed(1)}%` : "–"}</div>
          <div class="s">${(pBase != null && pLast != null) ? `${pBase.toFixed(2)} → ${pLast.toFixed(2)} zł (${priceDelta >= 0 ? "+" : ""}${priceDelta.toFixed(2)})` : "brak danych"}</div>
        </div>
        <div class="chgCard">
          <div class="s">Trend w tym czasie</div>
          <div class="chgVal" style="color:${trendColor}">${trendWord}</div>
          <div class="s">Wahania dzienne: ${volStr}</div>
        </div>
        <div class="chgCard">
          <div class="s">Zmiana oceny (${per.short})</div>
          <div class="chgVal" style="color:${sCol}">${scoreDelta != null ? `${sSign}${scoreDelta} pkt` : (scoreLast != null ? `${scoreLast} pkt` : "–")}</div>
          <div class="s">${(scoreFirst != null && scoreLast != null) ? `${scoreFirst} → ${scoreLast} pkt` : "brak serii"}</div>
        </div>
        <div class="chgCard">
          <div class="s">${esc(fourthCard.label)}</div>
          <div class="chgVal" style="color:${fourthCard.valCol}">${esc(fourthCard.val)}</div>
          <div class="s">${esc(fourthCard.sub)}</div>
        </div>
      </div>

      ${chartSvg}

      <div class="chgMetaGrid">
        ${metaItems.map(([k, v]) => `<div class="chgMetaItem"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}
      </div>

      <div class="chgHistCard">
        <div class="chgHistHead"><span>Historia ocen w okresie (${esc(per.label.toLowerCase())})</span><span>${hPeriod.length} wpisów</span></div>
        <div class="chgHistList">${histRows}</div>
      </div>
    </div>`;
}
const SECTOR_PL = {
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
  "Utilities": "Media i energetyka"
};
const sectorPL = s => SECTOR_PL[s] || s || "–";

const COUNTRY_PL = {
  "Poland": "Polska",
  "Italy": "Włochy",
  "Germany": "Niemcy",
  "France": "Francja",
  "Spain": "Hiszpania",
  "Netherlands": "Holandia",
  "United Kingdom": "Wielka Brytania",
  "United States": "USA",
  "Luxembourg": "Luksemburg",
  "Cyprus": "Cypr",
  "Austria": "Austria",
  "Czechia": "Czechy"
};

function cleanDesc(text, companyName = "") {
  let s = String(text || "").replace(/\s+/g, " ").trim();
  s = s.replace(/(^|[\s("„])S\.\s*p\.\s*A\.\s*/gi, "$1S.p.A. ");
  s = s.replace(/(^|[\s("„])Sp\.\s*z\s*o\.\s*o\.\s*/gi, "$1Sp. z o.o. ");
  s = s.replace(/(^|[\s("„])S\.\s*A\.\s*/gi, "$1S.A. ");
  s = s.replace(/(^|[\s("„])S\.\s+(?=(?:prowadzi|działa|oferuje|zajmuje|świadczy|produkuje|posiada|jest|ma|zarządza|realizuje|wykonuje)\b)/giu, "$1S.A. ");
  const cname = String(companyName || "").replace(/\s+/g, " ").trim();
  if (cname) {
    s = s.replace(/^(?:[„"(\s]*)(?:p\.\s*A\.|A\.)\s+(?=\S)/iu, cname + " ");
    const escName = cname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(escName + "(?:\\s+" + escName + ")+", "giu"), cname);
  }
  return s.replace(/\s{2,}/g, " ").trim();
}

function splitParagraphs(text, companyName = "") {
  const cleanTxt = cleanDesc(text, companyName);
  if (!cleanTxt) return [];
  const sentences = cleanTxt.match(/[^.!?]+[.!?]+(\s|$)/g) || [cleanTxt];
  const chunks = [];
  for (let i = 0; i < sentences.length; i += 2) {
    const part = (sentences[i] + (sentences[i + 1] || "")).trim();
    if (part) chunks.push(part);
  }
  return chunks;
}

// ===== Panel: O spółce =====
function aboutHTML() {
  const c = companies.find(x => x.ticker === selected) || companies[0];
  if (!c) return "";
  const cname = c.longName || c.name || nameOf(c) || "";
  const descPl = cleanDesc(c.description_pl || "", cname);
  const descEn = cleanDesc(c.description || c.longBusinessSummary || c.summary || "", cname);
  const desc = descPl || descEn;
  const ex = c.extras || {};
  const countryLabel = COUNTRY_PL[c.country] || c.country || "–";
  const metaRows = [
    ["Nazwa", nameOf(c)],
    ["Pełna nazwa", c.longName || c.name || "–"],
    ["Ticker", c.ticker],
    ["Rynek", market(c)],
    ["Sektor", sectorPL(c.sector)],
    ["Kraj", countryLabel],
    ["Waluta sprawozdań", c.fcur || "–"],
    ["Kapitalizacja", ex.marketCap ? money(ex.marketCap) : "–"],
    ["Obrót dzienny", ex.turnover ? money(ex.turnover) : "–"]
  ];
  const rowsHtml = metaRows.map(([k, v]) =>
    `<div class="aboutRow"><span class="aboutKey">${esc(k)}</span><span class="aboutVal">${esc(v)}</span></div>`
  ).join("");
  const siteHtml = c.website
    ? `<a class="aboutLink" href="${esc(c.website)}" target="_blank" rel="noopener noreferrer">${esc(c.website)}</a>`
    : `<span class="muted">Brak adresu WWW</span>`;
  const paras = splitParagraphs(desc, cname);
  const descHtml = paras.length
    ? `<div class="aboutBody">${paras.map(p => `<p>${esc(p)}</p>`).join("")}</div>`
    : `<p class="hint">Brak opisu działalności w <b>data.json</b>. Uruchom <b>python scoring.py --all</b>, a potem <b>python scoring.py --translate</b>.</p>`;
  return `<div class="aboutPanel">
    <div class="aboutHero">
      <div class="who">${ico(c, true)}<div><h2>${esc(nameOf(c))}<span class="code">${esc(code(c))}</span></h2>
      <p class="verdict">Sektor: ${esc(sectorPL(c.sector))}.</p></div></div>
      ${siteHtml}
    </div>
    <section class="aboutCard">
      <div class="aboutCardHead"><h3>Czym się zajmuje</h3></div>
      ${descHtml}
    </section>
    <section class="aboutCard">
      <h3>Dane podstawowe</h3>
      <div class="aboutGrid">${rowsHtml}</div>
    </section>
  </div>`;
}

// ===== Panel: Metodologia =====
const methodHTML = () => `<div class="method">
  <h3>Jak liczymy oceny</h3>
  <p>Każda spółka dostaje cztery wskaźniki, a każdy z nich leży na osi od 0 do 100. Wszystkie dane dotyczą ostatnich notowań oraz ostatnich raportów spółki.</p>
  <h3>Cztery wskaźniki</h3>
  <ul>
    <li><b>Wycena (tanio, drogo).</b> Średnia z: C/Z (8 to tanio, 30 to drogo), ceny do wartości księgowej (0,8 do 4), ceny do sprzedaży (0,5 do 6) i dywidendy (6% to tanio, 0,5% to drogo). Spółka ze stratą ma wysoką wycenę.</li>
    <li><b>Trend (spadkowy, wzrostowy).</b> Średnia z: kursu względem średniej z 200 dni (±20%), średniej 50 dni względem 200 dni (±10%) i zmiany kursu z 6 miesięcy (±30%). To opis tego, co kurs robił dotąd, a nie prognoza.</li>
    <li><b>Jakość (niska, wysoka).</b> Średnia z: ROE (0 do 20%), marży netto (0 do 25%), wzrostu przychodów (−10 do 25%), wzrostu zysków (−30 do 30%), zadłużenia do kapitału (200 do 20%) i długu netto do EBITDA (5 do 0). Zadłużenia nie liczymy dla banków i ubezpieczycieli.</li>
    <li><b>Ryzyko (niskie, wysokie).</b> Średnia z: rocznej zmienności kursu (15 do 50%), największego spadku od szczytu (10 do 50%), bety (0,5 do 1,8) i płynności, czyli średniego dziennego obrotu (od 3 mln zł do 10 tys. zł).</li>
  </ul>
  <h3>Porównanie z sektorem</h3>
  <p>Wycena i Jakość to średnia z oceny według powyższych progów i z pozycji spółki wśród innych spółek z tego samego sektora (percentyl). Jeśli w sektorze jest mniej niż 6 spółek, porównujemy z całym rynkiem. Dzięki temu bank nie jest oceniany tą samą miarą co deweloper.</p>
  <h3>Podsumowanie</h3>
  <p>To średnia ważona czterech wskaźników. Tanio i niskie ryzyko liczą się jako dobre, więc osie Wyceny i Ryzyka są odwracane. Wagi zależą od stylu: <b>Zbalansowany</b> to po 25% na wskaźnik, <b>Ostrożny</b> stawia na ryzyko i jakość, <b>Nastawiony na wzrost</b> na trend i jakość. Brakujące dane są pomijane.</p>
  <h3>Ograniczenia</h3>
  <ul>
    <li>Progi to szacunki autora i można je zmieniać w pliku scoring.py. Nie są wynikiem badań.</li>
    <li>Dane bywają niepełne albo spóźnione, zwłaszcza dla małych spółek. Spółki o niskiej płynności są oznaczone ostrzeżeniem.</li>
    <li>Wysoka ocena nie oznacza, że kurs wzrośnie. To ocena jakości i wyceny na podstawie danych, a nie rekomendacja inwestycyjna.</li>
  </ul></div>`;

// ===== Panel =====
function renderPanel() {
  const host = document.getElementById("detail");
  const prevTop = host ? host.scrollTop : 0;
  const tabs = [["detail", "Szczegóły"], ["changes", "Zmiany"], ["about", "O spółce"], ["compare", `Porównanie${compare.length ? ` (${compare.length})` : ""}`], ["method", "Metodologia"]];
  const body = { detail: detailHTML, changes: changesHTML, about: aboutHTML, compare: compareHTML, method: methodHTML }[view]();
  host.innerHTML =
    `<div class="tabs" role="tablist">${tabs.map(([id, t]) => `<button role="tab" aria-selected="${id === view}" data-v="${id}">${t}</button>`).join("")}</div>${body}`;
  if (prevTop) host.scrollTop = prevTop;
  requestAnimationFrame(() => {
    const gv = document.querySelector("#detail .gauge .v");
    if (gv && gv.dataset.target) gv.style.strokeDashoffset = gv.dataset.target;
    bindChartScrub();
    if (typeof window.__scrEnsureLegalFooter === "function") window.__scrEnsureLegalFooter();
  });
}

const refresh = () => { renderProfiles(); renderFilters(); renderList(); renderPanel(); };
const scrollToPanel = () => { if (matchMedia("(max-width:900px)").matches) document.getElementById("detail").scrollIntoView({ behavior: "smooth", block: "start" }); };

// ===== Interaktywny podgląd wykresu =====
function bindChartScrub() {
  const box = document.querySelector("#detail .chart[data-chart]");
  if (!box || box.dataset.bound) return;
  box.dataset.bound = "1";
  const stage = box.querySelector(".chartStage");
  const tip = box.querySelector(".cTip");
  const cross = box.querySelector(".cCrossX");
  const dot = box.querySelector(".cDot");
  if (!stage || !tip || !cross || !dot) return;
  let data;
  try { data = JSON.parse(decodeURIComponent(box.dataset.chart)); } catch { return; }
  const p = data.p || [];
  if (p.length < 2) return;
  const nums = p.map(Number).filter(Number.isFinite);
  if (nums.length < 2) return;
  const min = Math.min(...nums), max = Math.max(...nums), rng = max - min || 1;
  const padRatio = 6 / 600;
  const t0 = Date.parse(data.from), t1 = Date.parse(data.to);
  const hasDates = Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0;
  const svgEl = stage.querySelector("svg");
  const move = e => {
    const rect = (svgEl || stage).getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const rawRatio = (e.clientX - rect.left) / (rect.width || 1);
    const innerRatio = Math.max(0, Math.min(1, (rawRatio - padRatio) / (1 - 2 * padRatio)));
    const idx = Math.round(innerRatio * (nums.length - 1));
    const val = nums[idx];
    const prev = idx > 0 ? nums[idx - 1] : val;
    const diff = val - prev;
    const pct = prev ? (diff / prev) * 100 : 0;
    const stepDiff = diff;
    const svgXRatio = padRatio + (1 - 2 * padRatio) * (idx / (nums.length - 1));
    const pxX = (rect.left - stageRect.left) + svgXRatio * rect.width;
    const leftPct = (pxX / (stageRect.width || 1)) * 100;
    const topPct = (1 - (val - min) / rng) * (100 - (12 / 176) * 200) + (12 / 176) * 100;
    cross.style.left = leftPct + "%";
    dot.style.left = leftPct + "%";
    dot.style.top = Math.max(6, Math.min(94, topPct)) + "%";
    dot.style.borderColor = stepDiff > 0 ? "#22C55E" : stepDiff < 0 ? "#EF4444" : "#94A3B8";
    const rawDt = Array.isArray(data.dates) && data.dates[idx]
      ? data.dates[idx]
      : (hasDates ? new Date(t0 + (t1 - t0) * (idx / (nums.length - 1))).toISOString().slice(0, 10) : `#${idx + 1}`);
    const dt = data.range === "MAX" ? fmtMonthPL(rawDt) : fmtDatePL(rawDt);
    const sign = diff > 0 ? "+" : "";
    const cls = diff > 0 ? "up" : diff < 0 ? "dn" : "flat";
    const deltaHtml = idx === 0 ? `<span class="cDelta flat">start</span>` : `<span class="cDelta ${cls}">${sign}${diff.toFixed(2)} zł (${sign}${pct.toFixed(2)}%)</span>`;
    tip.innerHTML = `<span class="dt">${dt}</span> <b>${val.toFixed(2)} zł</b> ${deltaHtml}`;
    tip.style.left = Math.max(16, Math.min(84, leftPct)) + "%";
    box.classList.add("scrub");
  };
  let dragging = false, dragStartX = 0, startOff = data.off || 0;
  stage.addEventListener("pointerdown", e => {
    if ((data.maxOff || 0) <= 0) { move(e); return; }
    dragging = true;
    dragStartX = e.clientX;
    startOff = chartOffset;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("panning");
    move(e);
  });
  stage.addEventListener("pointermove", e => {
    if (dragging) {
      const r = stage.getBoundingClientRect();
      const dx = e.clientX - dragStartX;
      const deltaPts = Math.round(-(dx / (r.width || 1)) * (p.length - 1));
      const nextOff = Math.max(0, Math.min(data.maxOff || 0, startOff + deltaPts));
      if (nextOff !== chartOffset) {
        chartOffset = nextOff;
        renderPanel();
      }
      return;
    }
    move(e);
  });
  const endDrag = () => { dragging = false; stage.classList.remove("panning"); };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);
  stage.addEventListener("pointerleave", () => { if (!dragging) box.classList.remove("scrub"); });
  stage.addEventListener("wheel", e => {
    const isHorizontalPan = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (!isHorizontalPan || (data.maxOff || 0) <= 0) return;
    e.preventDefault();
    const delta = e.shiftKey ? e.deltaY : e.deltaX;
    const step = Math.max(1, Math.round(p.length * 0.12));
    chartOffset = Math.max(0, Math.min(data.maxOff, chartOffset + (delta > 0 ? step : -step)));
    renderPanel();
  }, { passive: false });
}

// ===== Zdarzenia =====
document.addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.p) { profile = d.p; refresh(); }
  else if (d.v) { view = d.v; renderPanel(); scrollToPanel(); }
  else if (d.star) {
    watch.has(d.star) ? watch.delete(d.star) : watch.add(d.star);
    saveWatch(); renderFilters(); renderList(); if (view === "detail") renderPanel();
  } else if (d.cmp) {
    if (compare.includes(d.cmp)) compare = compare.filter(x => x !== d.cmp);
    else { compare.push(d.cmp); if (compare.length > MAX_COMPARE) compare.shift(); }
    renderList(); renderPanel();
  } else if (d.rm) { compare = compare.filter(x => x !== d.rm); renderList(); renderPanel(); }
  else if (d.range) { chartRange = d.range; chartOffset = 0; renderPanel(); }
  else if (d.chgperiod) { changesPeriod = d.chgperiod; renderPanel(); }
  else if (d.t) { selected = d.t; chartOffset = 0; view = "detail"; renderList(); renderPanel(); scrollToPanel(); }
  else if (d.preset) { presets.has(d.preset) ? presets.delete(d.preset) : presets.add(d.preset); renderFilters(); renderList(); }
  else if (d.watchfilter) { onlyWatch = !onlyWatch; renderFilters(); renderList(); }
  else if (d.clear) {
    presets.clear(); onlyWatch = false; sector = ""; minScore = 0;
    document.getElementById("sector").value = ""; document.getElementById("minscore").value = "0";
    renderFilters(); renderList();
  }
});
document.getElementById("q").addEventListener("input", e => { query = e.target.value; renderList(); });
document.getElementById("sort").addEventListener("change", e => {
  sortId = e.target.value;
  if (sortId.startsWith("p:")) { profile = sortId.split(":")[1]; renderProfiles(); renderPanel(); }  // sortowanie wg stylu ustawia też ten styl
  renderList();
});
document.getElementById("sector").addEventListener("change", e => { sector = e.target.value; renderFilters(); renderList(); });
document.getElementById("minscore").addEventListener("change", e => { minScore = +e.target.value; renderFilters(); renderList(); });

// ===== Start =====
const getJson = url => fetch(url).then(r => { if (!r.ok) throw new Error(url); return r.json(); });
Promise.all([getJson("data.json"), getJson("history.json").catch(() => ({}))])
  .then(([d, hist]) => {
    if (!d.length) {
      document.getElementById("detail").innerHTML = `<div class="err">Plik <b>data.json</b> jest pusty. W terminalu wpisz <b>python scoring.py</b>, poczekaj aż skończy, i odśwież stronę.</div>`;
      return;
    }
    companies = d.filter(c => market(c) === "Rynek główny");  // tylko spółki z głównego rynku GPW (bez NewConnect i ETF)
    histData = hist;
    document.getElementById("sort").innerHTML = sortOptions().map(([g, opts]) =>
      `<optgroup label="${esc(g)}">${opts.map(([id, t]) => `<option value="${esc(id)}">${esc(t)}</option>`).join("")}</optgroup>`).join("");
    document.getElementById("sort").value = sortId;
    const sectors = [...new Set(companies.map(c => sectorPL(c.sector)).filter(s => s && s !== "–"))].sort((a, b) => a.localeCompare(b, "pl"));
    document.getElementById("sector").innerHTML = `<option value="">Wszystkie sektory</option>` + sectors.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
    selected = visible()[0]?.ticker ?? companies[0].ticker;
    document.getElementById("asof").textContent = `Dane z notowań: ${(() => { const m = {}; d.forEach(x => { m[x.asof] = (m[x.asof] || 0) + 1; }); const entries = Object.entries(m).filter(([k]) => k && k !== "undefined").sort((p, q) => q[1] - p[1]); return entries[0]?.[0] || "–"; })()}`;
    refresh();
  })
  .catch(() => {
    document.getElementById("detail").innerHTML =
      `<div class="err">Nie udało się wczytać <b>data.json</b>. Otwórz stronę przez <b>Live Server</b> w VS Code (prawy przycisk na index.html, Open with Live Server), a nie dwuklikiem na pliku.</div>`;
  });


// ===== Nota prawna i modal startowy =====
(function initDisclaimerUI() {
  const STORAGE_KEY = "scr.legalAccepted";

  if (!document.getElementById("scr-disclaimer-style")) {
    const st = document.createElement("style");
    st.id = "scr-disclaimer-style";
    st.textContent = `
      .scrLegalFooter {
        margin-top: 16px;
        padding: 12px 14px;
        border-radius: 12px;
        border: 1px solid rgba(148, 163, 184, 0.22);
        background: rgba(15, 23, 42, 0.65);
        color: #94a3b8;
        font-size: 12px;
        line-height: 1.5;
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: center;
        justify-content: space-between;
      }
      .scrLegalFooter b { color: #e2e8f0; }
      .scrLegalBtn {
        background: rgba(124, 58, 237, 0.2);
        border: 1px solid rgba(139, 92, 246, 0.45);
        color: #f8fafc;
        padding: 5px 10px;
        border-radius: 8px;
        font-size: 12px;
        cursor: pointer;
      }
      .scrLegalBackdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        background: rgba(2, 6, 23, 0.78);
        backdrop-filter: blur(6px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .scrLegalModal {
        width: 100%;
        max-width: 520px;
        background: #0f172a;
        border: 1px solid rgba(139, 92, 246, 0.45);
        border-radius: 16px;
        padding: 20px;
        color: #e2e8f0;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
      }
      .scrLegalModal h3 {
        margin: 0 0 10px;
        font-size: 18px;
        color: #fff;
      }
      .scrLegalModal p {
        margin: 0 0 10px;
        font-size: 13px;
        line-height: 1.55;
        color: #cbd5e1;
      }
      .scrLegalActions {
        display: flex;
        gap: 10px;
        justify-content: flex-end;
        margin-top: 14px;
      }
      .scrLegalAccept {
        background: linear-gradient(135deg, #7c3aed, #4f46e5);
        border: 0;
        color: #fff;
        padding: 9px 16px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
    `;
    document.head.appendChild(st);
  }

  function ensureFooter() {
    document.querySelectorAll("#detail .scrLegalFooter").forEach(el => el.remove());

    const wrap = document.querySelector(".wrap");
    const mount = document.getElementById("scrLegalFooterMount") || wrap;
    if (!mount || mount.querySelector(".scrLegalFooter")) return;

    const footer = document.createElement("div");
    footer.className = "scrLegalFooter";
    footer.innerHTML = `
      <div><b>Nota prawna:</b> Materiał ma charakter wyłącznie informacyjny i edukacyjny — nie stanowi rekomendacji ani porady inwestycyjnej w rozumieniu przepisów prawa. Decyzje podejmujesz na własną odpowiedzialność.</div>
      <button type="button" class="scrLegalBtn" id="scrOpenLegal">Pokaż komunikat</button>
    `;
    mount.appendChild(footer);
    footer.querySelector("#scrOpenLegal")?.addEventListener("click", () => openModal(true));
  }

  function openModal(force = false) {
    if (!force) {
      try { if (localStorage.getItem(STORAGE_KEY) === "1") return; } catch {}
    }
    if (document.getElementById("scrLegalBackdrop")) return;
    const backdrop = document.createElement("div");
    backdrop.id = "scrLegalBackdrop";
    backdrop.className = "scrLegalBackdrop";
    backdrop.innerHTML = `
      <div class="scrLegalModal" role="dialog" aria-modal="true" aria-labelledby="scrLegalTitle">
        <h3 id="scrLegalTitle">Uwaga to nie jest porada inwestycyjna</h3>
        <p>Aplikacja <b>SCR</b> prezentuje oceny, wskaźniki i dane historyczne wyłącznie w celach informacyjnych i poglądowych.</p>
        <p>Żadna informacja w tym narzędziu nie stanowi rekomendacji inwestycyjnej, doradztwa finansowego ani zachęty do kupna lub sprzedaży instrumentów finansowych. Notowania mogą być opóźnione lub niepełne.</p>
        <p><b>Inwestujesz na własną odpowiedzialność.</b></p>
        <div class="scrLegalActions">
          <button type="button" class="scrLegalAccept" id="scrLegalAcceptBtn">Rozumiem, przechodzę dalej</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    backdrop.querySelector("#scrLegalAcceptBtn")?.addEventListener("click", () => {
      try { localStorage.setItem(STORAGE_KEY, "1"); } catch {}
      backdrop.remove();
    });
  }

  window.__scrEnsureLegalFooter = ensureFooter;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { ensureFooter(); openModal(false); });
  } else {
    ensureFooter();
    openModal(false);
  }
})();
