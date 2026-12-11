const API_BASE = "https://vango-member-hhjebqnncv.cn-hangzhou.fcapp.run";
const DEFAULT_CODE = "600600";
const DEFAULT_US_CODE = "AAPL";
const DEFAULT_WATCHLIST = [DEFAULT_CODE, DEFAULT_US_CODE];
const MAX_WATCH = 10;
const SESSION_KEY = "vango-session";
const PARAMS = { ma: [5, 10, 30], bollMid: 72, bollVar: 72, bollMult: 1.6, kdjN: 50 };
const FINNHUB_TOKEN = "";

let chart, volumeChart, kdjChart;
let candleSeries, maSeries = {};
let bollMid, bollUp, bollLow, volumeSeries, kSeries, dSeries, jSeries;
let currentCode = DEFAULT_US_CODE;
let watchlist = [];
let watchMeta = {};
let valMarket = "us";
let valUser = null;
let syncing = false;

const INDEX_LIST = [
  { key: "btc",  name: "BTC",     tx: null,        chartCode: "BTCUSDT",   market: "crypto" },
  { key: "gold", name: "黄金",    tx: "hf_GC",     chartCode: "GC=F",      market: "fut", sina: "hf_GC", yahoo: "GC=F", binance: "PAXGUSDT" },
  { key: "oil",  name: "原油",    tx: "hf_CL",     chartCode: "CL=F",      market: "fut", sina: "hf_CL", yahoo: "CL=F" },
  { key: "dxy",  name: "美元指数", tx: "DINIW",    chartCode: "DX-Y.NYB",  market: "fx",  sina: "DINIW", yahoo: "DX-Y.NYB" },
  { key: "dji",  name: "道琼斯",  tx: "usDJI",     chartCode: "usDJI",     market: "us" },
  { key: "spx",  name: "标普500", tx: "usSPX",     chartCode: "usSPX",     market: "us", yahoo: "^GSPC" },
  { key: "ndx",  name: "纳斯达克", tx: "usNDX",    chartCode: "usNDX",     market: "us" },
  { key: "sh",   name: "上证指数", tx: "sh000001", chartCode: "sh000001",  market: "cn" },
  { key: "sz",   name: "深圳综指", tx: "sz399001", chartCode: "sz399001",  market: "cn" },
  { key: "cyb",  name: "创业板综", tx: "sz399006", chartCode: "sz399006",  market: "cn" },
  { key: "kcb",  name: "科创综指", tx: "sh000688", chartCode: "sh000688",  market: "cn" },
];

window.onload = () => {
  document.getElementById("btnAdd").onclick = onAddClick;
  document.getElementById("btnRefresh").onclick = () => loadData(currentCode);
  document.getElementById("btnLoginTop").onclick = showLogin;
  document.getElementById("btnLogout").onclick = logout;
  document.getElementById("btnLogoutVal").onclick = logout;
  document.getElementById("btnValLookup").onclick = doValLookup;
  document.getElementById("btnMktCn").onclick = () => switchValMarket("cn");
  document.getElementById("btnMktUs").onclick = () => switchValMarket("us");
  document.getElementById("btnSms").onclick = sendValSms;
  document.getElementById("btnDoLogin").onclick = doValLogin;
  document.getElementById("btnHideLogin").onclick = hideLogin;

  document.getElementById("codeInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onAddClick();
  });
  document.getElementById("val-query").addEventListener("keydown", (e) => {
    if (e.key === "Enter") doValLookup();
  });
  document.querySelectorAll("#mobileTabs button").forEach((btn) => {
    btn.onclick = () => switchMobileTab(btn.dataset.tab);
  });

  restoreValSession();
  loadWatchlist();
  renderWatchlist();
  renderValAccount();
  document.getElementById("val-query").value = currentCode;
  switchValMarket(detectMarket(currentCode) === "cn" ? "cn" : "us", false);

  try {
    initCharts();
  } catch (e) {
    console.error("图表初始化失败", e);
    document.getElementById("status").textContent = "图表库加载失败，请刷新或检查网络/本地JS";
  }

  loadData(currentCode);
  refreshWatchMeta();
  loadIndices();
  setInterval(loadIndices, 30 * 1000);

  if (window.matchMedia("(max-width: 960px)").matches) {
    switchMobileTab("val");
  }
};

// ========== 网络 ==========
function viaCorsProxy(url) {
  return "https://corsproxy.io/?" + encodeURIComponent(url);
}
function viaCorsProxy2(url) {
  return "https://api.allorigins.win/raw?url=" + encodeURIComponent(url);
}

async function fetchTextMaybeProxy(url) {
  const attempts = [url, viaCorsProxy(url), viaCorsProxy2(url)];
  let lastErr = null;
  for (const u of attempts) {
    try {
      const res = await fetch(u, { cache: "no-store" });
      if (res.ok) return await res.text();
      lastErr = new Error("HTTP " + res.status);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("网络失败");
}

async function fetchJsonMaybeProxy(url) {
  const attempts = [url, viaCorsProxy(url), viaCorsProxy2(url)];
  let lastErr = null;
  for (const u of attempts) {
    try {
      const res = await fetch(u, { cache: "no-store" });
      if (res.ok) return await res.json();
      lastErr = new Error("HTTP " + res.status);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("网络失败");
}

// ========== 代码 ==========
function detectMarket(code) {
  const c = String(code || "").trim();
  const u = c.toUpperCase();
  if (u === "BTCUSDT" || u === "BTC" || u === "PAXGUSDT") return "crypto";
  if (/=F$/i.test(c) || u === "DX-Y.NYB" || /^hf_/i.test(c) || u === "DINIW") return "fut";
  if (/^(sh|sz)\d{6}$/i.test(c)) return "cn";
  if (/^\d{6}$/.test(c)) return "cn";
  return "us";
}

function normalizeCode(raw) {
  let code = String(raw || "").trim();
  if (!code) return code;
  if (/=F$/i.test(code)) return code.toUpperCase();
  if (code.toUpperCase() === "DX-Y.NYB") return "DX-Y.NYB";
  if (/^(sh|sz)/i.test(code)) return code.slice(0, 2).toLowerCase() + code.slice(2);
  if (/^us/i.test(code)) return "us" + code.slice(2).toUpperCase();
  if (/^hf_/i.test(code)) return "hf_" + code.slice(3).toUpperCase();
  code = code.toUpperCase();
  if (code === "BTC") return "BTCUSDT";
  if (code === "DINIW") return "DINIW";
  if (/^\d{1,6}$/.test(code)) code = code.padStart(6, "0");
  return code;
}

function toSecid(code) {
  code = String(code).padStart(6, "0");
  if (code.startsWith("6") || code.startsWith("5") || code.startsWith("9")) return "1." + code;
  return "0." + code;
}

function toTxSymbol(code) {
  code = String(code).trim();
  if (/^(sh|sz)\d{6}$/i.test(code)) return code.toLowerCase();
  if (/^hf_/i.test(code)) return code;
  if (/^us/i.test(code)) return "us" + code.slice(2).toUpperCase();
  if (code.toUpperCase() === "DINIW") return "DINIW";
  if (/^\d{6}$/.test(code)) {
    if (code.startsWith("6") || code.startsWith("5") || code.startsWith("9")) return "sh" + code;
    return "sz" + code;
  }
  return "us" + String(code).toUpperCase();
}

function toTxKlineSymbol(code) {
  code = normalizeCode(code);
  if (/^(sh|sz)\d{6}$/i.test(code)) return code.toLowerCase();
  if (/^hf_/i.test(code)) return code;
  if (code.toUpperCase() === "DINIW") return "DINIW";
  if (/^us/i.test(code)) {
    const body = code.slice(2).toUpperCase();
    if (/^(DJI|SPX|NDX|IXIC|COMP)$/i.test(body)) return "us" + body;
    return "us" + body + ".OQ";
  }
  if (/^\d{6}$/.test(code)) return toTxSymbol(code);
  return "us" + code.toUpperCase() + ".OQ";
}

// ========== 报价 ==========
async function fetchTxQuote(code) {
  const symbol = toTxSymbol(code);
  const url = "https://qt.gtimg.cn/q=" + symbol;
  const text = await fetchTextMaybeProxy(url);
  const m = text.match(/="([^"]+)"/);
  if (!m) return null;
  const parts = m[1].split("~");
  if (parts.length < 5) return null;
  const name = parts[1] || code;
  const price = parseFloat(parts[3]);
  let chg = parseFloat(parts[32]);
  if (isNaN(chg) && parts.length > 31) chg = parseFloat(parts[31]);
  return {
    name,
    price: isNaN(price) ? null : price,
    changePercent: isNaN(chg) ? null : chg,
  };
}

async function fetchSinaQuote(symbol) {
  const urls = [
    "https://hq.sinajs.cn/list=" + symbol,
    "https://hq.sinajs.cn/rn=" + Date.now() + "&list=" + symbol,
  ];
  let text = null;
  for (const url of urls) {
    try {
      text = await fetchTextMaybeProxy(url);
      if (text && text.includes("=")) break;
    } catch (e) {}
  }
  if (!text) return null;
  const m = text.match(/="([^"]*)"/);
  if (!m || !m[1]) return null;
  const p = m[1].split(",");
  if (p.length < 2) return null;

  const sym = String(symbol).toUpperCase();
  let name = p[0] || symbol;
  let price = null;
  let chg = null;

  if (sym === "DINIW") {
    price = parseFloat(p[1]);
    const prev = parseFloat(p[3]) || parseFloat(p[2]);
    if (!isNaN(price) && !isNaN(prev) && prev) chg = ((price - prev) / prev) * 100;
  } else {
    name = p[0] || symbol;
    const candidates = [p[8], p[5], p[1], p[7], p[6]].map(parseFloat);
    price = candidates.find((x) => !isNaN(x) && x > 0) ?? null;
    const open = parseFloat(p[2]) || parseFloat(p[3]);
    if (price != null && !isNaN(open) && open) chg = ((price - open) / open) * 100;
    for (let i = p.length - 1; i >= Math.max(0, p.length - 4); i--) {
      const v = parseFloat(p[i]);
      if (!isNaN(v) && Math.abs(v) < 30) {
        chg = v;
        break;
      }
    }
  }
  if (price == null || isNaN(price)) return null;
  return { name, price, changePercent: isNaN(chg) ? null : chg };
}

async function fetchYahooQuote(symbol) {
  const rawUrl =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?interval=1d&range=5d";
  const json = await fetchJsonMaybeProxy(rawUrl);
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.meta) return null;
  const price = r.meta.regularMarketPrice ?? r.meta.previousClose;
  const prev = r.meta.chartPreviousClose ?? r.meta.previousClose;
  let chg = null;
  if (price != null && prev) chg = ((price - prev) / prev) * 100;
  return {
    name: r.meta.shortName || r.meta.symbol || symbol,
    price: price != null ? +price : null,
    changePercent: chg,
  };
}

// ========== K线 ==========
async function fetchTxKlines(code, limit = 180) {
  const sym = toTxKlineSymbol(code);
  const count = Math.min(Math.max(limit, 30), 640);
  const param = encodeURIComponent(sym + ",day,,," + count + ",qfq");
  const hosts = [
    "https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=",
    "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=",
  ];
  let lastErr = null;
  for (const base of hosts) {
    try {
      const json = await fetchJsonMaybeProxy(base + param);
      if (!json || !json.data) throw new Error("腾讯无 data");
      const keys = Object.keys(json.data);
      if (!keys.length) throw new Error("腾讯 data 空");
      const block = json.data[keys[0]];
      const raw = (block && (block.qfqday || block.day || block.hfqday)) || [];
      if (!raw.length) throw new Error("腾讯无K线");
      let name = code;
      try {
        const qt = block.qt && (block.qt[keys[0]] || block.qt[Object.keys(block.qt || {})[0]]);
        if (qt && qt[1]) name = qt[1];
      } catch (e) {}
      const klines = raw
        .map((row) => ({
          time: row[0],
          open: +row[1],
          close: +row[2],
          high: +row[3],
          low: +row[4],
          volume: +row[5] || 0,
        }))
        .filter((k) => k.time && !isNaN(k.close));
      if (klines.length < 30) throw new Error("腾讯K线不足");
      return { ok: true, name, klines: klines.slice(-limit) };
    } catch (e) {
      lastErr = e;
      console.warn("腾讯K线失败", base, e);
    }
  }
  throw lastErr || new Error("腾讯K线全部失败");
}

async function fetchCnKlinesEastmoney(code, limit = 180) {
  return fetchCnKlinesEastmoneyBySecid(toSecid(code), code, limit);
}

async function fetchCnKlinesEastmoneyBySecid(secid, name, limit = 180) {
  const url =
    "https://push2his.eastmoney.com/api/qt/stock/kline/get" +
    "?secid=" + encodeURIComponent(secid) +
    "&fields1=f1,f2,f3,f4,f5,f6" +
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61" +
    "&klt=101&fqt=1&end=20500101&lmt=" + limit;
  const json = await fetchJsonMaybeProxy(url);
  const nm = (json && json.data && json.data.name) || name;
  const raw = (json && json.data && json.data.klines) || [];
  if (!raw.length) throw new Error("东财无K线数据");
  const klines = raw
    .map((line) => {
      const p = String(line).split(",");
      return {
        time: p[0],
        open: +p[1],
        close: +p[2],
        high: +p[3],
        low: +p[4],
        volume: +p[5] || 0,
      };
    })
    .filter((k) => k.time && !isNaN(k.close));
  if (klines.length < 30) throw new Error("K线不足");
  return { ok: true, name: nm, klines };
}

async function fetchBtcKlines(limit = 180) {
  return fetchBinanceKlines("BTCUSDT", "BTC", limit);
}

async function fetchBinanceKlines(symbol, name, limit = 180) {
  const url =
    "https://api.binance.com/api/v3/klines?symbol=" +
    encodeURIComponent(symbol) +
    "&interval=1d&limit=" +
    Math.min(limit, 500);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("Binance HTTP " + res.status);
  const arr = await res.json();
  const klines = arr.map((r) => {
    const d = new Date(r[0]);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return {
      time: y + "-" + m + "-" + day,
      open: +r[1],
      high: +r[2],
      low: +r[3],
      close: +r[4],
      volume: +r[5] || 0,
    };
  });
  if (klines.length < 30) throw new Error("Binance K线不足");
  return { ok: true, name: name || symbol, klines };
}

async function fetchYahooKlines(symbol, limit = 180) {
  const rawUrl =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(symbol) +
    "?interval=1d&range=1y";
  const json = await fetchJsonMaybeProxy(rawUrl);
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.timestamp) throw new Error("Yahoo 无数据 " + symbol);
  const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
  const klines = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    if (q.close == null || q.close[i] == null) continue;
    const d = new Date(r.timestamp[i] * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    klines.push({
      time: y + "-" + m + "-" + day,
      open: +q.open[i],
      high: +q.high[i],
      low: +q.low[i],
      close: +q.close[i],
      volume: +(q.volume && q.volume[i] != null ? q.volume[i] : 0),
    });
  }
  if (klines.length < 30) throw new Error("Yahoo K线不足");
  return {
    ok: true,
    name: (r.meta && (r.meta.shortName || r.meta.symbol)) || symbol,
    klines: klines.slice(-limit),
  };
}

async function fetchUsKlinesFinnhub(code, limit = 180) {
  if (!FINNHUB_TOKEN) throw new Error("no finnhub token");
  const to = Math.floor(Date.now() / 1000);
  const from = to - 450 * 24 * 3600;
  const url =
    "https://finnhub.io/api/v1/stock/candle?symbol=" + encodeURIComponent(code) +
    "&resolution=D&from=" + from + "&to=" + to +
    "&token=" + encodeURIComponent(FINNHUB_TOKEN);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("Finnhub HTTP " + res.status);
  const j = await res.json();
  if (j.s !== "ok" || !j.t || !j.t.length) throw new Error("Finnhub 无数据");
  const klines = [];
  for (let i = 0; i < j.t.length; i++) {
    if (j.c[i] == null) continue;
    const d = new Date(j.t[i] * 1000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    klines.push({
      time: y + "-" + m + "-" + day,
      open: +j.o[i],
      high: +j.h[i],
      low: +j.l[i],
      close: +j.c[i],
      volume: +(j.v && j.v[i] != null ? j.v[i] : 0),
    });
  }
  if (klines.length < 30) throw new Error("美股K线不足");
  return { ok: true, name: code, klines: klines.slice(-limit) };
}

async function fetchKlinesDirect(code, limit = 180) {
  code = normalizeCode(code);
  const market = detectMarket(code);
  const up = code.toUpperCase();

  const alias = {
    HF_GC: "GC=F",
    HF_CL: "CL=F",
    DINIW: "DX-Y.NYB",
    "GC=F": "GC=F",
    "CL=F": "CL=F",
    "DX-Y.NYB": "DX-Y.NYB",
  };
  const yahooSym = alias[up] || null;

  if (market === "crypto" || code === "BTCUSDT") {
    return fetchBtcKlines(limit);
  }
  if (code === "PAXGUSDT") {
    return fetchBinanceKlines("PAXGUSDT", "黄金(PAXG参考)", limit);
  }

  // 股指/个股：腾讯优先
  if (!yahooSym || /^us/i.test(code) || /^(sh|sz)/i.test(code) || /^\d{6}$/.test(code)) {
    try {
      return await fetchTxKlines(code, limit);
    } catch (e) {
      console.warn("腾讯主源失败", e);
    }
  }

  // 商品：Yahoo
  if (yahooSym) {
    try {
      return await fetchYahooKlines(yahooSym, limit);
    } catch (e) {
      console.warn("Yahoo 失败", yahooSym, e);
    }
  }
  if (/=F$/i.test(code) || code === "DX-Y.NYB") {
    try {
      return await fetchYahooKlines(code, limit);
    } catch (e) {
      console.warn("Yahoo 直连失败", e);
    }
  }

  // 黄金：币安 PAXG 参考
  if (yahooSym === "GC=F" || up === "HF_GC" || up === "GC=F") {
    try {
      return await fetchBinanceKlines("PAXGUSDT", "黄金(PAXG参考)", limit);
    } catch (e) {
      console.warn("PAXG 失败", e);
    }
  }

  // 标普等指数腾讯失败时 Yahoo
  if (/^us(SPX|DJI|NDX)$/i.test(code)) {
    const ymap = { USSPX: "^GSPC", USDJI: "^DJI", USNDX: "^IXIC" };
    const ys = ymap[up] || null;
    if (ys) {
      try {
        return await fetchYahooKlines(ys, limit);
      } catch (e) {}
    }
  }

  if (market === "cn") {
    if (/^(sh|sz)\d{6}$/i.test(code)) {
      const num = code.slice(2);
      const secid = code.toLowerCase().startsWith("sh") ? "1." + num : "0." + num;
      return fetchCnKlinesEastmoneyBySecid(secid, code, limit);
    }
    return fetchCnKlinesEastmoney(code, limit);
  }

  if (FINNHUB_TOKEN && market === "us") {
    try {
      const sym = code.replace(/^us/i, "").replace(/\.OQ$/i, "");
      return await fetchUsKlinesFinnhub(sym, limit);
    } catch (e) {
      console.warn("Finnhub 失败", e);
    }
  }
  throw new Error("行情源全部失败");
}

// ========== 市场概览 ==========
function renderIndexCards(dataMap) {
  const grid = document.getElementById("idxGrid");
  if (!grid) return;
  grid.innerHTML = "";
  INDEX_LIST.forEach((item) => {
    const d = dataMap[item.key] || {};
    let priceText = "--";
    if (d.price != null && !isNaN(d.price)) {
      priceText = Number(d.price).toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    let chgText = "--", cls = "flat";
    if (d.chg != null && !isNaN(d.chg)) {
      const chg = Number(d.chg);
      chgText = (chg > 0 ? "+" : "") + chg.toFixed(2) + "%";
      cls = chg > 0 ? "up" : chg < 0 ? "down" : "flat";
    }
    const card = document.createElement("div");
    card.className = "idx-card";
    card.style.cursor = "pointer";
    card.title = "点击查看 " + item.name + " 走势";
    card.innerHTML =
      '<div class="idx-name">' + item.name + "</div>" +
      '<div class="idx-price">' + priceText + "</div>" +
      '<div class="idx-chg ' + cls + '">' + chgText + "</div>";
    card.onclick = () => openIndexChart(item);
    grid.appendChild(card);
  });
  const t = document.getElementById("idxUpdateTime");
  if (t) {
    const now = new Date();
    t.textContent = "更新于 " + now.toTimeString().slice(0, 8);
  }
}

function openIndexChart(item) {
  if (!item || !item.chartCode) return;
  currentCode = item.chartCode;
  if (item.market === "cn") switchValMarket("cn", false);
  else switchValMarket("us", false);
  const vq = document.getElementById("val-query");
  if (vq) vq.value = item.chartCode;
  loadData(item.chartCode);
  if (window.matchMedia("(max-width: 960px)").matches) {
    switchMobileTab("chart");
  }
}

async function loadIndices() {
  const map = {};

  // BTC
  try {
    const res = await fetch("https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT", { cache: "no-store" });
    if (res.ok) {
      const btc = await res.json();
      map.btc = {
        price: parseFloat(btc.lastPrice),
        chg: parseFloat(btc.priceChangePercent),
      };
    }
  } catch (e) {
    console.warn("BTC失败", e);
  }

  // 腾讯股指
  try {
    const codes = INDEX_LIST.filter((i) => i.tx && !i.sina)
      .map((i) => i.tx)
      .join(",");
    if (codes) {
      const text = await fetchTextMaybeProxy("https://qt.gtimg.cn/q=" + codes);
      text.split(";").forEach((line) => {
        if (!line.includes('="')) return;
        const m = line.match(/v_([^=]+)="([^"]+)"/);
        if (!m) return;
        const symbol = m[1];
        const parts = m[2].split("~");
        if (parts.length < 5) return;
        const price = parseFloat(parts[3]);
        let chg = parseFloat(parts[32]);
        if (isNaN(chg)) chg = parseFloat(parts[31]);
        const item = INDEX_LIST.find((i) => i.tx === symbol);
        if (item && !isNaN(price)) {
          map[item.key] = { price, chg: isNaN(chg) ? null : chg };
        }
      });
    }
  } catch (e) {
    console.warn("腾讯指数失败", e);
  }

  // 新浪：黄金 / 原油 / 美元指数
  for (const item of INDEX_LIST) {
    if (!item.sina) continue;
    try {
      const q = await fetchSinaQuote(item.sina);
      if (q && q.price != null) {
        map[item.key] = { price: q.price, chg: q.changePercent };
      }
    } catch (e) {
      console.warn("新浪报价失败", item.sina, e);
    }
  }

  // 仍缺的：Yahoo 报价兜底（黄金/原油/美元/标普）
  for (const item of INDEX_LIST) {
    if (map[item.key]) continue;
    if (!item.yahoo) continue;
    try {
      const q = await fetchYahooQuote(item.yahoo);
      if (q && q.price != null) {
        map[item.key] = { price: q.price, chg: q.changePercent };
      }
    } catch (e) {
      console.warn("Yahoo报价失败", item.yahoo, e);
    }
  }

  renderIndexCards(map);
}

// ========== 账号 / 自选 ==========
function isLoggedIn() {
  return !!(valUser && (valUser.token || valUser.phone));
}
function isMember() {
  if (!isLoggedIn()) return false;
  const level = String(valUser.level || "none").toLowerCase();
  return !!(level && level !== "none" && level !== "guest" && level !== "free");
}

function switchMobileTab(tab) {
  ["panelVal", "panelChart", "panelWatch"].forEach((id) => {
    document.getElementById(id).classList.remove("m-show");
  });
  if (tab === "val") document.getElementById("panelVal").classList.add("m-show");
  else if (tab === "watch") document.getElementById("panelWatch").classList.add("m-show");
  else document.getElementById("panelChart").classList.add("m-show");

  document.querySelectorAll("#mobileTabs button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });

  const btnRefresh = document.getElementById("btnRefresh");
  if (btnRefresh && window.matchMedia("(max-width: 960px)").matches) {
    if (tab === "chart") btnRefresh.classList.add("show-on-chart");
    else btnRefresh.classList.remove("show-on-chart");
  }

  if (window.matchMedia("(max-width: 960px)").matches && tab !== "chart") {
    const st = document.getElementById("status");
    if (st && st.textContent.startsWith("加载失败")) st.textContent = "";
  }

  if (tab === "chart") setTimeout(resizeCharts, 50);
}

function loadWatchlist() {
  try {
    const saved = localStorage.getItem("stock_watchlist");
    watchlist = saved ? JSON.parse(saved) : [...DEFAULT_WATCHLIST];
  } catch (e) {
    watchlist = [...DEFAULT_WATCHLIST];
  }
  if (!isMember()) {
    watchlist = [...DEFAULT_WATCHLIST];
    if (!watchlist.includes(currentCode)) currentCode = DEFAULT_US_CODE;
    saveWatchlist();
    return;
  }
  if (watchlist.length > MAX_WATCH) {
    watchlist = watchlist.slice(0, MAX_WATCH);
    saveWatchlist();
  }
  if (!watchlist.length) {
    watchlist = [...DEFAULT_WATCHLIST];
    saveWatchlist();
  }
  if (!watchlist.includes(currentCode)) currentCode = watchlist[0];
}
function saveWatchlist() {
  localStorage.setItem("stock_watchlist", JSON.stringify(watchlist));
}

function renderWatchlist() {
  const container = document.getElementById("watchlist");
  if (!container) return;
  container.innerHTML = "";
  watchlist.forEach((code) => {
    const meta = watchMeta[code] || {};
    const name = meta.name || "--";
    let chgText = "--", chgClass = "flat";
    if (meta.changePercent != null && meta.changePercent !== "") {
      const n = parseFloat(meta.changePercent);
      if (!isNaN(n)) {
        chgText = (n > 0 ? "+" : "") + n.toFixed(2) + "%";
        chgClass = n > 0 ? "up" : n < 0 ? "down" : "flat";
      } else chgText = String(meta.changePercent);
    }
    const div = document.createElement("div");
    div.className = "watch-item" + (code === currentCode ? " active" : "");
    const cEl = document.createElement("span");
    cEl.className = "code";
    cEl.textContent = code;
    const nEl = document.createElement("span");
    nEl.className = "name";
    nEl.textContent = name;
    const pEl = document.createElement("span");
    pEl.className = "chg " + chgClass;
    pEl.textContent = chgText;
    const rm = document.createElement("span");
    rm.className = "remove";
    rm.textContent = "×";
    rm.style.visibility = isMember() ? "visible" : "hidden";
    rm.onclick = (e) => {
      e.stopPropagation();
      removeStock(code);
    };
    div.appendChild(cEl);
    div.appendChild(nEl);
    div.appendChild(pEl);
    div.appendChild(rm);
    div.onclick = (e) => {
      if (e.target === rm) return;
      switchStock(code);
      if (window.matchMedia("(max-width: 960px)").matches) switchMobileTab("chart");
    };
    container.appendChild(div);
  });
}

async function refreshWatchMeta() {
  const tasks = watchlist.map(async (code) => {
    try {
      try {
        const q = await fetchTxQuote(code);
        if (q && (q.name || q.changePercent != null)) {
          watchMeta[code] = {
            name: q.name || code,
            changePercent: q.changePercent != null ? String(q.changePercent) : "",
          };
          return;
        }
      } catch (e) {}
      const data = await fetchKlinesDirect(code, 5);
      if (!data.klines || !data.klines.length) return;
      const last = data.klines[data.klines.length - 1];
      const prev = data.klines[data.klines.length - 2];
      let chg = null;
      if (prev) chg = (((+last.close - +prev.close) / +prev.close) * 100).toFixed(2);
      watchMeta[code] = {
        name: data.name || code,
        changePercent: chg != null ? String(chg) : "",
      };
    } catch (e) {}
  });
  await Promise.all(tasks);
  renderWatchlist();
}

function onAddClick() {
  if (!isLoggedIn()) {
    document.getElementById("status").textContent = "请先登录后再操作自选";
    showLogin();
    return;
  }
  if (!isMember()) {
    document.getElementById("status").textContent = "仅会员可管理自选，请开通会员";
    if (typeof openPayModal === "function") openPayModal();
    return;
  }
  const code = normalizeCode(document.getElementById("codeInput").value);
  if (code) {
    if (watchlist.includes(code)) {
      switchStock(code);
    } else if (watchlist.length >= MAX_WATCH) {
      document.getElementById("status").textContent = "自选最多" + MAX_WATCH + "只，请先删除";
    } else {
      watchlist.unshift(code);
      saveWatchlist();
      document.getElementById("codeInput").value = "";
      refreshWatchMeta();
      renderWatchlist();
      document.getElementById("status").textContent = "已添加 " + code + " 到自选";
    }
  }
  if (window.matchMedia("(max-width: 960px)").matches) {
    switchMobileTab("watch");
  }
}

function removeStock(code) {
  if (!isMember()) {
    document.getElementById("status").textContent = "非会员不可修改自选";
    return;
  }
  if (watchlist.length <= 1) {
    document.getElementById("status").textContent = "至少保留1只";
    return;
  }
  watchlist = watchlist.filter((c) => c !== code);
  saveWatchlist();
  renderWatchlist();
  if (currentCode === code && watchlist.length) switchStock(watchlist[0]);
}

function switchStock(code) {
  currentCode = code;
  renderWatchlist();
  switchValMarket(detectMarket(code) === "cn" ? "cn" : "us", false);
  const vq = document.getElementById("val-query");
  if (vq) vq.value = code;
  loadData(code);
  doValLookup();
}

function resizeCharts() {
  const m = document.getElementById("main-chart");
  const v = document.getElementById("volume-chart");
  const k = document.getElementById("kdj-chart");
  if (m && chart) chart.applyOptions({ width: m.clientWidth, height: m.clientHeight });
  if (v && volumeChart) volumeChart.applyOptions({ width: v.clientWidth, height: v.clientHeight });
  if (k && kdjChart) kdjChart.applyOptions({ width: k.clientWidth, height: k.clientHeight });
}

function initCharts() {
  if (typeof LightweightCharts === "undefined") throw new Error("LightweightCharts 未加载");

  const gridOff = { vertLines: { visible: false }, horzLines: { visible: false } };
  const layout = { background: { color: "#0f0f0f" }, textColor: "#d1d4dc" };
  const interaction = {
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
  };
  const timeScaleCommon = { borderColor: "#333", rightOffset: 28, barSpacing: 7, minBarSpacing: 2, fixLeftEdge: false, fixRightEdge: false };
  const priceScaleCommon = { borderColor: "#333", visible: true, scaleMargins: { top: 0.08, bottom: 0.08 } };

  chart = LightweightCharts.createChart(document.getElementById("main-chart"), {
    layout, grid: gridOff, ...interaction,
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    rightPriceScale: priceScaleCommon,
    timeScale: { ...timeScaleCommon, timeVisible: true },
  });

  candleSeries = chart.addCandlestickSeries({
    upColor: "#ef5350", downColor: "#26a69a",
    borderUpColor: "#ef5350", borderDownColor: "#26a69a",
    wickUpColor: "#ef5350", wickDownColor: "#26a69a",
    priceLineVisible: false, lastValueVisible: true,
  });

  const maColors = ["#f5c542", "#2196f3", "#ab47bc"];
  PARAMS.ma.forEach((p, i) => {
    maSeries[p] = chart.addLineSeries({
      color: maColors[i % 3], lineWidth: 1, title: "MA" + p,
      lastValueVisible: true, priceLineVisible: false,
    });
  });

  bollMid = chart.addLineSeries({ color: "#f5c542", lineWidth: 2, title: "BOLL中", lastValueVisible: true, priceLineVisible: false });
  bollUp = chart.addLineSeries({ color: "#9e9e9e", lineWidth: 1, lineStyle: 2, title: "BOLL上", lastValueVisible: true, priceLineVisible: false });
  bollLow = chart.addLineSeries({ color: "#9e9e9e", lineWidth: 1, lineStyle: 2, title: "BOLL下", lastValueVisible: true, priceLineVisible: false });

  volumeChart = LightweightCharts.createChart(document.getElementById("volume-chart"), {
    layout, grid: gridOff, ...interaction,
    rightPriceScale: { ...priceScaleCommon, scaleMargins: { top: 0.1, bottom: 0 } },
    timeScale: { ...timeScaleCommon, visible: false },
  });
  volumeSeries = volumeChart.addHistogramSeries({ priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: true });

  kdjChart = LightweightCharts.createChart(document.getElementById("kdj-chart"), {
    layout, grid: gridOff, ...interaction,
    rightPriceScale: priceScaleCommon,
    timeScale: { ...timeScaleCommon, visible: false },
  });
  kSeries = kdjChart.addLineSeries({ color: "#f5c542", lineWidth: 1, title: "K", priceLineVisible: false, lastValueVisible: true });
  dSeries = kdjChart.addLineSeries({ color: "#2196f3", lineWidth: 1, title: "D", priceLineVisible: false, lastValueVisible: true });
  jSeries = kdjChart.addLineSeries({ color: "#ef5350", lineWidth: 1, title: "J", priceLineVisible: false, lastValueVisible: true });

  function syncFrom(source) {
    if (syncing) return;
    const logicalRange = source.timeScale().getVisibleLogicalRange();
    if (!logicalRange) return;
    syncing = true;
    try {
      if (source !== chart) chart.timeScale().setVisibleLogicalRange(logicalRange);
      if (source !== volumeChart) volumeChart.timeScale().setVisibleLogicalRange(logicalRange);
      if (source !== kdjChart) kdjChart.timeScale().setVisibleLogicalRange(logicalRange);
    } catch (e) {} finally {
      setTimeout(() => { syncing = false; }, 0);
    }
  }

  chart.timeScale().subscribeVisibleLogicalRangeChange(() => syncFrom(chart));
  volumeChart.timeScale().subscribeVisibleLogicalRangeChange(() => syncFrom(volumeChart));
  kdjChart.timeScale().subscribeVisibleLogicalRangeChange(() => syncFrom(kdjChart));

  window.addEventListener("resize", resizeCharts);
  setTimeout(resizeCharts, 50);
  setTimeout(resizeCharts, 300);
}

function alignAllTimeScales() {
  try {
    if (!chart || !volumeChart || !kdjChart) return;
    chart.timeScale().fitContent();
    chart.timeScale().applyOptions({ rightOffset: 28 });
    volumeChart.timeScale().applyOptions({ rightOffset: 28 });
    kdjChart.timeScale().applyOptions({ rightOffset: 28 });
    const lr = chart.timeScale().getVisibleLogicalRange();
    if (!lr) return;
    syncing = true;
    volumeChart.timeScale().setVisibleLogicalRange(lr);
    kdjChart.timeScale().setVisibleLogicalRange(lr);
    setTimeout(() => { syncing = false; }, 0);
  } catch (e) {
    syncing = false;
  }
}

async function loadData(code) {
  code = normalizeCode(code || currentCode);
  if (!code) {
    document.getElementById("status").textContent = "无代码可加载";
    return;
  }
  currentCode = code;
  const status = document.getElementById("status");
  const signalsDiv = document.getElementById("signals");

  status.textContent = "正在加载 " + code + " ...";
  signalsDiv.textContent = "加载中...";

  if (!candleSeries) {
    status.textContent = "图表未就绪，请刷新页面";
    return;
  }

  try {
    const data = await fetchKlinesDirect(code, 180);
    if (!data.ok || !data.klines || data.klines.length < 30)
      throw new Error(data.message || "K线不足");

    const klines = data.klines.map((k) => ({
      time: k.date || k.time,
      open: +k.open, high: +k.high, low: +k.low, close: +k.close,
      volume: +k.volume || 0,
      changePercent: k.changePercent != null ? String(k.changePercent) : "",
    }));
    const ind = calculateIndicators(klines);
    const last = klines[klines.length - 1];
    const prev = klines[klines.length - 2];
    let chg = last.changePercent;
    if (!chg && prev) chg = (((last.close - prev.close) / prev.close) * 100).toFixed(2);
    watchMeta[code] = { name: data.name || code, changePercent: chg };
    renderWatchlist();

    candleSeries.setData(klines.map((k) => ({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close })));
    PARAMS.ma.forEach((p) => maSeries[p] && maSeries[p].setData(ind.ma[p]));
    bollMid.setData(ind.boll.mid);
    bollUp.setData(ind.boll.up);
    bollLow.setData(ind.boll.low);
    volumeSeries.setData(klines.map((k) => ({
      time: k.time, value: k.volume,
      color: k.close >= k.open ? "rgba(239,83,80,0.6)" : "rgba(38,166,154,0.6)",
    })));
    kSeries.setData(ind.kdj.k);
    dSeries.setData(ind.kdj.d);
    jSeries.setData(ind.kdj.j);

    const changeVal = parseFloat(chg || (((last.close - prev.close) / prev.close) * 100).toFixed(2));
    const changeClass = changeVal > 0 ? "up" : changeVal < 0 ? "down" : "flat";
    const changeText = (changeVal > 0 ? "+" : "") + changeVal.toFixed(2) + "%";

    status.innerHTML = "<b>" + (data.name || code) + "</b> &nbsp; 现价:<b>" + last.close + "</b> &nbsp; 涨跌:<span class=\"" + changeClass + "\">" + changeText + "</span>";

    const signals = generateSignals(klines, ind);
    signalsDiv.textContent = signals.length ? "【信号】" + signals.join(" | ") : "暂无明显信号";

    requestAnimationFrame(() => {
      alignAllTimeScales();
      requestAnimationFrame(alignAllTimeScales);
    });
    resizeCharts();
  } catch (err) {
    console.error(err);
    const errMsg = "加载失败：" + err.message;
    if (window.matchMedia("(max-width: 960px)").matches) {
      const isChartPage = document.getElementById("panelChart").classList.contains("m-show");
      status.textContent = isChartPage ? errMsg : "";
    } else {
      status.textContent = errMsg;
    }
    signalsDiv.textContent = "请检查网络或行情源（CORS/代理）";
  }
}

function generateSignals(klines, ind) {
  const signals = [];
  if (klines.length < 30) return signals;
  const last = klines[klines.length - 1];
  const prev = klines[klines.length - 2];
  const lastK = ind.kdj.k[ind.kdj.k.length - 1]?.value;
  const prevK = ind.kdj.k[ind.kdj.k.length - 2]?.value;
  const lastD = ind.kdj.d[ind.kdj.d.length - 1]?.value;
  const prevD = ind.kdj.d[ind.kdj.d.length - 2]?.value;
  const lastJ = ind.kdj.j[ind.kdj.j.length - 1]?.value;
  const lastMid = ind.boll.mid[ind.boll.mid.length - 1]?.value;
  const lastUp = ind.boll.up[ind.boll.up.length - 1]?.value;
  const lastLow = ind.boll.low[ind.boll.low.length - 1]?.value;
  const ma5 = ind.ma[5]?.[ind.ma[5].length - 1]?.value;
  const ma10 = ind.ma[10]?.[ind.ma[10].length - 1]?.value;
  const ma30 = ind.ma[30]?.[ind.ma[30].length - 1]?.value;

  if (last.close >= lastUp) signals.push("触及BOLL上轨");
  if (last.close <= lastLow) signals.push("触及BOLL下轨");
  if (prev.close < lastMid && last.close > lastMid) signals.push("突破BOLL中轨");
  if (prevK < prevD && lastK > lastD) signals.push("KDJ金叉");
  if (prevK > prevD && lastK < lastD) signals.push("KDJ死叉");
  if (lastJ > 100) signals.push("KDJ超买");
  if (lastJ < 0) signals.push("KDJ超卖");
  if (lastK != null && lastJ != null) {
    if (lastJ > lastD) signals.push("kdj多头");
    else if (lastJ < lastD) signals.push("kdj空头");
  }
  if (ma5 != null && ma10 != null && ma30 != null) {
    if (ma5 > ma10 && ma10 > ma30) signals.push("均线多头");
    else if (ma5 < ma10 && ma10 > ma30) signals.push("均线短空头");
    else if (ma5 < ma10 && ma10 < ma30) signals.push("均线压制空");
  }
  return signals;
}

function calculateIndicators(klines) {
  const ma = {};
  PARAMS.ma.forEach((p) => (ma[p] = calcMA(klines, p)));
  return {
    ma,
    boll: calcBOLLTongDaXin(klines, PARAMS.bollMid, PARAMS.bollVar, PARAMS.bollMult),
    kdj: calcKDJ(klines, PARAMS.kdjN),
  };
}

function calcMA(klines, period) {
  const result = [];
  for (let i = period - 1; i < klines.length; i++) {
    let sum = 0;
    for (let j = 0; j < period; j++) sum += klines[i - j].close;
    result.push({ time: klines[i].time, value: +(sum / period).toFixed(2) });
  }
  return result;
}

function calcBOLLTongDaXin(klines, midPeriod = 72, varPeriod = 73, mult = 2) {
  const n = klines.length;
  const closes = klines.map((k) => k.close);
  const midArr = new Array(n).fill(null);
  const var1Arr = new Array(n).fill(null);
  const mid = [], up = [], low = [];
  for (let i = 0; i < n; i++) {
    if (i >= midPeriod - 1) {
      let sum = 0;
      for (let j = 0; j < midPeriod; j++) sum += closes[i - j];
      midArr[i] = sum / midPeriod;
      var1Arr[i] = Math.pow(closes[i] - midArr[i], 2);
    }
  }
  for (let i = 0; i < n; i++) {
    if (i < midPeriod - 1 + varPeriod - 1) continue;
    let ok = true, sumV = 0;
    for (let j = 0; j < varPeriod; j++) {
      if (var1Arr[i - j] == null) { ok = false; break; }
      sumV += var1Arr[i - j];
    }
    if (!ok || midArr[i] == null) continue;
    const var3 = Math.sqrt(sumV / varPeriod);
    const m = midArr[i];
    mid.push({ time: klines[i].time, value: +m.toFixed(2) });
    up.push({ time: klines[i].time, value: +(m + mult * var3).toFixed(2) });
    low.push({ time: klines[i].time, value: +(m - mult * var3).toFixed(2) });
  }
  return { mid, up, low };
}

function calcKDJ(klines, n) {
  const kArr = [], dArr = [], jArr = [];
  let k = 50, d = 50;
  for (let i = 0; i < klines.length; i++) {
    if (i < n - 1) {
      kArr.push({ time: klines[i].time, value: NaN });
      dArr.push({ time: klines[i].time, value: NaN });
      jArr.push({ time: klines[i].time, value: NaN });
      continue;
    }
    const slice = klines.slice(i - n + 1, i + 1);
    const high = Math.max(...slice.map((x) => x.high));
    const low = Math.min(...slice.map((x) => x.low));
    const rsv = high === low ? 50 : ((klines[i].close - low) / (high - low)) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    const j = 3 * k - 2 * d;
    kArr.push({ time: klines[i].time, value: +k.toFixed(2) });
    dArr.push({ time: klines[i].time, value: +d.toFixed(2) });
    jArr.push({ time: klines[i].time, value: +j.toFixed(2) });
  }
  return { k: kArr, d: dArr, j: jArr };
}

function switchValMarket(m, clear = true) {
  valMarket = m === "cn" ? "cn" : "us";
  document.querySelectorAll(".market-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.market === valMarket);
  });
  const input = document.getElementById("val-query");
  if (!input) return;
  input.placeholder = valMarket === "us" ? "美股如 AAPL" : "A股如 600600";
  if (clear) {
    input.value = "";
    document.getElementById("val-result").style.display = "none";
    document.getElementById("val-paywall").style.display = "none";
    document.getElementById("val-status").textContent = "";
  }
}

function restoreValSession() {
  try {
    valUser = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch (e) {
    valUser = null;
  }
}

function renderValAccount() {
  const el = document.getElementById("val-account");
  const st = document.getElementById("member-status");
  const btnOut = document.getElementById("btnLogout");
  const btnOutVal = document.getElementById("btnLogoutVal");
  if (!isLoggedIn()) {
    if (el) el.textContent = "未登录（仅默认2只）";
    if (st) st.textContent = "未登录";
    if (btnOut) btnOut.style.display = "none";
    if (btnOutVal) btnOutVal.style.display = "none";
    return;
  }
  const level = valUser.level || "none";
  const left = valUser.freeQueriesLeft ?? valUser.trialQueriesLeft ?? "-";
  const phone = valUser.phone ? valUser.phone.slice(0, 3) + "****" + valUser.phone.slice(7) : "";
  const mem = isMember() ? "会员" : "非会员";
  if (el) el.textContent = "已登录 " + phone + " | " + level + "(" + mem + ") | 剩余:" + left;
  if (st) st.textContent = mem + ":" + level;
  if (btnOut) btnOut.style.display = "inline-block";
  if (btnOutVal) btnOutVal.style.display = "inline-block";
}

function logout() {
  valUser = null;
  localStorage.removeItem(SESSION_KEY);
  watchlist = [...DEFAULT_WATCHLIST];
  currentCode = DEFAULT_US_CODE;
  saveWatchlist();
  renderValAccount();
  renderWatchlist();
  document.getElementById("val-result").style.display = "none";
  document.getElementById("val-paywall").style.display = "none";
  document.getElementById("val-status").textContent = "已退出登录";
  hideLogin();
  loadData(DEFAULT_US_CODE);
  refreshWatchMeta();
}

function showLogin() {
  document.getElementById("login-modal").style.display = "grid";
}
function hideLogin() {
  document.getElementById("login-modal").style.display = "none";
}

async function sendValSms() {
  const phone = document.getElementById("login-phone").value.trim();
  const msg = document.getElementById("login-msg");
  if (!/^1\d{10}$/.test(phone)) {
    msg.textContent = "手机号不正确";
    return;
  }
  msg.textContent = "发送中…";
  try {
    const res = await fetch(API_BASE + "/sms/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    msg.textContent = data.message || (data.ok ? "已发送" : "失败");
  } catch (e) {
    msg.textContent = "网络错误";
  }
}

async function doValLogin() {
  const phone = document.getElementById("login-phone").value.trim();
  const code = document.getElementById("login-code").value.trim();
  const msg = document.getElementById("login-msg");
  if (!phone || !code) {
    msg.textContent = "请填手机号和验证码";
    return;
  }
  msg.textContent = "登录中…";
  try {
    const res = await fetch(API_BASE + "/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, code }),
    });
    const data = await res.json();
    if (data.ok && data.user) {
      valUser = data.user;
      localStorage.setItem(SESSION_KEY, JSON.stringify(valUser));
      renderValAccount();
      loadWatchlist();
      renderWatchlist();
      hideLogin();
      msg.textContent = "";
      refreshWatchMeta();
    } else msg.textContent = data.message || "登录失败";
  } catch (e) {
    msg.textContent = "网络错误";
  }
}

async function doValLookup() {
  const q = document.getElementById("val-query").value.trim();
  const status = document.getElementById("val-status");
  const resultBox = document.getElementById("val-result");
  const paywall = document.getElementById("val-paywall");
  resultBox.style.display = "none";
  paywall.style.display = "none";
  if (!q) {
    status.textContent = "请输入代码或名称";
    return;
  }
  status.textContent = "正在查询…";
  const headers = {};
  if (valUser && valUser.token) headers.Authorization = "Bearer " + valUser.token;
  try {
    const res = await fetch(API_BASE + "/lookup?code=" + encodeURIComponent(q) + "&market=" + valMarket + "&t=" + Date.now(), { headers, cache: "no-store" });
    const data = await res.json();
    if (!data.found) {
      status.textContent = data.message || "未找到";
      return;
    }
    const item = data.item;
    const code = item["代码"] || item.code || q;
    if (data.trialQueriesLeft != null && valUser) {
      valUser.trialQueriesLeft = data.trialQueriesLeft;
      localStorage.setItem(SESSION_KEY, JSON.stringify(valUser));
      renderValAccount();
    }
    const rRes = await fetch(
      API_BASE + "/reveal?code=" + encodeURIComponent(code) + "&market=" + valMarket +
      "&order=MEMBER&phone=" + (valUser ? valUser.phone : "") +
      "&token=" + (valUser ? valUser.token : "") + "&t=" + Date.now(),
      { headers, cache: "no-store" }
    );
    const rData = await rRes.json();
    if (rData.ok && rData.item) {
      status.textContent = "";
      renderValResult(rData.item);
      return;
    }
    status.textContent = "";
    paywall.style.display = "block";
    paywall.innerHTML =
      "<div style='text-align:center; padding: 8px 0;'>" +
        "<p style='font-size:18px; font-weight:600; margin-bottom:12px;'>" +
          (item["名称"] || item.name || "") +
          " <span style='color:#f5c542; font-size:18px;'>(" + code + ")</span>" +
        "</p>" +
        "<p style='color:#ff9800; margin: 10px 0 16px; line-height:1.5;'>" +
          "非会员注册登录5次免费查询，开通会员不限次数。" +
        "</p>" +
        "<button type='button' class='gold' style='width:50%; min-width:140px; padding:10px 0;' " +
          "onclick=\"window.open('./vip.html','_blank')\">去开通</button>" +
      "</div>";
  } catch (err) {
    status.textContent = "查询失败：" + err.message;
  }
}

function renderValResult(row) {
  const box = document.getElementById("val-result");
  box.style.display = "block";
  const skip = { 代码: 1, 名称: 1, 行业: 1, code: 1, name: 1, industry: 1 };
  let html =
    "<div><span style='color:#f5c542'>" +
    (row["代码"] || row.code || "") +
    "</span><h3 style='margin:4px 0'>" +
    (row["名称"] || row.name || "") +
    "</h3><div style='color:#888;font-size:12px'>" +
    (row["行业"] || row.industry || "") +
    "</div></div><div class='val-grid'>";
  Object.keys(row).forEach((key) => {
    if (skip[key]) return;
    const val = String(row[key] == null ? "" : row[key]).trim();
    if (!val) return;
    html += "<div class='val-cell'><div class='k'>" + key + "</div><div class='v'>" + val + "</div></div>";
  });
  html += "</div>";
  box.innerHTML = html;
}
