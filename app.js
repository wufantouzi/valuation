const API_BASE = "https://" + ["vango-member-hhjebqnncv", "cn-hangzhou", "fcapp", "run"].join(".");

const DEFAULT_QUICK_LIST = ["600600", "000063", "300308", "688981", "CSCO", "AAPL", "00700", "7203"];
const MAX_WATCH = 20;
const SESSION_KEY = "vango-session";


const MA_PERIODS = new Array(5, 10, 30);  // 均线赋值  boll/kdj  24  2    



let chart, volumeChart, kdjChart;
let candleSeries, maSeries = {};
let bollMid, bollUp, bollLow, volumeSeries, kSeries, dSeries, jSeries;
let currentCode = "600600";
let watchlist = [];
let watchMeta = {};
let valMarket = "cn";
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
  (url) => "https://" + ["proxy", "cors", "dev"].join(".") + "/" + url,
  (url) => "https://" + ["api", "allorigins", "win"].join(".") + "/raw?url=" + encodeURIComponent(url),
  (url) => "https://" + ["corsproxy", "io"].join(".") + "/?" + encodeURIComponent(url),
];





async function fetchWithTimeout(url, options = {}, timeout = 3000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(id);
    return res;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

async function fetchWithProxy(url) {
  try {
    const res = await fetchWithTimeout(url, { mode: "cors", cache: "no-store" }, 2500);
    if (res.ok) return res;
  } catch (e) {}
  for (const proxy of CORS_PROXIES) {
    try {
      const res = await fetchWithTimeout(proxy(url), { cache: "no-store" }, 3500);
      if (res.ok) return res;
    } catch (e) {}
  }
  throw new Error("数据源超时");
}








function normalizeTime(t) {
  if (t == null) return "";
  const s = String(t).trim();
  return s.length >= 10 ? s.slice(0, 10).replace(/\//g, "-") : s;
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

function calcBOLL(klines, period = 24, mult = 2) {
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

function calcKDJ(klines, n = 24) {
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









function parseMarketCodeWeb(raw) {
  const str = String(raw || "").trim().toUpperCase();
  if (!str) return null;

  const indexMap = {
    "000001.SH": { market: "CN", aliMarket: "cn", code: "sh000001", aliCode: "000001", isIndex: true },
    "SH000001":  { market: "CN", aliMarket: "cn", code: "sh000001", aliCode: "000001", isIndex: true },
    "000001":    { market: "CN", aliMarket: "cn", code: "sh000001", aliCode: "000001", isIndex: true },
    "399106.SZ": { market: "CN", aliMarket: "cn", code: "sz399106", aliCode: "399106", isIndex: true },
    "SZ399106":  { market: "CN", aliMarket: "cn", code: "sz399106", aliCode: "399106", isIndex: true },
    "399106":    { market: "CN", aliMarket: "cn", code: "sz399106", aliCode: "399106", isIndex: true },
    "399102.SZ": { market: "CN", aliMarket: "cn", code: "sz399102", aliCode: "399102", isIndex: true },
    "SZ399102":  { market: "CN", aliMarket: "cn", code: "sz399102", aliCode: "399102", isIndex: true },
    "399102":    { market: "CN", aliMarket: "cn", code: "sz399102", aliCode: "399102", isIndex: true },
    "000688.SH": { market: "CN", aliMarket: "cn", code: "sh000688", aliCode: "000688", isIndex: true },
    "SH000688":  { market: "CN", aliMarket: "cn", code: "sh000688", aliCode: "000688", isIndex: true },
    "000688":    { market: "CN", aliMarket: "cn", code: "sh000688", aliCode: "000688", isIndex: true },
    "HSI":       { market: "HK", aliMarket: "hk", code: "hkHSI", aliCode: "HSI", isIndex: true },
    "HSTECH":    { market: "HK", aliMarket: "hk", code: "hkHSTECH", aliCode: "HSTECH", isIndex: true },
    "HSTECH.HK": { market: "HK", aliMarket: "hk", code: "hkHSTECH", aliCode: "HSTECH", isIndex: true },
    "IXIC":      { market: "US", aliMarket: "us", code: "^IXIC", aliCode: "^IXIC", isIndex: true },
    "^IXIC":     { market: "US", aliMarket: "us", code: "^IXIC", aliCode: "^IXIC", isIndex: true },
    "SPX":       { market: "US", aliMarket: "us", code: "^GSPC", aliCode: "^GSPC", isIndex: true },
    "^GSPC":     { market: "US", aliMarket: "us", code: "^GSPC", aliCode: "^GSPC", isIndex: true },
    "DJI":       { market: "US", aliMarket: "us", code: "^DJI", aliCode: "^DJI", isIndex: true },
    "^DJI":      { market: "US", aliMarket: "us", code: "^DJI", aliCode: "^DJI", isIndex: true },
    "N225":      { market: "JP", aliMarket: "jp", code: "^N225", aliCode: "^N225", isIndex: true },
    "^N225":     { market: "JP", aliMarket: "jp", code: "^N225", aliCode: "^N225", isIndex: true },
    "KS11":      { market: "US", aliMarket: "us", code: "^KS11", aliCode: "^KS11", isIndex: true },
    "^KS11":     { market: "US", aliMarket: "us", code: "^KS11", aliCode: "^KS11", isIndex: true },
    "BTC":       { market: "CRYPTO", aliMarket: "btc", code: "BTC-USD", aliCode: "BTC", isIndex: false },
    "GOLD":      { market: "US", aliMarket: "us", code: "GC=F", aliCode: "GC=F", isIndex: true },
    "OIL":       { market: "US", aliMarket: "us", code: "CL=F", aliCode: "CL=F", isIndex: true }
  };
  if (indexMap[str]) return indexMap[str];

  if (/^(BTC|ETH|SOL|BNB|XRP|DOGE)(-USD|USDT)?$/.test(str)) {
    const base = str.replace(/(-USD|USDT)$/, "");
    return { market: "CRYPTO", aliMarket: "btc", code: base + "-USD", aliCode: base, isIndex: false };
  }
  if (/^\d{4}\.T$/.test(str)) return { market: "JP", aliMarket: "jp", code: str, aliCode: str.replace(".T", ""), isIndex: false };
  if (/^\d{4}$/.test(str)) return { market: "JP", aliMarket: "jp", code: str + ".T", aliCode: str, isIndex: false };
  if (/^\d{6}$/.test(str)) {
    const prefix = str.startsWith("6") || str.startsWith("5") || str.startsWith("9") ? "sh" : "sz";
    return { market: "CN", aliMarket: "cn", code: prefix + str, aliCode: str, isIndex: false };
  }
  if (/^\d{5}$/.test(str)) return { market: "HK", aliMarket: "hk", code: "hk" + str, aliCode: str, isIndex: false };
  return { market: "US", aliMarket: "us", code: str, aliCode: str, isIndex: false };
}

function detectMarket(code) {
  const p = parseMarketCodeWeb(code);
  return p ? p.aliMarket : "us";
}

function normalizeCode(raw) {
  let code = String(raw || "").trim().toUpperCase();
  if (code.startsWith("^") || code.includes("-")) return code;
  if (/^\d{1,6}$/.test(code) && code.length !== 4 && code.length !== 5) code = code.padStart(6, "0");
  return code;
}

async function fetchYahooKline(code, limit = 180) {
  const host = ["query1", "finance", "yahoo", "com"].join(".");
  const url = "https://" + host + "/v8/finance/chart/" + encodeURIComponent(code) + "?range=2y&interval=1d";
  const res = await fetchWithProxy(url);
  const data = await res.json();
  const result = data.chart && data.chart.result && data.chart.result[0];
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
      open: +quote.open[i], high: +quote.high[i], low: +quote.low[i], close: +quote.close[i],
      volume: +quote.volume[i] || 0,
    });
  }
  return { name: meta.shortName || meta.symbol || code, klines: klines.slice(-limit) };
}

async function fetchFreeKlineMultiMarket(parsed, limit = 180) {
  if (parsed.market === "CN" || parsed.market === "HK") {
    const host = ["web", "ifzq", "gtimg", "cn"].join(".");
    const url = "https://" + host + "/appstock/app/fqkline/get?param=" + parsed.code + ",day,,," + limit + ",qfq";
    const res = await fetchWithProxy(url);
    const text = await res.text();
    const match = text.match(/\{[\s\S]*\}/);
    const data = JSON.parse(match ? match[0] : text);
    const key = Object.keys(data.data || {})[0];
    const rows = data.data[key].qfqday || data.data[key].day || [];
    const cnNames = { "00700": "腾讯控股" };
    return {
      name: cnNames[parsed.aliCode] || (data.data[key].qt && data.data[key].qt[key] && data.data[key].qt[key][1]) || parsed.aliCode,
      klines: rows.map(r => ({
        time: normalizeTime(r[0]), open: +r[1], close: +r[2], high: +r[3], low: +r[4], volume: +r[5] || 0
      }))
    };
  }
  const cnNames = { AAPL: "苹果", CSCO: "思科", TSLA: "特斯拉", NVDA: "英伟达", "7203": "丰田", "6758": "索尼" };
  const yData = await fetchYahooKline(parsed.code, limit);
  return { name: cnNames[parsed.aliCode] || yData.name, klines: yData.klines };
}






const GLOBAL_GROUPS = [
  {
    title: "大宗商品",
    list: [
      { name: "BTC", key: "BTC" },
      { name: "黄金", key: "GOLD", yahoo: "GC=F" },
      { name: "原油", key: "OIL", yahoo: "CL=F" },
      { name: "铜", key: "COPPER", yahoo: "HG=F", digits: 4 },
      
     { name: "沪铝", key: "AL0", emFut: "113.alm", digits: 0 },
      { name: "碳酸锂", key: "LC0", emFut: "225.lcm", digits: 0 },
      { name: "工业硅", key: "SI0", emFut: "225.sim", digits: 0 },
      { name: "生猪", key: "LH0", emFut: "114.lhm", digits: 0 }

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
      { name: "通信", key: "CN_TELECOM", isSector: true },
      { name: "元器件", key: "CN_COMP", isSector: true },
      { name: "酒肉食", key: "CN_LIQUOR", isSector: true },
      { name: "医药", key: "CN_PHARMA", isSector: true },
      { name: "汽械", key: "CN_AUTO", isSector: true },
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
  //1.半导体
  CN_SEMI: ["sh688825","sh688188","sh688041","sz002371","sh688012","sh688082","sh688072","sh688120","sh603501","sh603986","sh688008",
            "sh688981","sh688347","sh688249","sh600460","sh688396","sh600584","sz002156","sz002185"],
  
  //3.通信
  CN_TELECOM: ["sh600941","sz000988","sh601728","sh600050","sz000063","sz000938","sh600487","sh600522","sz300308","sz300502","sh603236",
               "sh601869","sz002396","sz300638"],
  //4.元器件
  CN_COMP: ["sh601138","sz002384","sz002475","sz000725","sz000100","sz300433","sz002241","sz002600","sh601231","sz002938","sz000050",
            "sz300866","sz002463","sz300408","sz000021"],
  //5.医药
  CN_PHARMA: [  "sz300760", "sz300015", "sh688271",  "sh600587", "sh688271", "sh603882",  "sh603014",  "sh600196", "sh600486", 
                "sz002588",  "sz000553", "sz000963","sh600276","sz300759", "sz002422","sh600380","sh600267","sz000513","sz000538","sz000999",
                "sh600332","sh600129","sh600085","sh603259","sz300760","sz300122","sz002252","sh600161","sh600998","sh601607","sz000028"],
 
  //6.汽车  工程设备  工业机械  化工机械
  CN_AUTO: ["sz002594", "sh603298","sh601100","sh603298", "sh600031","sh689009",  "sh603129", "sh601966","sh601689", "sh600104","sh601633","sz300750",
           "sh603699", "sz002430",   "sz002353","sh600582", "sh600499","sz002008", "sz000338","sh600741","sh600699","sh600660","sh603049","sh601689","sz002050","sz002920","sh601058"],
  //7.化工
  CN_CHEM: ["sh600309","sh600096","sz000902","sz000792","sz000893","sz002493","sh600346","sz000301","sh600989",
            "sh600426","sh601216","sz002648","sh601233","sh603225","sz000703","sh600315","sh603605","sz300957"],
 //2.酿肉食
  CN_LIQUOR: ["sz000729","sh600519","sz000858","sh600809","sz002304","sz300979", "sh603877","sz002832","sz002612","sz000726","sz002404","sz002714",
              "sz300783","sh600916","sh600612","sh600398","sh600299", "sh600073","sh603345","sz300146","sz002311", "sz300761", "sz300999",  "sz000895",  
              "sh603288", "sh600873",   "sh600887", "sh600597","sz002946", "sh605499",   "sh600600","sh600132","sz000729","sz000869","sh600059"],

  //9、物流运输
  
  CN_PORT_TRANS: ["sh600018","sh601018","sz001872","sh600009","sh600004","sz001965","sh600350","sh601919","sh601872","sh600026","sh601021","sh601111","sh600029"],

  //9.港口  机场  高速公路   航空
  CN_LOGISTICS: ["sh601816","sh601006","sz002352","sz002468","sh601598","sh600233","sz002120"],

  //10.电力
  CN_POWER: ["sh600011","sh600795","sh601991","sh600027","sh600023","sh600642","sh600900","sh600025","sh600886","sh601985","sz003816","sh600905"],

  //11、家电  电器   IT   
  CN_APPL_IT: [  "sz300750", "sz603031","sz000596" ,"sz002334","sz002074",  "sz600885", "sh600580", "sh688819", "sz300207", "sh600406",  "sh600875","sh600268",   
                 "sz000333","sz300124","sz002414", "sh603556","sh603100", "sh688808","sh603416", "sh600690","sz000651","sz000921","sh600839",
                 "sh601138","sz000938","sz000977","sh603019","sz002415","sz002236","sh600100","sz000034", "sh688775", "sz301666", "sz000066","sz002180"],

  //12、证券 保险  银行  有色   钢铁
  CN_FIN_MINING: ["sh601318","sh601319","sh601169","sh601069","sh601229","sh601288","sz000001","sh601998","sh600030","sh601688","sh601211","sh601881",
                  "sz000776","sz000792","sh603799","sh601899","sh600362","sh601600","sh603993","sz000630","sh600019","sz002460","sz000709","sh600932",,"sz000960"]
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
    // 拉取最近2根日K线（UTC 0点切日）
    const res = await fetch("https://" + h + "/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=2", { cache: "no-store" });
    const data = await res.json();
    const prevClose = parseFloat(data[0][4]); // 昨日收盘价
    const lastPrice = parseFloat(data[1][4]); // 今日最新价
    return { price: lastPrice, chg: ((lastPrice - prevClose) / prevClose) * 100 };
  } catch (e) { return null; }
}






async function fetchEastmoneyFutures(secids) {
  const map = {};
  if (!secids.length) return map;
  try {
    const h = ["push2", "eastmoney", "com"].join(".");
    const url = "https://" + h + "/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f13,f14,f2,f3&secids=" + secids.join(",");
    const res = await fetchWithTimeout(url, { mode: "cors", cache: "no-store" }, 3000);
    const data = await res.json();
    const list = (data && data.data && data.data.diff) || [];
    list.forEach(item => {
      const key = item.f13 + "." + item.f12;
      const price = parseFloat(item.f2);
      const chg = parseFloat(item.f3);
      if (!isNaN(price) && price > 0) {
        map[key] = { price, chg: isNaN(chg) ? 0 : chg };
      }
    });
  } catch (e) {}
  return map;
}



async function fetchUSIndex(symbol) {
  try {
    const h = ["query1", "finance", "yahoo", "com"].join(".");
    const url = "https://" + h + "/v8/finance/chart/" + encodeURIComponent(symbol) + "?range=5d&interval=1d";
    const res = await fetchWithProxy(url);
    const data = await res.json();
    const result = data.chart.result[0];
    const meta = result.meta;
    const price = meta.regularMarketPrice;

    const timestamps = result.timestamp || [];
    const closes = (result.indicators && result.indicators.quote && result.indicators.quote[0] && result.indicators.quote[0].close) || [];
    
    // 过滤出有效交易日（日期 + 收盘价）
    const validDays = [];
    for (let i = 0; i < timestamps.length; i++) {
      if (closes[i] != null && !isNaN(closes[i])) {
        const dayStr = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
        validDays.push({ day: dayStr, close: closes[i] });
      }
    }

    let prev = meta.regularMarketPreviousClose || meta.previousClose;
    if (validDays.length >= 2) {
      const lastDay = validDays[validDays.length - 1];
      const marketDay = meta.regularMarketTime
        ? new Date(meta.regularMarketTime * 1000).toISOString().slice(0, 10)
        : lastDay.day;

      // 如果最后一根 K 线的日期就是当前最新行情日期，昨收价就是倒数第二根；否则就是最后一根
      prev = (lastDay.day === marketDay)
        ? validDays[validDays.length - 2].close
        : lastDay.close;
    }

    if (!prev) prev = meta.chartPreviousClose || price;
    return { price, chg: ((price - prev) / prev) * 100 };
  } catch (e) { return null; }
}











async function fetchTencentBatch(codes) {
  const map = {};
  const batchSize = 55;
  const h = ["qt", "gtimg", "cn"].join(".");
  const decoder = new TextDecoder("gbk");
  const tasks = [];
  for (let i = 0; i < codes.length; i += batchSize) {
    const chunk = codes.slice(i, i + batchSize);
    const url = "https://" + h + "/q=" + chunk.join(",");
    tasks.push((async () => {
      try {
        let buf;
        try {
          const r = await fetchWithTimeout(url, { mode: "cors", cache: "no-store" }, 3000);
          buf = await r.arrayBuffer();
        } catch (err) {
          const r2 = await fetchWithProxy(url);
          buf = await r2.arrayBuffer();
        }
        const text = decoder.decode(buf);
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

window._latestTxMap = {};
window._latestYahooMap = {};

function closeSectorModal() {
  const m = document.getElementById("sectorModal");
  if (m) m.style.display = "none";
}

function openSectorDetail(secKey, secName) {
  const modal = document.getElementById("sectorModal");
  const titleEl = document.getElementById("sectorModalTitle");
  const listEl = document.getElementById("sectorModalList");
  if (!modal || !listEl) return;

  titleEl.textContent = secName + " · 成分股表现";
  modal.style.display = "flex";

  const rows = [];
  if (CN_BASKETS[secKey]) {
    CN_BASKETS[secKey].forEach(rawCode => {
      const q = window._latestTxMap["s_" + rawCode];
      const pureCode = rawCode.replace(/^(sh|sz)/i, "");
      if (q && !isNaN(q.chg)) {
        rows.push({
          name: q.name || pureCode,
          code: pureCode,
          price: Number(q.price).toFixed(2),
          rawPct: q.chg
        });
      }
    });
  } else {
    const syms = secKey === "EU_AVG7"
      ? ["^FTSE","^GDAXI","^FCHI","FTSEMIB.MI","^IBEX","^AEX","^SSMI"]
      : (GLOBAL_BASKETS[secKey] || []);
    syms.forEach(sym => {
      const q = window._latestYahooMap[sym];
      if (q && !isNaN(q.chg)) {
        rows.push({
          name: YAHOO_NAME_MAP[sym] || sym,
          code: sym,
          price: Number(q.price).toFixed(2),
          rawPct: q.chg
        });
      }
    });
  }

  if (!rows.length) {
    listEl.innerHTML = '<div style="text-align:center;color:#8a8f99;padding:30px 0;font-size:13px;">数据加载中，请稍候再点开...</div>';
    return;
  }

  rows.sort((a, b) => b.rawPct - a.rawPct);
  listEl.innerHTML = rows.map(r => {
    const color = r.rawPct > 0 ? "#ef5350" : r.rawPct < 0 ? "#26a69a" : "#9ca3af";
    const pctText = (r.rawPct > 0 ? "+" : "") + r.rawPct.toFixed(2) + "%";
    const line = [];
    line.push(`<div onclick="closeSectorModal();switchStock('${r.code}');if(typeof switchAppTab==='function')switchAppTab('chart');" `);
    line.push('style="display:grid;grid-template-columns:1fr 74px 74px;align-items:center;padding:10px 8px;border-bottom:1px solid #1e2433;cursor:pointer;">');
    line.push(`<div><div style="font-size:13px;font-weight:700;color:#fff;">${r.name}</div><div style="font-size:11px;color:#8a8f99;">${r.code}</div></div>`);
    line.push(`<div style="text-align:right;font-size:13px;font-weight:700;color:#e5e7eb;">${r.price}</div>`);
    line.push(`<div style="text-align:right;font-size:13px;font-weight:700;color:${color};">${pctText}</div>`);
    line.push('</div>');
    return line.join("");
  }).join("");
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
      let clickAttr = "";
      if (item.isSector) {
        clickAttr = `onclick="openSectorDetail('${item.key}','${item.name}')"`;
      } else if (item.kline) {
        clickAttr = `onclick="switchStock('${item.kline}');if(typeof switchAppTab==='function')switchAppTab('chart');"`;
      }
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













let lastIndicesLoadTime = 0;

async function loadIndices(force = false) {
  const grid = document.getElementById("idxGrid");
  if (grid && !grid.innerHTML.trim()) renderIndexCards({});
  if (!force && Date.now() - lastIndicesLoadTime <  120000) return;   // 把缓存冷却时间从 1 分钟延长到 2 分钟
  lastIndicesLoadTime = Date.now();

  const allTxCodes = new Set();
  GLOBAL_GROUPS.forEach(g => g.list.forEach(i => { if (i.tx) allTxCodes.add(i.tx); }));
  Object.values(CN_BASKETS).flat().forEach(c => allTxCodes.add("s_" + c));

  const result = {};
  const yahooQuoteMap = {};

  const flushRender = () => {
    GLOBAL_GROUPS.forEach(g => g.list.forEach(item => {
      if (item.yahoo && yahooQuoteMap[item.yahoo]) result[item.key] = yahooQuoteMap[item.yahoo];
    }));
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
  };

  // 1. 先拉取国内 A股指数 + A股12大核心产业 + BTC，0.3秒立刻上屏
      const [btc, txMap, futMap] = await Promise.all([
    fetchBTC(),
    fetchTencentBatch([...allTxCodes]),
    fetchEastmoneyFutures(["113.alm", "225.lcm", "225.sim", "114.lhm"])
  ]);

  window._latestTxMap = txMap;

  if (btc) result.BTC = btc;
  GLOBAL_GROUPS.forEach(g => g.list.forEach(item => {
    if (item.tx && txMap[item.tx]) result[item.key] = txMap[item.tx];
    if (item.emFut && futMap[item.emFut]) result[item.key] = futMap[item.emFut];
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
  renderIndexCards(result);

  // 2. 再分批拉取海外 Yahoo 标的，每批完成立刻刷新一次界面
  const allYahooSyms = new Set();
  GLOBAL_GROUPS.forEach(g => g.list.forEach(i => { if (i.yahoo) allYahooSyms.add(i.yahoo); }));
  Object.values(GLOBAL_BASKETS).flat().forEach(s => allYahooSyms.add(s));
  const yahooList = [...allYahooSyms];

  for (let i = 0; i < yahooList.length; i += 10) {
    const batch = yahooList.slice(i, i + 10);
    await Promise.all(batch.map(async sym => {
      const res = await fetchUSIndex(sym);
      if (res) yahooQuoteMap[sym] = res;
      window._latestYahooMap = yahooQuoteMap;
      
    }));
    flushRender();
  }
}







function isLoggedIn() {
  return !!(valUser && (valUser.token || valUser.phone));
}

function isMember() {
  if (!isLoggedIn()) return false;
  const level = String(valUser.level || "none").toLowerCase();
  return !!(level && level !== "none" && level !== "guest" && level !== "free");
}

function loadWatchlist() {
  try {
    const saved = localStorage.getItem("stock_watchlist");
    watchlist = saved ? JSON.parse(saved) : [...DEFAULT_QUICK_LIST];
  } catch (e) {
    watchlist = [...DEFAULT_QUICK_LIST];
  }
  if (watchlist.length > MAX_WATCH) {
    watchlist = watchlist.slice(0, MAX_WATCH);
    saveWatchlist();
  }
  if (!watchlist.length) {
    watchlist = [...DEFAULT_QUICK_LIST];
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
    rm.onclick = (e) => { e.stopPropagation(); removeStock(code); };
    div.appendChild(cEl); div.appendChild(nEl); div.appendChild(pEl); div.appendChild(rm);
    div.onclick = (e) => { if (e.target !== rm) switchStock(code); };
    container.appendChild(div);
  });
}

async function refreshWatchMeta() {
  const tasks = watchlist.map(async (code) => {
    try {
      const parsed = parseMarketCodeWeb(code);
      if (!parsed) return;
      const data = await fetchFreeKlineMultiMarket(parsed, 5);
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
  if (!watchlist.includes(code) && watchlist.length < MAX_WATCH) {
    watchlist.unshift(code);
    saveWatchlist();
    refreshWatchMeta();
    renderWatchlist();
  }
  document.getElementById("codeInput").value = "";
  switchStock(code);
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
  const timeScaleCommon = { borderColor: "#333", rightOffset: 12, barSpacing: 7, minBarSpacing: 2, fixLeftEdge: false, fixRightEdge: false };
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

  

  const maColors = new Array("#f5c542", "#2196f3", "#ab47bc");
  MA_PERIODS.forEach((p, i) => {
    maSeries[p] = chart.addLineSeries({ color: maColors[i % 3], lineWidth: 1, title: "M" + (i + 1), lastValueVisible: true, priceLineVisible: false });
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
  } catch (e) { syncing = false; }
}



async function loadData(code) {
  const raw = String(code || currentCode || "600600").trim();
  const parsed = parseMarketCodeWeb(raw);
  if (!parsed) return;
  currentCode = raw.toUpperCase();

  const status = document.getElementById("status");
  const signalsDiv = document.getElementById("signals");
  status.textContent = "正在加载 " + currentCode + " ...";
  signalsDiv.textContent = "【信号】加载中...";
  if (!candleSeries) return;

  try {
    let data = null;
    if (isMember() && !parsed.isIndex) {
      const url = API_BASE + "/kline?code=" + encodeURIComponent(parsed.aliCode) + "&market=" + parsed.aliMarket + "&period=day&limit=180&t=" + Date.now();
      const res = await fetch(url, { headers: { Authorization: "Bearer " + valUser.token }, cache: "no-store" });
      const aliRes = await res.json();
      if (aliRes && aliRes.ok && aliRes.klines && aliRes.klines.length >= 20) {
        const klines = aliRes.klines.map(k => ({
          time: normalizeTime(k.time || k.date),
          open: +k.open, high: +k.high, low: +k.low, close: +k.close,
          volume: +(k.volume || k.vol || 0)
        }));
        const ma = {};
        MA_PERIODS.forEach(p => { ma[p] = calcMA(klines, p); });
        data = {
          name: aliRes.name || parsed.aliCode,
          klines,
          indicators: aliRes.indicators || { ma, boll: calcBOLL(klines, 24, 2), kdj: calcKDJ(klines, 24) },
          signals: Array.isArray(aliRes.signals) ? aliRes.signals : [],
          signalLocked: !!aliRes.signalLocked
        };
      }
    }

    if (!data) {
      const freeData = await fetchFreeKlineMultiMarket(parsed, 180);
      const klines = freeData.klines;
      const ma = {};
      MA_PERIODS.forEach(p => { ma[p] = calcMA(klines, p); });
      data = {
        name: freeData.name,
        klines,
        indicators: { ma, boll: calcBOLL(klines, 24, 2), kdj: calcKDJ(klines, 24) },
        signals: [],
        signalLocked: true
      };
    }

    const klines = data.klines;
    const ind = data.indicators;
    const last = klines[klines.length - 1];
    const prev = klines.length > 1 ? klines[klines.length - 2] : last;
    const chg = prev.close ? (((last.close - prev.close) / prev.close) * 100).toFixed(2) : "0.00";

    candleSeries.setData(klines.map(k => ({ time: k.time, open: k.open, high: k.high, low: k.low, close: k.close })));


        const maKeyList = ["m1", "m2", "m3"];
     MA_PERIODS.forEach((p, idx) => {
      if (!ind.ma || !maSeries[p]) return;
      const mKey = maKeyList[idx];
      const rawMa = ind.ma[mKey] || ind.ma[mKey.toUpperCase()] || ind.ma[p] || ind.ma[String(p)] || ind.ma["ma" + p];
      if (rawMa) maSeries[p].setData(cleanSeries(rawMa));
     });




    
    if (ind.boll) {
      bollMid.setData(cleanSeries(ind.boll.mid));
      bollUp.setData(cleanSeries(ind.boll.up));
      bollLow.setData(cleanSeries(ind.boll.low));
    }
    volumeSeries.setData(klines.map(k => ({
      time: k.time, value: k.volume,
      color: k.close >= k.open ? "rgba(239,83,80,0.6)" : "rgba(38,166,154,0.6)"
    })));
    kSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.k));
    dSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.d));
    jSeries.setData(alignSeriesToKlines(klines, ind.kdj && ind.kdj.j));

    const changeVal = parseFloat(chg);
    const changeClass = changeVal > 0 ? "up" : changeVal < 0 ? "down" : "flat";
    const changeText = (changeVal > 0 ? "+" : "") + changeVal.toFixed(2) + "%";
    const heroLines = [];
    heroLines.push('<div class="hero-stock-name">' + data.name + ' <span style="font-size:12px;color:#8a8f99;font-weight:500;">' + currentCode + '</span></div>');
    heroLines.push('<div class="hero-price-row">');
    heroLines.push('<span class="hero-price ' + changeClass + '">' + Number(last.close).toFixed(2) + '</span>');
    heroLines.push('<span class="hero-chg ' + changeClass + '">' + changeText + '</span>');
    heroLines.push('</div>');
    status.innerHTML = heroLines.join("");

    if (parsed.isIndex) {
      signalsDiv.textContent = "【信号】当前为大盘指数日K走势";
      signalsDiv.onclick = null;
    } else if (data.signalLocked) {
      if (!isLoggedIn()) {
        signalsDiv.textContent = "【信号】会员功能，点此处登录 >>";
        signalsDiv.onclick = () => showLogin();
      } else if (!isMember()) {
        signalsDiv.textContent = "【信号】会员功能，点此处开通 >>";
        signalsDiv.onclick = () => openPayModal();
      } else {
        signalsDiv.textContent = "【信号】暂无明显信号";
        signalsDiv.onclick = null;
      }
    } else if (data.signals && data.signals.length > 0) {
      signalsDiv.textContent = "【信号】" + data.signals.join(" | ");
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
  document.querySelectorAll(".market-btn").forEach(b => b.classList.toggle("active", b.dataset.market === m));
  const input = document.getElementById("val-query");
  if (!input) return;
  if (m === "us") input.placeholder = "美股如 AAPL";
  else if (m === "hk") input.placeholder = "港股如 00700";
  else input.placeholder = "A股如 600600";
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
  } catch (e) { valUser = null; }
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
  const modal = document.getElementById("logoutModal");
  if (modal) {
    modal.style.display = "flex";
    return;
  }
  if (window.confirm("是否确定退出登录？")) {
    confirmDoLogout();
  }
}

function closeLogoutModal() {
  const modal = document.getElementById("logoutModal");
  if (modal) modal.style.display = "none";
}

function confirmDoLogout() {
  closeLogoutModal();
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
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone })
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
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, code, smsCode: code })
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

  const parsed = parseMarketCodeWeb(q);
  const queryCode = parsed ? parsed.aliCode : q;
  const queryMkt = parsed ? parsed.aliMarket : valMarket;

  status.textContent = "正在查询…";
  const headers = {};
  if (valUser && valUser.token) headers.Authorization = "Bearer " + valUser.token;

  try {
    const res = await fetch(API_BASE + "/lookup?code=" + encodeURIComponent(queryCode) + "&market=" + queryMkt + "&t=" + Date.now(), { headers, cache: "no-store" });
    const data = await res.json();
    if (!data.found) { status.textContent = data.message || "未找到该股票"; return; }

    const item = data.item;
    const code = item["代码"] || item.code || queryCode;

    if (data.trialQueriesLeft != null && valUser) {
      valUser.trialQueriesLeft = data.trialQueriesLeft;
      localStorage.setItem(SESSION_KEY, JSON.stringify(valUser));
      renderValAccount();
    }

    const rRes = await fetch(API_BASE + "/reveal?code=" + encodeURIComponent(code) + "&market=" + queryMkt + "&order=MEMBER&phone=" + (valUser ? valUser.phone : "") + "&token=" + (valUser ? valUser.token : "") + "&t=" + Date.now(), { headers, cache: "no-store" });
    const rData = await rRes.json();

    if (rData.ok && rData.item) {
      status.textContent = "";
      renderValResult(rData.item);
      return;
    }

    status.textContent = "";
    paywall.style.display = "block";
    const stockTitle = item["名称"] || item.name || code;
    const lines = [];
    lines.push('<div style="text-align:center;padding:10px 0;">');
    lines.push('<div style="font-size:16px;font-weight:700;color:#fbbf24;margin-bottom:8px;">' + stockTitle + '（' + code + '）</div>');
    lines.push('<div style="font-size:13px;color:#ef4444;margin-bottom:12px;line-height:1.5;">完整估值数据仅限会员查看<br>请开通会员后继续查询</div>');
    
    lines.push('<button type="button" class="btn-gold" style="width:62%;margin:0 auto;" onclick="openPayModal()">立即开通会员</button>');

    lines.push('<div style="font-size:12px;color:#8a8f99;margin-top:10px;">开通后不限次数查询 A股 + 美股估值</div>');
    lines.push('</div>');
    paywall.innerHTML = lines.join("");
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
  const skipKeys = ["代码", "名称", "name", "code", "id", "ok", "found"];
  const fields = Object.keys(item).filter(k => !skipKeys.includes(k));
  const cells = [];
  fields.forEach(k => {
    const val = item[k] != null ? item[k] : "--";
    cells.push('<div class="val-cell"><div class="k">' + k + '</div><div class="v">' + val + '</div></div>');
  });
  box.innerHTML = '<div style="font-size:16px;font-weight:700;margin-bottom:10px;color:#fbbf24;">' + name + ' (' + code + ')</div><div class="val-grid">' + cells.join("") + '</div>';
}

window.onload = () => {
  if (!localStorage.getItem("stock_watchlist")) {
    localStorage.setItem("stock_watchlist", JSON.stringify(DEFAULT_QUICK_LIST));
  }
  document.getElementById("btnAdd").onclick = onAddClick;
  document.getElementById("btnRefresh").onclick = () => loadData(currentCode);
  document.getElementById("btnLogout").onclick = logout;
  document.getElementById("btnLogoutVal").onclick = logout;
  document.getElementById("btnValLookup").onclick = doValLookup;
  
 document.getElementById("btnMktCn").onclick = () => switchValMarket("cn");
 document.getElementById("btnMktUs").onclick = () => switchValMarket("us");
 document.getElementById("btnMktHk").onclick = () => switchValMarket("hk");
  
  document.getElementById("btnSms").onclick = sendValSms;
  document.getElementById("btnDoLogin").onclick = doValLogin;
  document.getElementById("btnHideLogin").onclick = hideLogin;

  document.getElementById("codeInput").addEventListener("keydown", e => { if (e.key === "Enter") onAddClick(); });
  document.getElementById("val-query").addEventListener("keydown", e => { if (e.key === "Enter") doValLookup(); });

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
  
  // loadIndices();
  // setInterval(loadIndices, 30 * 1000)   <--- 就是这一行（30 * 1000 代表 30 秒）
  
  loadStats();
};



// ==========================================
// 7x24 六源财经快讯模块（含欧美及全球2000强企业）
// ==========================================
const NewsModule = {
  inited: false,
  loading: false,
  keyword: '',
  activeTag: 'all',
  tabs: [
    { id: 'all', name: '全部' },
    { id: 'macro', name: '宏观' },
    { id: 'industry', name: '行业' },
    { id: 'cn', name: 'A股' },
    { id: 'us', name: '欧美' },
    { id: 'futures', name: '期货' },
    { id: 'intl', name: '国际' }
  ],
  newsList: [],

  init() {
    this.renderTabs();
    if (!this.inited) {
      this.inited = true;
      this.fetchNews(true);
    }
  },

  renderTabs() {
    const el = document.getElementById('newsTabs');
    if (!el) return;
    el.innerHTML = this.tabs.map(t =>
      `<div class="news-tab ${this.activeTag === t.id ? 'active' : ''}" onclick="NewsModule.selectTab('${t.id}')">${t.name}</div>`
    ).join('');
  },

  selectTab(id) {
    this.activeTag = id;
    this.renderTabs();
    this.applyFilter();
  },

  onKeywordInput(val) {
    this.keyword = val || '';
    this.applyFilter();
  },

  clearKeyword() {
    this.keyword = '';
    const inp = document.getElementById('newsKeyword');
    if (inp) inp.value = '';
    this.applyFilter();
  },

  cleanHtml(str = '') {
    return String(str)
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
  },

  formatTitleAndBody(title, body) {
    title = this.cleanHtml(title || '');
    body = this.cleanHtml(body || '');
    if (!title && !body) return '';
    if (!title) return body;
    if (!body || body === title) return title;
    return title + ' ' + body;
  },

  isFundOrEtf(text) {
    const t = (text || '').toLowerCase();
    return /基金|etf|lof|货币基金|债券基金|指数基金|公募|私募基金|etf基金/.test(t) && !/股票|a股|上市公司|板块/.test(t);
  },

  
 

    matchCnStock(text) {
    if (this.isFundOrEtf(text)) return false;
    return /(\(\d{6}(\.[A-Z]{2})?\)|（\d{6}(\.[A-Z]{2})?）|公告称|A股|沪指|深成指|创业板|科创板|北交所|上交所|深交所|中证|上市公司|业绩预增|业绩预告|业绩快报|营收同比|净利润同比|股份回购|增持|减持|立案调查|警示函|监管函|问询函|停牌|复牌|并购重组|定增|分红派息|板块|涨停|跌停|跳水|拉升|领涨|跟跌)/.test(text);
  },

  matchMacro(text) {
    if (this.matchCnStock(text)) return false;
    return /(GDP|CPI|PPI|PMI|社融|M2|统计局|央行|人民银行|工信部|商务部|财政部|证监会|海关总署|海关|发改委|国务院|国资委|金融监管总局|国防部|自然资源部|国土资源|外汇局|国家外汇管理局|货币政策|LPR|降准|逆回购|财政赤字|专项债)/.test(text);
  },

  matchIndustry(text) {
    if (this.matchCnStock(text)) return false;
    if (/(公告|公司|股份|控股子公司|净利润|归母|董事会|股东)/.test(text)) return false;
    return /(同比增长|环比增长|同比下降|环比下降|装机量|出货量|产销量|产量|销量|产能|进出口额|顺差|逆差|库存|渗透率|市占率|景气度|零售额|发电量|用电量|吞吐量|客运量|货运量|价格指数|行业数据|产能利用率)/.test(text);
  },

  matchUsAndGlobalCorp(text) {
    if (this.isFundOrEtf(text)) return false;
    return /(\([A-Z]{2,5}\)|（[A-Z]{2,5}）|美股|欧股|纳斯达克|标普500|道琼斯|纽交所|欧交所|伦敦证交所|法兰克福|SEC|美国证监会|英伟达|NVIDIA|苹果|Apple|微软|Microsoft|谷歌|Google|Alphabet|特斯拉|Tesla|亚马逊|Amazon|Meta|博通|Broadcom|AMD|英特尔|Intel|高通|Qualcomm|美光|Micron|甲骨文|Oracle|奈飞|Netflix|NFLX|礼来|伯克希尔|摩根大通|高盛|摩根士丹利|花旗|美银|富国银行|贝莱德|黑石|Visa|万事达|Mastercard|PayPal|Salesforce|Adobe|思科|Cisco|IBM|埃森哲|Accenture|沃尔玛|Walmart|好市多|Costco|家得宝|耐克|Nike|宝洁|Procter|PG|可口可乐|Coca-Cola|KO|百事|Pepsi|PEP|麦当劳|McDonald|MCD|星巴克|Starbucks|SBUX|联合健康|UnitedHealth|UNH|强生|Johnson|JNJ|辉瑞|Pfizer|PFE|默沙东|Merck|艾伯维|AbbVie|安进|Amgen|吉利德|卡特彼勒|Caterpillar|CAT|波音|Boeing|BA|洛克希德|Lockheed|LMT|通用电气|GE|霍尼韦尔|Honeywell|3M|福特|Ford|通用汽车|GM|埃克森美孚|Exxon|雪佛龙|Chevron|诺和诺德|阿斯麦|ASML|LVMH|开云集团|Kering|爱马仕|Hermes|欧莱雅|L'Oreal|雀巢|Nestle|联合利华|Unilever|达能|Danone|喜力|Heineken|百威|AB InBev|西门子|Siemens|SAP|施耐德|Schneider|ABB|飞利浦|Philips|爱立信|Ericsson|诺基亚|Nokia|空客|Airbus|大众汽车|宝马|BMW|奔驰|Mercedes|法拉利|Ferrari|Stellantis|壳牌|Shell|BP|道达尔|TotalEnergies|赛诺菲|Sanofi|罗氏|Roche|诺华|Novartis|阿斯利康|AstraZeneca|葛兰素史克|GSK|安联|Allianz|瑞银|UBS|汇丰|HSBC|巴克莱|Barclays|力拓|Rio Tinto|必和必拓|BHP|嘉能可|Glencore|丰田|Toyota|本田|日产|索尼|Sony|任天堂|软银|SoftBank|东京电子|信越化学|基恩士|Keyence|发那科|Fanuc|村田制作所|TDK|大金工业|小松|日立|松下|佳能|富士胶片|武田制药|迅销|优衣库|三菱商事|三井物产|伊藤忠|三星|Samsung|SK海力士|现代汽车|起亚|LG新能源|台积电)/.test(text);
  },

  matchFutures(text) {
    return /(BTC|比特币|原油|WTI|布伦特|SC原油|黄金|沪金|COMEX黄金|伦敦金|沪铝|伦铝|电解铝|铜|沪铜|伦铜|LME铜|棉花|郑棉|生猪|碳酸锂|锡|沪锡|伦锡|PTA|天然气|铁矿|铁矿石|工业硅|橡胶|天然橡胶)/.test(text);
  },

  matchIntlGov(text) {
    return /(美联储|FOMC|鲍威尔|美国政府|白宫|美国总统|特朗普|拜登|美国国会|美商务部|美国商务部|美财政部|美国财政部|美国劳工部|美国劳工统计局|美国贸易代表|欧盟委员会|欧洲央行|欧央行|拉加德|德国政府|德国央行|法国政府|法国总统|法国央行|英国政府|英国首相|英国央行|日本政府|日本首相|日本央行|植田和男|日本财务省|日本经产省|日本总务省|日本统计局|韩国政府|韩国总统|韩国央行|韩国企划财政部|韩国产业通商资源部|韩国统计厅|韩国关税厅|G7|IMF|世界银行)/.test(text);
  },

  classifyItem(content) {
    const t = content || '';
    if (this.matchCnStock(t)) return { catId: 'cn', catName: 'A股' };
    if (this.matchMacro(t)) return { catId: 'macro', catName: '宏观' };
    if (this.matchIndustry(t)) return { catId: 'industry', catName: '行业' };
    if (this.matchUsAndGlobalCorp(t)) return { catId: 'us', catName: '欧美' };
    if (this.matchFutures(t)) return { catId: 'futures', catName: '期货' };
    if (this.matchIntlGov(t)) return { catId: 'intl', catName: '国际' };
    return { catId: 'other', catName: '其他' };
  },


    async fetchSina(pageSize = 40) {
    try {
      const host = ["zhibo", "sina", "com", "cn"].join(".");
      const url = "https://" + host + "/api/zhibo/feed?page=1&page_size=" + pageSize + "&zhibo_id=152&tag_id=0&dire=f&dpc=1";
      const res = await fetchWithProxy(url);
      const data = await res.json();
      const list = (data && data.result && data.result.data && data.result.data.feed && data.result.data.feed.list) || [];
      return list.map(item => {
        const content = this.formatTitleAndBody(item.rich_text || item.title, item.rich_text);
        if (!content || this.isFundOrEtf(content)) return null;
        const cls = this.classifyItem(content);
        const ts = item.create_time ? item.create_time * 1000 : Date.now();
        const d = new Date(ts);
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        return { ts, timeStr, content, isImportant: !!item.is_important, sourceName: '新浪财经', catId: cls.catId, catName: cls.catName };
      }).filter(Boolean);
    } catch (e) { return []; }
  },

  async fetchEastmoney(pageSize = 40) {

    const columns = new Array(101, 102, 103, 105);

    const results = [];
    const host = ["np-listapi", "eastmoney", "com"].join(".");
    await Promise.all(columns.map(async (col) => {
      try {
        const url = "https://" + host + "/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=" + col + "&sortEnd=&pageSize=" + pageSize + "&req_trace=" + Date.now();
        const res = await fetchWithProxy(url);
        const data = await res.json();
        const list = (data && data.data && data.data.fastNewsList) || [];
        list.forEach(item => {
          const content = this.formatTitleAndBody(item.title, item.summary);
          if (!content || this.isFundOrEtf(content)) return;
          const isMarkedImportant = Number(item.titleColor) > 0 || Number(item.isImportant) === 1 || col === 101;
          const cls = this.classifyItem(content);
          if (isMarkedImportant || cls.catId !== 'other') {
            const fullTime = String(item.showTime || item.realTime || '');
            const ts = fullTime ? new Date(fullTime.replace(/-/g, '/')).getTime() : Date.now();
            const timeStr = fullTime.length >= 16 ? fullTime.slice(11, 16) : fullTime;
            results.push({ ts: isNaN(ts) ? Date.now() : ts, timeStr, content, isImportant: isMarkedImportant, sourceName: '东方财富', catId: cls.catId, catName: cls.catName });
          }
        });
      } catch (e) {}
    }));
    return results;
  },

  async fetchJin10() {
    try {
      const host = ["flash-api", "jin10", "com"].join(".");
      const url = "https://" + host + "/get_flash_list?channel=-8200&vip=1&max_id=&t=" + Date.now();
      const res = await fetchWithProxy(url);
      const data = await res.json();
      const list = (data && data.data) || [];
      return list.map(item => {
        const dTitle = (item.data && item.data.title) || item.title;
        const dContent = (item.data && item.data.content) || item.content;
        const content = this.formatTitleAndBody(dTitle, dContent);
        if (!content || this.isFundOrEtf(content)) return null;
        const cls = this.classifyItem(content);
        const ts = item.time ? new Date(item.time.replace(/-/g, '/')).getTime() : Date.now();
        const d = new Date(ts);
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        return { ts, timeStr, content, isImportant: item.important === 1, sourceName: '金十数据', catId: cls.catId, catName: cls.catName };
      }).filter(Boolean);
    } catch (e) { return []; }
  },

  async fetchWallstreetcn(pageSize = 40) {
    try {
      const host = ["api-one-wscn", "awtmt", "com"].join(".");
      const url = "https://" + host + "/apiv1/content/lives?channel=global-channel&limit=" + pageSize;
      const res = await fetchWithProxy(url);
      const data = await res.json();
      const list = (data && data.data && data.data.items) || [];
      return list.map(item => {
        const content = this.formatTitleAndBody(item.title, item.content_text || item.content);
        if (!content || this.isFundOrEtf(content)) return null;
        const cls = this.classifyItem(content);
        const ts = (item.display_time || Date.now() / 1000) * 1000;
        const d = new Date(ts);
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        return { ts, timeStr, content, isImportant: item.score >= 2 || item.is_important, sourceName: '华尔街见闻', catId: cls.catId, catName: cls.catName };
      }).filter(Boolean);
    } catch (e) { return []; }
  },


  

  async fetchYahooGlobalCorps() {
    try {
      const symbols = "NVDA,AAPL,MSFT,GOOGL,AMZN,META,TSLA,ASML,NVO,MC.PA,SAP,7203.T,8035.T,6758.T,005930.KS,000660.KS";
      const host = ["feeds", "finance", "yahoo", "com"].join(".");
      const url = "https://" + host + "/rss/2.0/headline?s=" + symbols + "&region=US&lang=en-US";
      const res = await fetchWithProxy(url);
      const xmlText = await res.text();
      const doc = new DOMParser().parseFromString(xmlText, "text/xml");
      const items = Array.from(doc.querySelectorAll("item")).slice(0, 25);
      return items.map(node => {
        const title = (node.querySelector("title") && node.querySelector("title").textContent) || "";
        const pubDate = (node.querySelector("pubDate") && node.querySelector("pubDate").textContent) || "";
        const content = this.cleanHtml(title);
        if (!content) return null;
        const ts = pubDate ? new Date(pubDate).getTime() : Date.now();
        const d = new Date(isNaN(ts) ? Date.now() : ts);
        const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        return { ts: isNaN(ts) ? Date.now() : ts, timeStr, content, isImportant: false, sourceName: 'Yahoo全球', catId: 'us', catName: '欧美' };
      }).filter(Boolean);
    } catch (e) { return []; }
  },

   async fetchNews(force = false) {
    if (this.loading) return;
    this.loading = true;
    const container = document.getElementById('newsListContainer');
    if (container && !this.newsList.length) {
      container.innerHTML = '<div style="text-align:center;color:#8a8f99;padding:30px 0;font-size:13px;">正在同步财经快讯...</div>';
    }

    this.newsList = [];
    const pad2 = n => String(n).padStart(2, '0');

    const tasks = [
      this.fetchSina(35),
      this.fetchEastmoney(35),
      this.fetchJin10(),
      this.fetchWallstreetcn(35),
     
      this.fetchYahooGlobalCorps()
    ];

     
    let finished = 0;
    tasks.forEach(p => {
      p.then(items => {
        if (items && items.length) {
          this.newsList = this.newsList.concat(items);
          this.applyFilter();
          const now = new Date();
          const timeEl = document.getElementById('newsUpdateTime');
          if (timeEl) timeEl.textContent = `更新于 ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
        }
      }).finally(() => {
        finished++;
        if (finished === tasks.length) {
          this.loading = false;
          if (!this.newsList.length && container) {
            container.innerHTML = '<div style="text-align:center;color:#ef5350;padding:30px 0;font-size:13px;">加载超时，请点击右上角刷新重试</div>';
          }
        }
      });
    });
  },





  
  applyFilter() {
    const container = document.getElementById('newsListContainer');
    if (!container) return;

    const kw = String(this.keyword || '').trim().toLowerCase();
    let list = this.newsList || [];

 
        // 严格精选：只保留命中六大核心分类的快讯，剔除“其他”杂项
    list = list.filter(item => item.catId && item.catId !== 'other');

    if (this.activeTag !== 'all') {
      list = list.filter(item => item.catId === this.activeTag);
    } 
    if (kw) {
      list = list.filter(item => (item.content || '').toLowerCase().includes(kw));
    }

    const seen = new Set();
    const unique = [];
    for (const item of list) {
      const clean = (item.content || '')
        .replace(/\s+/g, '')
        .replace(/[，。！？；：、“”‘’（）()【】\[\]《》<>·~～\-—_]/g, '')
        .toLowerCase();
      const fp = clean.slice(0, 120);
      const finalFp = fp.length < 30 ? clean : fp;
      if (seen.has(finalFp)) continue;
      seen.add(finalFp);
      unique.push(item);
    }

    unique.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const display = unique.slice(0, 150);

    if (!display.length) {
      container.innerHTML = '<div style="text-align:center;color:#8a8f99;padding:30px 0;font-size:13px;">暂无匹配的快讯内容</div>';
      return;
    }

    container.innerHTML = display.map(item =>
      `<div class="news-item">
        <div class="news-meta">
          <span>${item.timeStr}</span>
          <span class="news-tag">${item.catName}</span>
          <span>${item.sourceName}</span>
        </div>
        <div class="news-content ${item.isImportant ? 'important' : ''}">${item.content}</div>
      </div>`
    ).join('');
  }
};



