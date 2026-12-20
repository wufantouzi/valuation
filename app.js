const API_BASE = "https://vango-member-hhjebqnncv.cn-hangzhou.fcapp.run";
const DEFAULT_CODE = "600600";
const DEFAULT_US_CODE = "AAPL";
const DEFAULT_WATCHLIST = [DEFAULT_CODE, DEFAULT_US_CODE];
const MAX_WATCH = 20;
const SESSION_KEY = "vango-session";
const MA_PERIODS = [5, 10, 30];

// 显示查询统计的。。。。
async function loadStats() {
  try {
    const res = await fetch(API_BASE + "/stats", { cache: "no-store" });
    const data = await res.json();
    if (data && data.ok) {
      const el = document.getElementById("stat-query");
      if (el) el.textContent = data.queryCount || 0;
    }
  } catch (e) {}
}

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
  { key: "btc", name: "BTC" },
  { key: "dji", name: "道琼斯", yahoo: "^DJI" },
  { key: "spx", name: "标普500", yahoo: "^GSPC" },
  { key: "ndx", name: "纳斯达克", yahoo: "^IXIC" },
  { key: "sh",  name: "上证指数", tx: "s_sh000001" },
  { key: "sz",  name: "深圳综指", tx: "s_sz399106" },
  { key: "cyb", name: "创业板综指", tx: "s_sz399102" },
  { key: "kcb", name: "科创综指", tx: "s_sh000680" },
];

const CORS_PROXIES = [
  (url) => `https://proxy.cors.dev/${url}`,
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url) => `https://corsproxy.io/?${encodeURIComponent(url)}`,
];

async function fetchWithProxy(url) {
  try {
    const res = await fetch(url, { mode: "cors", cache: "no-store" });
    if (res.ok) return res;
  } catch (e) {}
  for (const proxy of CORS_PROXIES) {
    try {
      const res = await fetch(proxy(url), { cache: "no-store" });
      if (res.ok) return res;
    } catch (e) {}
  }
  throw new Error("所有数据源均失败");
}

async function fetchTencentKline(code, limit = 180) {
  const txCode = code.startsWith("6") || code.startsWith("5") ? `sh${code}` : `sz${code}`;
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${txCode},day,,,${limit},qfq`;
  const res = await fetchWithProxy(url);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("腾讯数据解析失败");
    data = JSON.parse(match[0]);
  }
  const key = Object.keys(data.data || {})[0];
  if (!key) throw new Error("无数据");
  const rows = data.data[key].qfqday || data.data[key].day || [];
  if (!rows.length) throw new Error("K线为空");
  return {
    name: data.data[key].qt?.[key]?.[1] || code,
    klines: rows.map((r) => ({
      time: normalizeTime(r[0]),
      open: +r[1],
      close: +r[2],
      high: +r[3],
      low: +r[4],
      volume: +r[5] || 0,
    })),
  };
}

async function fetchEastmoneyKline(code, limit = 180) {
  const market = code.startsWith("6") || code.startsWith("5") ? 1 : 0;
  const secid = `${market}.${code}`;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=${limit}`;
  const res = await fetchWithProxy(url);
  const data = await res.json();
  if (!data.data || !data.data.klines) throw new Error("东财无数据");
  return {
    name: data.data.name || code,
    klines: data.data.klines.map((line) => {
      const [date, open, close, high, low, volume] = line.split(",");
      return {
        time: normalizeTime(date),
        open: +open,
        close: +close,
        high: +high,
        low: +low,
        volume: +volume || 0,
      };
    }),
  };
}

async function fetchYahooKline(code, limit = 180) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(code)}?range=2y&interval=1d`;
  const res = await fetchWithProxy(url);
  const data = await res.json();
  const result = data.chart?.result?.[0];
  if (!result) throw new Error("Yahoo 无数据");
  const timestamps = result.timestamp || [];
  const quote = result.indicators.quote[0];
  const meta = result.meta;
  const klines = [];
  for (let i = 0; i < timestamps.length; i++) {
    if (quote.open[i] == null) continue;
    const d = new Date(timestamps[i] * 1000);
    klines.push({
      time: d.toISOString().slice(0, 10),
      open: +quote.open[i],
      high: +quote.high[i],
      low: +quote.low[i],
      close: +quote.close[i],
      volume: +quote.volume[i] || 0,
    });
  }
  return {
    name: meta.shortName || meta.symbol || code,
    klines: klines.slice(-limit),
  };
}

async function fetchKlineFree(code, limit = 180) {
  const market = detectMarket(code);
  if (market === "us") return await fetchYahooKline(code, limit);
  try {
    return await fetchTencentKline(code, limit);
  } catch (e1) {
    console.warn("腾讯失败，尝试东财", e1);
    return await fetchEastmoneyKline(code, limit);
  }
}

function normalizeTime(t) {
  if (t == null) return "";
  const s = String(t).trim();
  if (s.length >= 10) return s.slice(0, 10).replace(/\//g, "-");
  return s;
}

async function fetchKlineFromCloud(code, limit = 180) {
  const market = detectMarket(code);
  const url =
    API_BASE +
    "/kline?code=" + encodeURIComponent(code) +
    "&market=" + encodeURIComponent(market) +
    "&period=day&limit=" + limit +
    "&t=" + Date.now();

  const headers = {};
  if (valUser && valUser.token) {
    headers.Authorization = "Bearer " + valUser.token;
  }

  const res = await fetch(url, { headers, cache: "no-store" });
  const data = await res.json();
  if (!data || !data.ok) throw new Error((data && data.message) || "云函数K线获取失败");
  if (!data.klines || data.klines.length < 30) throw new Error("K线不足（少于30根）");

  const klines = data.klines.map((k) => ({
    time: normalizeTime(k.time || k.date),
    open: +k.open,
    high: +k.high,
    low: +k.low,
    close: +k.close,
    volume: +k.volume || 0,
  })).filter((k) => k.time);

  const indicators = data.indicators || null;
  if (indicators) {
    const fixArr = (arr) => (Array.isArray(arr) ? arr.map((p) => ({
      time: normalizeTime(p.time),
      value: p.value,
    })) : []);
    if (indicators.ma) {
      const maFixed = {};
      Object.keys(indicators.ma).forEach((key) => {
        maFixed[key] = fixArr(indicators.ma[key]);
      });
      indicators.ma = maFixed;
    }
    if (indicators.boll) {
      indicators.boll.mid = fixArr(indicators.boll.mid);
      indicators.boll.up = fixArr(indicators.boll.up);
      indicators.boll.low = fixArr(indicators.boll.low);
    }
    if (indicators.kdj) {
      indicators.kdj.k = fixArr(indicators.kdj.k);
      indicators.kdj.d = fixArr(indicators.kdj.d);
      indicators.kdj.j = fixArr(indicators.kdj.j);
    }
  }

  return {
    name: data.name || code,
    klines,
    indicators,
    signals: Array.isArray(data.signals) ? data.signals : [],
    signalLocked: !!data.signalLocked,
    signalMsg: data.signalMsg || ""
  };
}

// ==================== 前端指标计算（非会员用） ====================
function calcMA(klines, period) {
  const result = [];
  for (let i = 0; i < klines.length; i++) {
    if (i < period - 1) {
      result.push({ time: klines[i].time });
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += klines[i - j].close;
    result.push({ time: klines[i].time, value: +(sum / period).toFixed(4) });
  }
  return result;
}

function calcBOLL(klines, period = 20, mult = 2) {
  const mid = [], up = [], low = [];
  for (let i = 0; i < klines.length; i++) {
    if (i < period - 1) {
      mid.push({ time: klines[i].time });
      up.push({ time: klines[i].time });
      low.push({ time: klines[i].time });
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += klines[i - j].close;
    const ma = sum / period;

    let variance = 0;
    for (let j = 0; j < period; j++) {
      variance += Math.pow(klines[i - j].close - ma, 2);
    }
    const std = Math.sqrt(variance / period);

    mid.push({ time: klines[i].time, value: +ma.toFixed(4) });
    up.push({ time: klines[i].time, value: +(ma + mult * std).toFixed(4) });
    low.push({ time: klines[i].time, value: +(ma - mult * std).toFixed(4) });
  }
  return { mid, up, low };
}

function calcKDJ(klines, n = 9, m1 = 3, m2 = 3) {
  const kArr = [], dArr = [], jArr = [];
  let prevK = 50, prevD = 50;

  for (let i = 0; i < klines.length; i++) {
    if (i < n - 1) {
      kArr.push({ time: klines[i].time });
      dArr.push({ time: klines[i].time });
      jArr.push({ time: klines[i].time });
      continue;
    }

    let high = -Infinity, low = Infinity;
    for (let j = 0; j < n; j++) {
      high = Math.max(high, klines[i - j].high);
      low = Math.min(low, klines[i - j].low);
    }

    const rsv = high === low ? 50 : ((klines[i].close - low) / (high - low)) * 100;
    const k = (2 / 3) * prevK + (1 / 3) * rsv;
    const d = (2 / 3) * prevD + (1 / 3) * k;
    const j = 3 * k - 2 * d;

    prevK = k;
    prevD = d;

    kArr.push({ time: klines[i].time, value: +k.toFixed(2) });
    dArr.push({ time: klines[i].time, value: +d.toFixed(2) });
    jArr.push({ time: klines[i].time, value: +j.toFixed(2) });
  }
  return { k: kArr, d: dArr, j: jArr };
}

// ★ 旧版对齐关键：按 K 线时间轴对齐，无效值占位，不删点（保证右侧对齐）
function alignSeriesToKlines(klines, seriesArr) {
  const map = new Map();
  (seriesArr || []).forEach((p) => {
    if (!p || !p.time) return;
    const t = normalizeTime(p.time);
    if (p.value != null && !Number.isNaN(+p.value)) map.set(t, +p.value);
  });
  return (klines || []).map((k) => {
    const t = normalizeTime(k.time);
    if (map.has(t)) return { time: t, value: map.get(t) };
    return { time: t };
  });
}

function cleanSeries(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((p) => p && p.time && p.value != null && !Number.isNaN(+p.value))
    .map((p) => ({ time: normalizeTime(p.time), value: +p.value }));
}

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
  switchValMarket(detectMarket(currentCode), false);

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
  
  loadStats();
  
  if (window.matchMedia("(max-width: 960px)").matches) {
    switchMobileTab("val");
  }
};

async function fetchBTC() {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true",
      { cache: "no-store" }
    );
    const data = await res.json();
    return { price: data.bitcoin.usd, chg: data.bitcoin.usd_24h_change };
  } catch (e) {
    try {
      const res = await fetch("https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT", { cache: "no-store" });
      const data = await res.json();
      return { price: parseFloat(data.lastPrice), chg: parseFloat(data.priceChangePercent) };
    } catch (e2) {
      try {
        const res = await fetch("https://api.coinbase.com/v2/prices/BTC-USD/spot", { cache: "no-store" });
        const data = await res.json();
        return { price: parseFloat(data.data.amount), chg: null };
      } catch (e3) {
        return null;
      }
    }
  }
}

async function fetchUSIndex(symbol) {
  try {
    const url =
      "https://proxy.cors.dev/https://query1.finance.yahoo.com/v8/finance/chart/" +
      encodeURIComponent(symbol) +
      "?range=1d&interval=1d";
    const res = await fetch(url, { cache: "no-store" });
    const data = await res.json();
    const meta = data.chart.result[0].meta;
    const price = meta.regularMarketPrice;
    const prev = meta.chartPreviousClose || meta.previousClose;
    const chg = ((price - prev) / prev) * 100;
    return { price, chg };
  } catch (e) {
    return null;
  }
}

async function fetchCNIndices() {
  const codes = INDEX_LIST.filter((i) => i.tx).map((i) => i.tx);
  const results = {};
  try {
    const url = "https://qt.gtimg.cn/q=" + codes.join(",");
    let text = "";
    try {
      const res = await fetch(url, { mode: "cors", cache: "no-store" });
      text = await res.text();
    } catch (e) {
      const proxyUrl = "https://api.allorigins.win/raw?url=" + encodeURIComponent(url);
      const res = await fetch(proxyUrl, { cache: "no-store" });
      text = await res.text();
    }
    codes.forEach((code) => {
      const reg = new RegExp("v_" + code + '="([^"]+)"');
      const match = text.match(reg);
      if (match) {
        const parts = match[1].split("~");
        results[code] = { price: parseFloat(parts[3]), chg: parseFloat(parts[5]) };
      }
    });
  } catch (e) {
    console.warn("A股指数获取失败", e);
  }
  return results;
}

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
    let chgText = "--", cls = "flat", cardCls = "flat-card";
    if (d.chg != null && !isNaN(d.chg)) {
      const n = Number(d.chg);
      chgText = (n > 0 ? "+" : "") + n.toFixed(2) + "%";
      cls = n > 0 ? "up" : n < 0 ? "down" : "flat";
      cardCls = n > 0 ? "up-card" : n < 0 ? "down-card" : "flat-card";
    }
    const card = document.createElement("div");
    card.className = "idx-card " + cardCls;
    card.innerHTML =
      '<div class="idx-name">' + item.name + "</div>" +
      '<div class="idx-row">' +
        '<div class="idx-price">' + priceText + "</div>" +
        '<div class="idx-chg ' + cls + '">' + chgText + "</div>" +
      "</div>";
    grid.appendChild(card);
  });
  const t = document.getElementById("idxUpdateTime");
  if (t) t.textContent = "更新于 " + new Date().toTimeString().slice(0, 8);
}

async function loadIndices() {
  const map = {};
  const [btc, dji, spx, ndx, cn] = await Promise.all([
    fetchBTC(),
    fetchUSIndex("^DJI"),
    fetchUSIndex("^GSPC"),
    fetchUSIndex("^IXIC"),
    fetchCNIndices(),
  ]);
  if (btc) map.btc = { price: btc.price, chg: btc.chg };
  if (dji) map.dji = { price: dji.price, chg: dji.chg };
  if (spx) map.spx = { price: spx.price, chg: spx.chg };
  if (ndx) map.ndx = { price: ndx.price, chg: ndx.chg };
  INDEX_LIST.forEach((item) => {
    if (item.tx && cn[item.tx]) {
      map[item.key] = { price: cn[item.tx].price, chg: cn[item.tx].chg };
    }
  });
  renderIndexCards(map);
}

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

function detectMarket(code) {
  return /^\d{6}$/.test(String(code).trim()) ? "cn" : "us";
}
function normalizeCode(raw) {
  let code = String(raw || "").trim().toUpperCase();
  if (code.startsWith("^") || code.includes("-")) return code;
  if (/^\d{1,6}$/.test(code)) code = code.padStart(6, "0");
  return code;
}

function loadWatchlist() {
  try {
    const saved = localStorage.getItem("stock_watchlist");
    watchlist = saved ? JSON.parse(saved) : [...DEFAULT_WATCHLIST];
  } catch (e) {
    watchlist = [...DEFAULT_WATCHLIST];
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
    rm.style.visibility = "visible";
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
      const data = await fetchKlineFree(code, 5);
      if (!data.klines || data.klines.length < 2) return;
      const last = data.klines[data.klines.length - 1];
      const prev = data.klines[data.klines.length - 2];
      const chg = (((last.close - prev.close) / prev.close) * 100).toFixed(2);
      watchMeta[code] = { name: data.name || code, changePercent: chg };
    } catch (e) {}
  });
  await Promise.all(tasks);
  renderWatchlist();
}

function onAddClick() {
  const code = normalizeCode(document.getElementById("codeInput").value);
  if (!code) return;
  if (watchlist.includes(code)) {
    switchStock(code);
    document.getElementById("status").textContent = code + " 已在自选中";
  } else if (watchlist.length >= MAX_WATCH) {
    document.getElementById("status").textContent = `自选最多 ${MAX_WATCH} 只，请先删除`;
  } else {
    watchlist.unshift(code);
    saveWatchlist();
    document.getElementById("codeInput").value = "";
    refreshWatchMeta();
    renderWatchlist();
    document.getElementById("status").textContent = "已添加 " + code + " 到自选";
  }
  if (window.matchMedia("(max-width: 960px)").matches) switchMobileTab("watch");
}

function removeStock(code) {
  if (watchlist.length <= 1) {
    document.getElementById("status").textContent = "至少保留 1 只";
    return;
  }
  watchlist = watchlist.filter((c) => c !== code);
  saveWatchlist();
  renderWatchlist();
  if (currentCode === code && watchlist.length) switchStock(watchlist[0]);
  document.getElementById("status").textContent = "已删除 " + code;
}

function switchStock(code) {
  currentCode = code;
  renderWatchlist();
  switchValMarket(detectMarket(code), false);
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
  const timeScaleCommon = {
    borderColor: "#333",
    rightOffset: 12,
    barSpacing: 7,
    minBarSpacing: 2,
    fixLeftEdge: false,
    fixRightEdge: false,
  };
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
  MA_PERIODS.forEach((p, i) => {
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
    chart.timeScale().applyOptions({ rightOffset: 12 });
    volumeChart.timeScale().applyOptions({ rightOffset: 12 });
    kdjChart.timeScale().applyOptions({ rightOffset: 12 });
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
    let data;

    // ========== 核心修改：会员走云函数，非会员走免费接口 ==========
    if (isMember()) {
      // VIP / SSVIP：走云函数，确保和信号零误差同步
      data = await fetchKlineFromCloud(code, 180);
    } else {
      // 非会员 / 未登录：走前端免费公开接口
      const freeData = await fetchKlineFree(code, 180);
      const klines = freeData.klines;

      // 前端自己计算指标
      const ma = {};
      MA_PERIODS.forEach(p => {
        ma[p] = calcMA(klines, p);
      });
      const boll = calcBOLL(klines, 20, 2);
      const kdj = calcKDJ(klines, 9, 3, 3);

      data = {
        name: freeData.name || code,
        klines,
        indicators: { ma, boll, kdj },
        signals: [],
        signalLocked: true,
        signalMsg: "会员功能"
      };
    }

    const klines = data.klines;
    const ind = data.indicators;
    const signals = data.signals || [];

    if (!ind) throw new Error("指标数据缺失");

    const last = klines[klines.length - 1];
    const prev = klines[klines.length - 2];
    const chg = (((last.close - prev.close) / prev.close) * 100).toFixed(2);

    // 画K线
    candleSeries.setData(klines.map((k) => ({
      time: k.time,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
    })));

    // 画 MA
    MA_PERIODS.forEach((p) => {
      if (ind.ma && ind.ma[p]) {
        maSeries[p].setData(cleanSeries(ind.ma[p]));
      }
    });

    // 画 BOLL
    if (ind.boll) {
      bollMid.setData(cleanSeries(ind.boll.mid));
      bollUp.setData(cleanSeries(ind.boll.up));
      bollLow.setData(cleanSeries(ind.boll.low));
    }

    // 画成交量
    volumeSeries.setData(klines.map((k) => ({
      time: k.time,
      value: k.volume,
      color: k.close >= k.open ? "rgba(239,83,80,0.6)" : "rgba(38,166,154,0.6)",
    })));

    // 画 KDJ
    kSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.k));
    dSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.d));
    jSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.j));

    const changeVal = parseFloat(chg);
    const changeClass = changeVal > 0 ? "up" : changeVal < 0 ? "down" : "flat";
    const changeText = (changeVal > 0 ? "+" : "") + changeVal.toFixed(2) + "%";
    status.innerHTML = `<b>${data.name || code}</b> &nbsp; 现价:<b>${last.close}</b> &nbsp; 涨跌:<span class="${changeClass}">${changeText}</span>`;
    
    // 信号栏逻辑
    if (data.signalLocked) {
      if (!isLoggedIn()) {
        signalsDiv.innerHTML = `【信号】会员功能，点击登录 >>`;
        signalsDiv.style.cursor = "pointer";
        signalsDiv.onclick = () => showLogin();
      } else if (!isMember()) {
        signalsDiv.innerHTML = `【信号】会员功能，点击开通 >>`;
        signalsDiv.style.cursor = "pointer";
        signalsDiv.onclick = () => openPayModal();
      } else {
        signalsDiv.innerHTML = `【信号】会员专享，请刷新重试`;
        signalsDiv.onclick = null;
        signalsDiv.style.cursor = "default";
      }
    } else if (signals.length) {
      signalsDiv.textContent = "【信号】" + signals.join(" | ");
      signalsDiv.onclick = null;
      signalsDiv.style.cursor = "default";
    } else {
      signalsDiv.textContent = "暂无明显信号";
      signalsDiv.onclick = null;
      signalsDiv.style.cursor = "default";
    }

    requestAnimationFrame(() => {
      alignAllTimeScales();
      requestAnimationFrame(() => {
        alignAllTimeScales();
        setTimeout(alignAllTimeScales, 50);
      });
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
    signalsDiv.textContent = "信号/K线加载失败，请稍后重试";
  }
}

function switchValMarket(m, clear = true) {
  valMarket = m;
  document.querySelectorAll(".market-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.market === m);
  });
  const input = document.getElementById("val-query");
  if (!input) return;
  input.placeholder = m === "us" ? "美股如 AAPL" : "A股如 600600";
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
    const text = "状态：登录：未登录 // 会员：未开通";
    if (el) el.textContent = text;
    if (st) st.textContent = text;
    if (btnOut) btnOut.style.display = "none";
    if (btnOutVal) btnOutVal.style.display = "none";
    return;
  }

  const level = valUser.level || "none";
  const left = valUser.freeQueriesLeft ?? valUser.trialQueriesLeft ?? "-";
  const phone = valUser.phone ? valUser.phone.slice(0, 3) + "****" + valUser.phone.slice(7) : "";

  let memberText = "未开通";
  if (isMember()) {
    memberText = level.toUpperCase();
  }

  const statusText = `状态：登录：已登录 // 会员：${memberText}`;

  if (el) el.textContent = `${statusText} | ${phone} | 剩余:${left}`;
  if (st) st.textContent = statusText;

  if (btnOut) btnOut.style.display = "inline-block";
  if (btnOutVal) btnOutVal.style.display = "inline-block";
}

function logout() {
  valUser = null;
  localStorage.removeItem(SESSION_KEY);
  renderValAccount();
  renderWatchlist();
  document.getElementById("val-result").style.display = "none";
  document.getElementById("val-paywall").style.display = "none";
  document.getElementById("val-status").textContent = "已退出登录";
  hideLogin();
  loadData(currentCode);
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
      loadData(currentCode);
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
  paywall.innerHTML = "";

  if (!q) {
    status.textContent = "请输入代码或名称";
    return;
  }

  status.textContent = "正在查询…";
  const headers = {};
  if (valUser && valUser.token) headers.Authorization = "Bearer " + valUser.token;

  try {
    const res = await fetch(
      API_BASE + "/lookup?code=" + encodeURIComponent(q) + "&market=" + valMarket + "&t=" + Date.now(),
      { headers, cache: "no-store" }
    );
    const data = await res.json();

    if (!data.found) {
      status.textContent = data.message || "未找到该股票";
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
      API_BASE + "/reveal?code=" + encodeURIComponent(code) +
      "&market=" + valMarket +
      "&order=MEMBER&phone=" + (valUser ? valUser.phone : "") +
      "&token=" + (valUser ? valUser.token : "") +
      "&t=" + Date.now(),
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
    paywall.innerHTML = `
      <div style="text-align:center; padding: 10px 0;">
        <div style="font-size:16px; font-weight:700; color:#f0d48a; margin-bottom:8px;">
          ${item["名称"] || item.name || code}（${code}）
        </div>
        <div style="font-size:14px; color:#ff4d4f; margin-bottom:12px; line-height:1.5;">
          完整估值数据仅限会员查看<br>
          请开通会员后继续查询
        </div>
        <button type="button" class="gold" style="width:100%; padding:12px; font-size:15px;" onclick="openPayModal()">
          立即开通会员
        </button>
        <div style="font-size:12px; color:#888; margin-top:10px;">
          开通后不限次数查询 A股 + 美股估值
        </div>
      </div>
    `;
  } catch (e) {
    console.error(e);
    status.textContent = "查询失败：" + e.message;
  }
}

function renderValResult(item) {
  const box = document.getElementById("val-result");
  if (!box) return;
  box.style.display = "block";
  const name = item["名称"] || item.name || "";
  const code = item["代码"] || item.code || "";
  const skipKeys = ["代码", "名称", "name", "code", "id"];
  const fields = Object.keys(item).filter((k) => !skipKeys.includes(k));
  box.innerHTML = `
    <div style="font-size:16px; font-weight:700; margin-bottom:10px; color:#f0d48a;">
      ${name} (${code})
    </div>
    <div class="val-grid">
      ${fields.map((k) => `
        <div class="val-cell">
          <div class="k">${k}</div>
          <div class="v">${item[k] ?? "--"}</div>
        </div>
      `).join("")}
    </div>
  `;
}

// 注意：原代码里可能还有 openPayModal 等函数，如果缺失请从原版补上
function openPayModal() {
  const modal = document.getElementById("payModal");
  if (modal) modal.style.display = "flex";
}
