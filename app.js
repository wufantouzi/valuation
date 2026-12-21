const API_BASE = "https://fcapp.run";
const DEFAULT_CODE = "600600";
const DEFAULT_US_CODE = "AAPL";
const DEFAULT_WATCHLIST = [DEFAULT_CODE, DEFAULT_US_CODE];
const MAX_WATCH = 20;
const SESSION_KEY = "vango-session";
const MA_PERIODS =;

let chart, volumeChart, kdjChart;
let candleSeries, maSeries = {};
let bollMid, bollUp, bollLow, volumeSeries, kSeries, dSeries, jSeries;
let currentCode = DEFAULT_US_CODE;
let watchlist = [];
let watchMeta = {};
let valMarket = "us";
let valUser = null;
let syncing = false;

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

const CORS_PROXIES = [
  (url) => `https://cors.dev{url}`,
  (url) => `https://allorigins.win{encodeURIComponent(url)}`,
  (url) => `https://corsproxy.io{encodeURIComponent(url)}`,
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

function normalizeTime(t) {
  if (t == null) return "";
  const s = String(t).trim();
  if (s.length >= 10) return s.slice(0, 10).replace(/\//g, "-");
  return s;
}

async function fetchTencentKline(code, limit = 180) {
  const txCode = code.startsWith("6") || code.startsWith("5") ? `sh${code}` : `sz${code}`;
  const url = `https://gtimg.cn{txCode},day,,,${limit},qfq`;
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
  const url = `https://eastmoney.com{secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56&klt=101&fqt=1&end=20500101&lmt=${limit}`;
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
  const url = `https://yahoo.com{encodeURIComponent(code)}?range=2y&interval=1d`;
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
  return { name: meta.shortName || meta.symbol || code, klines: klines.slice(-limit) };
}

async function fetchKlineFree(code, limit = 180) {
  const market = detectMarket(code);
  if (market === "us") return await fetchYahooKline(code, limit);
  try {
    return await fetchTencentKline(code, limit);
  } catch (e1) {
    return await fetchEastmoneyKline(code, limit);
  }
}

async function fetchKlineFromCloud(code, limit = 180) {
  const market = detectMarket(code);
  const url = `${API_BASE}/kline?code=${encodeURIComponent(code)}&market=${encodeURIComponent(market)}&period=day&limit=${limit}&t=${Date.now()}`;
  const headers = {};
  if (valUser && valUser.token) headers.Authorization = "Bearer " + valUser.token;

  const res = await fetch(url, { headers, cache: "no-store" });
  const data = await res.json();
  if (!data || !data.ok) throw new Error((data && data.message) || "云函数K线获取失败");
  if (!data.klines || data.klines.length < 30) throw new Error("K线不足（少于30根）");

  const klines = data.klines.map((k) => ({
    time: normalizeTime(k.time || k.date),
    open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume || 0,
  })).filter((k) => k.time);

  const indicators = data.indicators || null;
  if (indicators) {
    const fixArr = (arr) => (Array.isArray(arr) ? arr.map((p) => ({ time: normalizeTime(p.time), value: p.value })) : []);
    if (indicators.ma) {
      const maFixed = {};
      Object.keys(indicators.ma).forEach((key) => { maFixed[key] = fixArr(indicators.ma[key]); });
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
    name: data.name || code, klines, indicators,
    signals: Array.isArray(data.signals) ? data.signals : [],
    signalLocked: !!data.signalLocked,
  };
}

function calcMA(klines, period) {
  const result = [];
  for (let i = 0; i < klines.length; i++) {
    if (i < period - 1) { result.push({ time: klines[i].time }); continue; }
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
      mid.push({ time: klines[i].time }); up.push({ time: klines[i].time }); low.push({ time: klines[i].time });
      continue;
    }
    let sum = 0;
    for (let j = 0; j < period; j++) sum += klines[i - j].close;
    const ma = sum / period;
    let variance = 0;
    for (let j = 0; j < period; j++) variance += Math.pow(klines[i - j].close - ma, 2);
    const std = Math.sqrt(variance / period);
    mid.push({ time: klines[i].time, value: +ma.toFixed(4) });
    up.push({ time: klines[i].time, value: +(ma + mult * std).toFixed(4) });
    low.push({ time: klines[i].time, value: +(ma - mult * std).toFixed(4) });
  }
  return { mid, up, low };
}

function calcKDJ(klines, n = 9) {
  const kArr = [], dArr = [], jArr = [];
  let prevK = 50, prevD = 50;
  for (let i = 0; i < klines.length; i++) {
    if (i < n - 1) {
      kArr.push({ time: klines[i].time }); dArr.push({ time: klines[i].time }); jArr.push({ time: klines[i].time });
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
    prevK = k; prevD = d;
    kArr.push({ time: klines[i].time, value: +k.toFixed(2) });
    dArr.push({ time: klines[i].time, value: +d.toFixed(2) });
    jArr.push({ time: klines[i].time, value: +j.toFixed(2) });
  }
  return { k: kArr, d: dArr, j: jArr };
}

function alignSeriesToKlines(klines, seriesArr) {
  const map = new Map();
  (seriesArr || []).forEach((p) => {
    if (!p || !p.time) return;
    const t = normalizeTime(p.time);
    if (p.value != null && !Number.isNaN(+p.value)) map.set(t, +p.value);
  });
  return (klines || []).map((k) => {
    const t = normalizeTime(k.time);
    return map.has(t) ? { time: t, value: map.get(t) } : { time: t };
  });
}

function cleanSeries(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((p) => p && p.time && p.value != null && !Number.isNaN(+p.value))
    .map((p) => ({ time: normalizeTime(p.time), value: +p.value }));
}






const GLOBAL_GROUPS = [
  {
    title: "大宗商品",
    list: [
      { name: "BTC", key: "BTC" },
      { name: "黄金", key: "GOLD", yahoo: "GC=F" },
      { name: "原油", key: "OIL", yahoo: "CL=F" },
      { name: "铜", key: "COPPER", yahoo: "HG=F", digits: 4 },
      { name: "沪铝", key: "AL0", yahoo: "ALI=F", digits: 0 },
      { name: "碳酸锂", key: "LC0", tx: "s_sz002460" },
      { name: "工业硅", key: "SI0", tx: "s_sh603260" },
      { name: "生猪", key: "LH0", tx: "s_sz002714" }
    ]
  },
  {
    title: "A股指数",
    list: [
      { name: "上证指数", key: "SH000001", tx: "s_sh000001", kline: "000001" },
      { name: "深圳综指", key: "SZ399106", tx: "s_sz399106", kline: "399106" },
      { name: "创业板综指", key: "SZ399102", tx: "s_sz399102", kline: "399102" },
      { name: "科创50", key: "SH000688", tx: "s_sh000688", kline: "000688" }
    ]
  },
  {
    title: "美股 & 美元",
    list: [
      { name: "美元指数", key: "DXY", yahoo: "DX-Y.NYB" },
      { name: "道琼斯", key: "DJI", yahoo: "^DJI", kline: "^DJI" },
      { name: "标普500", key: "SPX", yahoo: "^GSPC", kline: "^GSPC" },
      { name: "纳斯达克", key: "IXIC", yahoo: "^IXIC", kline: "^IXIC" }
    ]
  },
  {
    title: "欧洲指数",
    list: [
      { name: "英国富时", key: "FTSE", yahoo: "^FTSE" },
      { name: "德国DAX", key: "GDAXI", yahoo: "^GDAXI" },
      { name: "法国CAC", key: "FCHI", yahoo: "^FCHI" },
      { name: "意大利MIB", key: "FTSEMIB", yahoo: "FTSEMIB.MI" },
      { name: "西班牙IBEX", key: "IBEX", yahoo: "^IBEX" },
      { name: "荷兰AEX", key: "AEX", yahoo: "^AEX" },
      { name: "瑞士SMI", key: "SSMI", yahoo: "^SSMI" },
      { name: "欧洲综指", key: "EU_AVG7", isSector: true, isHighlight: true }
    ]
  },
  {
    title: "港日韩指",
    list: [
      { name: "恒生科技", key: "HSTECH", yahoo: "HSTECH.HK", kline: "HSTECH.HK" },
      { name: "日经225", key: "N225", yahoo: "^N225", kline: "^N225" },
      { name: "TOPIX", key: "TOPIX", yahoo: "1306.T" },
      { name: "KOSPI", key: "KS11", yahoo: "^KS11", kline: "^KS11" }
    ]
  },
  {
    title: "印度指数",
    list: [
      { name: "Nifty 50", key: "NSEI", yahoo: "^NSEI" },
      { name: "BSE 500", key: "BSE500", yahoo: "^CRSLDX" },
      { name: "印度银行", key: "NSEBANK", yahoo: "^NSEBANK" },
      { name: "印度IT", key: "CNXIT", yahoo: "^CNXIT" }
    ]
  },
  {
    title: "恒生行业指数",
    list: [
      { name: "金融业", key: "HSNF", yahoo: "^HSNF" },
      { name: "地产建筑", key: "HSNP", yahoo: "^HSNP" },
      { name: "工商", key: "HSNC", yahoo: "^HSNC" },
      { name: "资讯科技", key: "HSTECH", yahoo: "HSTECH.HK" }
    ]
  },
  {
    title: "A股核心产业",
    list: [
      { name: "半导体", key: "CN_SEMI", isSector: true },
      { name: "酿酒", key: "CN_LIQUOR", isSector: true },
      { name: "通信", key: "CN_TELECOM", isSector: true },
      { name: "元器件", key: "CN_COMP", isSector: true },
      { name: "医药", key: "CN_PHARMA", isSector: true },
      { name: "汽车", key: "CN_AUTO", isSector: true },
      { name: "化工", key: "CN_CHEM", isSector: true },
      { name: "港机水路空", key: "CN_PORT_TRANS", isSector: true },
      { name: "物运", key: "CN_LOGISTICS", isSector: true },
      { name: "电力", key: "CN_POWER", isSector: true },
      { name: "电器IT", key: "CN_APPL_IT", isSector: true },
      { name: "证色钢", key: "CN_FIN_MINING", isSector: true }
    ]
  },
  {
    title: "韩国核心产业TOP",
    list: [
      { name: "存储", key: "KR_MEMORY", isSector: true },
      { name: "半导体", key: "KR_SEMI", isSector: true },
      { name: "电池", key: "KR_BATTERY", isSector: true },
      { name: "消费电子", key: "KR_CE", isSector: true },
      { name: "互联网", key: "KR_INTERNET", isSector: true },
      { name: "汽车", key: "KR_AUTO", isSector: true },
      { name: "生物医药", key: "KR_BIO", isSector: true },
      { name: "化工材料", key: "KR_CHEM", isSector: true }
    ]
  },
  {
    title: "日本核心产业TOP",
    list: [
      { name: "半导体设备", key: "JP_SEMI_EQ", isSector: true },
      { name: "工业自动化", key: "JP_AUTOMA", isSector: true },
      { name: "精密制造", key: "JP_PRECISE", isSector: true },
      { name: "汽车产业链", key: "JP_AUTO", isSector: true },
      { name: "消费电子", key: "JP_CE", isSector: true },
      { name: "半导体材料", key: "JP_SEMI_MAT", isSector: true },
      { name: "电子元件", key: "JP_COMP", isSector: true },
      { name: "游戏娱乐", key: "JP_GAME", isSector: true }
    ]
  }
];





const CN_BASKETS = {
  CN_SEMI: ["sz002371","sh688012","sh688082","sh688072","sh688120","sh603501","sh603986","sh688008","sh688981","sh688347","sh688249","sh600460","sh688396","sh600584","sz002156","sz002185"],
  CN_LIQUOR: ["sh600519","sz000858","sh600809","sz002304","sh600600","sh600132","sz000729","sz000869","sh600059"],
  CN_TELECOM: ["sh600941","sh601728","sh600050","sz000063","sz000938","sh600487","sh600522","sz300308","sz300502","sh603236","sh601869","sz002396","sz300638"],
  CN_COMP: ["sh601138","sz002475","sz000725","sz000100","sz300433","sz002241","sz002600","sh601231","sz002938","sz000050","sz300866","sz002463","sz300408","sz000021"],
  CN_PHARMA: ["sh600196","sz000963","sh600276","sz300759","sz002422","sh600380","sh600267","sz000513","sz000538","sz000999","sh600332","sh600129","sh600085","sh603259","sz300760","sz300122","sz002252","sh600161","sh600998","sh601607","sz000028"],
  CN_AUTO: ["sz002594","sh600104","sh601633","sz300750","sz000338","sh600741","sh600699","sh600660","sh603049","sh601689","sz002050","sz002920","sh601058"],
  CN_CHEM: ["sh600309","sz002493","sh600346","sz000301","sh600989","sh600426","sh601216","sz002648","sh601233","sh603225","sz000703","sh600315","sh603605","sz300957"],
  CN_PORT_TRANS: ["sh600018","sh601018","sz001872","sh600009","sh600004","sz001965","sh600350","sh601919","sh601872","sh600026","sh601111","sh600029"],
  CN_LOGISTICS: ["sh601816","sh601006","sz002352","sz002468","sh601598","sh600233","sz002120"],
  CN_POWER: ["sh600011","sh600795","sh601991","sh600027","sh600023","sh600642","sh600900","sh600025","sh600886","sh601985","sz003816","sh600905"],
  CN_APPL_IT: ["sz000333","sh600690","sz000651","sz000921","sh600839","sh601138","sz000938","sz000977","sh603019","sz002415","sz002236","sh600100","sz000034","sz000066","sz002180","sz002460","sz000792","sh603799","sh603993","sz000960"],
  CN_FIN_MINING: ["sh600030","sh601688","sh601211","sh601881","sz000776","sh601899","sh600362","sh601600","sh603993","sz000630","sh600019","sz000709","sh600932"]
};

const GLOBAL_BASKETS = {
  KR_MEMORY: ["000660.KS","005930.KS","042700.KS","403870.KQ"],
  KR_SEMI: ["005930.KS","000660.KS","000990.KS","357780.KQ"],
  KR_BATTERY: ["373220.KS","006400.KS","003670.KS","247540.KQ"],
  KR_CE: ["066570.KS","009150.KS","034220.KS","021240.KS"],
  KR_INTERNET: ["035420.KS","035720.KS","259960.KS","036570.KS"],
  KR_AUTO: ["005380.KS","000270.KS","012330.KS","161390.KS"],
  KR_BIO: ["207940.KS","068270.KS","000100.KS","196170.KQ"],
  KR_CHEM: ["051910.KS","011170.KS","009830.KS","011780.KS"],
  JP_SEMI_EQ: ["8035.T","6857.T","6146.T","6920.T"],
  JP_AUTOMA: ["6861.T","6954.T","6273.T","6506.T"],
  JP_PRECISE: ["7741.T","7733.T","4543.T","7701.T"],
  JP_AUTO: ["7203.T","7267.T","6902.T","7269.T"],
  JP_CE: ["6758.T","6752.T","6753.T","6367.T"],
  JP_SEMI_MAT: ["4063.T","3436.T","4186.T","4004.T"],
  JP_COMP: ["6981.T","6762.T","6971.T","6594.T"],
  JP_GAME: ["7974.T","6758.T","9697.T","7832.T"]
};

const YAHOO_NAME_MAP = {
  "000660.KS":"SK海力士","005930.KS":"三星电子","042700.KS":"韩美半导","403870.KQ":"HPSP",
  "000990.KS":"DB HiTek","357780.KQ":"Soulbrain","373220.KS":"LG新能源","006400.KS":"三星SDI",
  "003670.KS":"浦项未来","247540.KQ":"EcoPro","066570.KS":"LG电子","009150.KS":"三星电机",
  "034220.KS":"LG显示","021240.KS":"Coway","035420.KS":"NAVER","035720.KS":"Kakao",
  "259960.KS":"Krafton","036570.KS":"NCSoft","005380.KS":"现代汽车","000270.KS":"起亚汽车",
  "012330.KS":"现代摩比斯","161390.KS":"韩泰轮胎","207940.KS":"三星生物","068270.KS":"Celltrion",
  "000100.KS":"柳韩洋行","196170.KQ":"Alteogen","051910.KS":"LG化学","011170.KS":"乐天化学",
  "009830.KS":"韩华思路","011780.KS":"锦湖石化","8035.T":"东京电子","6857.T":"爱德万",
  "6146.T":"迪思科","6920.T":"Lasertec","6861.T":"基恩士","6954.T":"发那科",
  "6273.T":"SMC","6506.T":"安川电机","7741.T":"豪雅","7733.T":"奥林巴斯",
  "4543.T":"泰尔茂","7701.T":"岛津制作","7203.T":"丰田汽车","7267.T":"本田技研",
  "6902.T":"电装","7269.T":"铃木汽车","6758.T":"索尼","6752.T":"松下",
  "6753.T":"夏普","6367.T":"大金工业","4063.T":"信越化学","3436.T":"胜高",
  "4186.T":"东京应化","4004.T":"Resonac","6981.T":"村田制作","6762.T":"TDK",
  "6971.T":"京瓷","6594.T":"日本电产","7974.T":"任天堂","9697.T":"卡普空","7832.T":"万代南梦宫",
  "^FTSE":"英国富时","^GDAXI":"德国DAX","^FCHI":"法国CAC","FTSEMIB.MI":"意大利MIB",
  "^IBEX":"西班牙IBEX","^AEX":"荷兰AEX","^SSMI":"瑞士SMI"
};





async function fetchBTC() {
  try {
    const h = ["data-api", "binance", "vision"].join(".");
    const res = await fetch("https://" + h + "/api/v3/ticker/24hr?symbol=BTCUSDT", { cache: "no-store" });
    const data = await res.json();
    return { price: parseFloat(data.lastPrice), chg: parseFloat(data.priceChangePercent) };
  } catch (e) {
    return null;
  }
}

async function fetchUSIndex(symbol) {
  try {
    const h = ["query1", "finance", "yahoo", "com"].join(".");
    const url = "https://" + h + "/v8/finance/chart/" + encodeURIComponent(symbol) + "?range=5d&interval=1d";
    const res = await fetchWithProxy(url);
    const data = await res.json();
    const meta = data.chart.result[0].meta;
    const price = meta.regularMarketPrice;
    const prev = meta.chartPreviousClose || meta.previousClose || price;
    return { price, chg: ((price - prev) / prev) * 100 };
  } catch (e) {
    return null;
  }
}

async function fetchTencentBatch(codes) {
  const map = {};
  const batchSize = 55;
  const h = ["qt", "gtimg", "cn"].join(".");
  const tasks = [];
  for (let i = 0; i < codes.length; i += batchSize) {
    const chunk = codes.slice(i, i + batchSize);
    const url = "https://" + h + "/q=" + chunk.join(",");
    tasks.push((async () => {
      try {
        let text = "";
        try {
          const r = await fetch(url, { mode: "cors", cache: "no-store" });
          text = await r.text();
        } catch (err) {
          const r2 = await fetchWithProxy(url);
          text = await r2.text();
        }
        text.split(";").forEach(line => {
          const m = line.match(/v_(\w+)="([^"]+)"/);
          if (!m) return;
          const parts = m[2].split("~");
          if (parts.length >= 6) {
            map[m[1]] = {
              name: (parts[1] || "").replace(/\s+/g, ""),
              price: parseFloat(parts[3]),
              chg: parseFloat(parts[5])
            };
          }
        });
      } catch (e) {}
    })());
  }
  await Promise.all(tasks);
  return map;
}

function renderIndexCards(dataMap) {
  const container = document.getElementById("idxGrid");
  if (!container) return;
  const out = [];
  GLOBAL_GROUPS.forEach(group => {
    out.push('<div class="global-group">');
    out.push('<div class="global-group-title">' + group.title + '</div>');
    out.push('<div class="idx-grid">');
    group.list.forEach(item => {
      const d = dataMap[item.key] || {};
      const digits = item.digits != null ? item.digits : (item.key === "BTC" ? 0 : 2);
      const priceText = (!item.isSector && d.price != null && !isNaN(d.price))
        ? Number(d.price).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
        : (item.isSector ? "" : "--");

      let chgText = "--", cls = "flat";
      if (d.chg != null && !isNaN(d.chg)) {
        const n = Number(d.chg);
        chgText = (n > 0 ? "+" : "") + n.toFixed(2) + "%";
        cls = n > 0 ? "up" : n < 0 ? "down" : "flat";
      }

      const hlCls = item.isHighlight ? " highlight-card" : "";
      const clickAttr = item.kline ? `onclick="switchStock('${item.kline}');if(typeof switchAppTab==='function')switchAppTab('chart');"` : "";
      out.push(`<div class="idx-card${hlCls}" ${clickAttr}>`);
      out.push(`<div class="idx-name">${item.name}</div>`);
      if (!item.isSector) out.push(`<div class="idx-price">${priceText}</div>`);
      out.push(`<div class="idx-chg ${cls}">${chgText}</div>`);
      if (d.topStock) out.push(`<div class="idx-top-stock ${d.topColor || "flat"}">${d.topStock}</div>`);
      out.push('</div>');
    });
    out.push('</div></div>');
  });
  container.innerHTML = out.join("");

  const t = document.getElementById("idxUpdateTime");
  if (t) t.textContent = "更新于 " + new Date().toTimeString().slice(0, 8);
}

async function loadIndices() {
  const grid = document.getElementById("idxGrid");
  if (grid && !grid.innerHTML.trim()) renderIndexCards({});

  const allTxCodes = new Set();
  GLOBAL_GROUPS.forEach(g => g.list.forEach(i => { if (i.tx) allTxCodes.add(i.tx); }));
  Object.values(CN_BASKETS).flat().forEach(c => allTxCodes.add("s_" + c));

  const allYahooSyms = new Set();
  GLOBAL_GROUPS.forEach(g => g.list.forEach(i => { if (i.yahoo) allYahooSyms.add(i.yahoo); }));
  Object.values(GLOBAL_BASKETS).flat().forEach(s => allYahooSyms.add(s));

  const yahooQuoteMap = {};
  const yahooList = [...allYahooSyms];
  const yahooTask = (async () => {
    for (let i = 0; i < yahooList.length; i += 8) {
      const batch = yahooList.slice(i, i + 8);
      await Promise.all(batch.map(async sym => {
        const res = await fetchUSIndex(sym);
        if (res) yahooQuoteMap[sym] = res;
      }));
    }
  })();

  const [btc, txMap] = await Promise.all([
    fetchBTC(),
    fetchTencentBatch([...allTxCodes]),
    yahooTask
  ]);

  const result = {};
  if (btc) result.BTC = btc;

  GLOBAL_GROUPS.forEach(g => g.list.forEach(item => {
    if (item.tx && txMap[item.tx]) result[item.key] = txMap[item.tx];
    if (item.yahoo && yahooQuoteMap[item.yahoo]) result[item.key] = yahooQuoteMap[item.yahoo];
  }));

  for (const [secKey, codes] of Object.entries(CN_BASKETS)) {
    let sum = 0, cnt = 0, best = null;
    codes.forEach(c => {
      const q = txMap["s_" + c];
      if (q && !isNaN(q.chg)) {
        sum += q.chg; cnt++;
        if (!best || q.chg > best.chg) best = q;
      }
    });
    if (cnt > 0) {
      result[secKey] = {
        chg: sum / cnt,
        topStock: best ? `${best.name} ${best.chg > 0 ? "+" : ""}${best.chg.toFixed(2)}%` : "",
        topColor: best ? (best.chg > 0 ? "up" : best.chg < 0 ? "down" : "flat") : "flat"
      };
    }
  }

  const allGlobalBaskets = { ...GLOBAL_BASKETS, EU_AVG7: ["^FTSE","^GDAXI","^FCHI","FTSEMIB.MI","^IBEX","^AEX","^SSMI"] };
  for (const [secKey, syms] of Object.entries(allGlobalBaskets)) {
    let sum = 0, cnt = 0, best = null;
    syms.forEach(s => {
      const q = yahooQuoteMap[s];
      if (q && !isNaN(q.chg)) {
        sum += q.chg; cnt++;
        if (!best || q.chg > best.chg) best = { name: YAHOO_NAME_MAP[s] || s, chg: q.chg };
      }
    });
    if (cnt > 0) {
      result[secKey] = {
        chg: sum / cnt,
        topStock: best ? `${best.name} ${best.chg > 0 ? "+" : ""}${best.chg.toFixed(2)}%` : "",
        topColor: best ? (best.chg > 0 ? "up" : best.chg < 0 ? "down" : "flat") : "flat"
      };
    }
  }

  renderIndexCards(result);
}




function isLoggedIn() {
  return !!(valUser && (valUser.token || valUser.phone));
}

function isMember() {
  if (!isLoggedIn()) return false;
  const level = String(valUser.level || "none").toLowerCase();
  return !!(level && level !== "none" && level !== "guest" && level !== "free");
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
  } else if (watchlist.length >= MAX_WATCH) {
    switchStock(code);
  } else {
    watchlist.unshift(code);
    saveWatchlist();
    document.getElementById("codeInput").value = "";
    switchStock(code);
    refreshWatchMeta();
    renderWatchlist();
  }
}

function removeStock(code) {
  if (watchlist.length <= 1) return;
  watchlist = watchlist.filter((c) => c !== code);
  saveWatchlist();
  renderWatchlist();
  if (currentCode === code && watchlist.length) switchStock(watchlist[0]);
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
    borderColor: "#333", rightOffset: 12, barSpacing: 7, minBarSpacing: 2,
    fixLeftEdge: false, fixRightEdge: false,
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
  if (!code) return;
  currentCode = code;
  const status = document.getElementById("status");
  const signalsDiv = document.getElementById("signals");

  status.textContent = "正在加载 " + code + " ...";
  signalsDiv.textContent = "【信号】加载中...";
  if (!candleSeries) return;

  try {
    let data;
    if (isMember()) {
      data = await fetchKlineFromCloud(code, 180);
    } else {
      const freeData = await fetchKlineFree(code, 180);
      const klines = freeData.klines;
      const ma = {};
      MA_PERIODS.forEach(p => { ma[p] = calcMA(klines, p); });
      const boll = calcBOLL(klines, 20, 2);
      const kdj = calcKDJ(klines, 9);
      data = { name: freeData.name || code, klines, indicators: { ma, boll, kdj }, signals: [], signalLocked: true };
    }

    const klines = data.klines;
    const ind = data.indicators;
    const signals = data.signals || [];
    if (!ind) throw new Error("指标数据缺失");

    const last = klines[klines.length - 1];
    const prev = klines[klines.length - 2];
    const chg = (((last.close - prev.close) / prev.close) * 100).toFixed(2);

    candleSeries.setData(klines.map((k) => ({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close })));
    MA_PERIODS.forEach((p) => { if (ind.ma && ind.ma[p]) maSeries[p].setData(cleanSeries(ind.ma[p])); });

    if (ind.boll) {
      bollMid.setData(cleanSeries(ind.boll.mid));
      bollUp.setData(cleanSeries(ind.boll.up));
      bollLow.setData(cleanSeries(ind.boll.low));
    }

    volumeSeries.setData(klines.map((k) => ({
      time: k.time, value: k.volume,
      color: k.close >= k.open ? "rgba(239,83,80,0.6)" : "rgba(38,166,154,0.6)",
    })));

    kSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.k));
    dSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.d));
    jSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.j));

    const changeVal = parseFloat(chg);
    const changeClass = changeVal > 0 ? "up" : changeVal < 0 ? "down" : "flat";
    const changeText = (changeVal > 0 ? "+" : "") + changeVal.toFixed(2) + "%";
    const heroHtml = [
      '<div class="hero-stock-name">' + (data.name || code) + '</div>',
      '<div class="hero-price-row">',
      '<span class="hero-price ' + changeClass + '">' + last.close + '</span>',
      '<span class="hero-chg ' + changeClass + '">' + changeText + '</span>',
      '</div>'
    ].join("");
    status.innerHTML = heroHtml;

    if (data.signalLocked) {
      if (!isLoggedIn()) {
        signalsDiv.textContent = "【信号】会员功能，点击登录 >>";
        signalsDiv.onclick = () => showLogin();
      } else if (!isMember()) {
        signalsDiv.textContent = "【信号】会员功能，点击开通 >>";
        signalsDiv.onclick = () => openPayModal();
      } else {
        signalsDiv.textContent = "【信号】会员专享，请刷新重试";
        signalsDiv.onclick = null;
      }
    } else if (signals.length) {
      signalsDiv.textContent = "【信号】" + signals.join(" | ");
      signalsDiv.onclick = null;
    } else {
      signalsDiv.textContent = "【信号】暂无明显信号";
      signalsDiv.onclick = null;
    }

    requestAnimationFrame(() => {
      alignAllTimeScales();
      setTimeout(alignAllTimeScales, 50);
    });
    resizeCharts();
  } catch (err) {
    status.textContent = "加载失败：" + err.message;
    signalsDiv.textContent = "【信号】加载失败，请稍后重试";
  }
}

function switchValMarket(m, clear = true) {
  valMarket = m;
  document.querySelectorAll(".market-btn").forEach((b) => b.classList.toggle("active", b.dataset.market === m));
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
  const btnOut = document.getElementById("btnLogout");
  const btnOutVal = document.getElementById("btnLogoutVal");

  if (!isLoggedIn()) {
    if (el) el.textContent = "未登录";
    if (btnOut) btnOut.style.display = "none";
    if (btnOutVal) btnOutVal.style.display = "none";
    return;
  }

  const level = valUser.level || "none";
  const left = valUser.freeQueriesLeft ?? valUser.trialQueriesLeft ?? "-";
  const phone = valUser.phone ? valUser.phone.slice(0, 3) + "****" + valUser.phone.slice(7) : "";
  const memberText = isMember() ? level.toUpperCase() : "未开通";

  if (el) el.textContent = "已登录：" + phone + " | 会员：" + memberText + " | 剩余:" + left;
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

function showLogin() { document.getElementById("login-modal").style.display = "grid"; }
function hideLogin() { document.getElementById("login-modal").style.display = "none"; }

async function sendValSms() {
  const phone = document.getElementById("login-phone").value.trim();
  const msg = document.getElementById("login-msg");
  if (!/^1\d{10}$/.test(phone)) { msg.textContent = "手机号不正确"; return; }
  msg.textContent = "发送中…";
  try {
    const res = await fetch(API_BASE + "/sms/send", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    msg.textContent = data.message || (data.ok ? "已发送" : "失败");
  } catch (e) { msg.textContent = "网络错误"; }
}

async function doValLogin() {
  const phone = document.getElementById("login-phone").value.trim();
  const code = document.getElementById("login-code").value.trim();
  const msg = document.getElementById("login-msg");
  if (!phone || !code) { msg.textContent = "请填手机号和验证码"; return; }
  msg.textContent = "登录中…";
  try {
    const res = await fetch(API_BASE + "/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, code }),
    });
    const data = await res.json();
    if (data.ok && data.user) {
      valUser = data.user;
      localStorage.setItem(SESSION_KEY, JSON.stringify(valUser));
      renderValAccount(); loadWatchlist(); renderWatchlist(); hideLogin();
      msg.textContent = "";
      refreshWatchMeta(); loadData(currentCode);
    } else msg.textContent = data.message || "登录失败";
  } catch (e) { msg.textContent = "网络错误"; }
}

async function doValLookup() {
  const q = document.getElementById("val-query").value.trim();
  const status = document.getElementById("val-status");
  const resultBox = document.getElementById("val-result");
  const paywall = document.getElementById("val-paywall");

  resultBox.style.display = "none";
  paywall.style.display = "none";
  paywall.innerHTML = "";
  if (!q) { status.textContent = "请输入代码或名称"; return; }

  status.textContent = "正在查询…";
  const headers = {};
  if (valUser && valUser.token) headers.Authorization = "Bearer " + valUser.token;

  try {
    const res = await fetch(API_BASE + "/lookup?code=" + encodeURIComponent(q) + "&market=" + valMarket + "&t=" + Date.now(), { headers, cache: "no-store" });
    const data = await res.json();
    if (!data.found) { status.textContent = data.message || "未找到该股票"; return; }

    const item = data.item;
    const code = item["代码"] || item.code || q;

    if (data.trialQueriesLeft != null && valUser) {
      valUser.trialQueriesLeft = data.trialQueriesLeft;
      localStorage.setItem(SESSION_KEY, JSON.stringify(valUser));
      renderValAccount();
    }

    const rRes = await fetch(API_BASE + "/reveal?code=" + encodeURIComponent(code) + "&market=" + valMarket + "&order=MEMBER&phone=" + (valUser ? valUser.phone : "") + "&token=" + (valUser ? valUser.token : "") + "&t=" + Date.now(), { headers, cache: "no-store" });
    const rData = await rRes.json();

    if (rData.ok && rData.item) {
      status.textContent = "";
      renderValResult(rData.item);
      return;
    }

    status.textContent = "";
    paywall.style.display = "block";
    const stockTitle = item["名称"] || item.name || code;
    paywall.innerHTML = [
      '<div style="text-align:center;padding:10px 0;">',
      '<div style="font-size:16px;font-weight:700;color:#fbbf24;margin-bottom:8px;">' + stockTitle + '（' + code + '）</div>',
      '<div style="font-size:13px;color:#ef4444;margin-bottom:12px;line-height:1.5;">完整估值数据仅限会员查看<br>请开通会员后继续查询</div>',
      '<button type="button" class="btn-gold" style="width:100%;" onclick="openPayModal()">立即开通会员</button>',
      '<div style="font-size:12px;color:#8a8f99;margin-top:10px;">开通后不限次数查询 A股 + 美股估值</div>',
      '</div>'
    ].join("");
  } catch (e) {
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
  const cellsHtml = fields.map((k) => {
    const val = item[k] ?? "--";
    return '<div class="val-cell"><div class="k">' + k + '</div><div class="v">' + val + '</div></div>';
  }).join("");
  box.innerHTML = '<div style="font-size:16px;font-weight:700;margin-bottom:10px;color:#fbbf24;">' + name + ' (' + code + ')</div><div class="val-grid">' + cellsHtml + '</div>';
}

window.onload = () => {
  document.getElementById("btnAdd").onclick = onAddClick;
  document.getElementById("btnRefresh").onclick = () => loadData(currentCode);
  document.getElementById("btnLogout").onclick = logout;
  document.getElementById("btnLogoutVal").onclick = logout;
  document.getElementById("btnValLookup").onclick = doValLookup;
  document.getElementById("btnMktCn").onclick = () => switchValMarket("cn");
  document.getElementById("btnMktUs").onclick = () => switchValMarket("us");
  document.getElementById("btnSms").onclick = sendValSms;
  document.getElementById("btnDoLogin").onclick = doValLogin;
  document.getElementById("btnHideLogin").onclick = hideLogin;

  document.getElementById("codeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") onAddClick(); });
  document.getElementById("val-query").addEventListener("keydown", (e) => { if (e.key === "Enter") doValLookup(); });

  restoreValSession();
  loadWatchlist();
  renderWatchlist();
  renderValAccount();
  document.getElementById("val-query").value = currentCode;
  switchValMarket(detectMarket(currentCode), false);

  try {
    initCharts();
  } catch (e) {
    document.getElementById("status").textContent = "图表库加载失败，请刷新页面";
  }

  loadData(currentCode);
  refreshWatchMeta();
  loadIndices();
  setInterval(loadIndices, 30 * 1000);
  loadStats();
};


