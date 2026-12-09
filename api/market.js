async function safeFetch(url, opts = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Vercel Serverless Function:
// 1. 美股指數 / 期貨 / 台積電ADR 迷你走勢圖 + 個股/大盤區間報酬
// 2. ?historySymbol=2330 -> 單檔近1年日線
// 3. ?batchHistory=1&symbols=...&compare=0050 -> 多檔近3年真實日收盤與含息還原(adjclose)序列
const YF_BASE = 'https://query1.finance.yahoo.com/v8/finance/chart/';

const MARKET_CARDS = {
  indices: [
    { symbol: '^DJI', name: '道瓊指數' },
    { symbol: '^GSPC', name: 'S&P500' },
    { symbol: '^IXIC', name: '那斯達克' },
    { symbol: '^SOX', name: '費城半導體' }
  ],
  futures: [
    { symbol: 'YM=F', name: '小道瓊' },
    { symbol: 'ES=F', name: '小S&P500' },
    { symbol: 'NQ=F', name: '小那斯達克' }
  ],
  macro: [
    { symbol: 'TSM', name: '台積電 ADR' },
    { symbol: '^VIX', name: 'VIX 恐慌 (升偏空)' },
    { symbol: 'TWD=X', name: '美元／台幣' },
    { symbol: '^TNX', name: '美債10年% (升偏空)' }
  ],
  intl: [
    { symbol: '000001.SS', name: '上海綜合', flag: '🇨🇳' },
    { symbol: '^HSI', name: '恆生指數', flag: '🇭🇰' },
    { symbol: '399106.SZ', name: '深圳綜合', flag: '🇨🇳' },
    { symbol: '^N225', name: '日本日經225', flag: '🇯🇵' },
    { symbol: '^KS11', name: '韓股綜合', flag: '🇰🇷' },
    { symbol: '^GDAXI', name: '德國 DAX', flag: '🇩🇪' },
    { symbol: '^FCHI', name: '法國 CAC', flag: '🇫🇷' }
  ]
};

function parseTwIntradaySeries(symbol, name, yfResult, misItem) {
  const meta = yfResult?.meta || {};
  const ts = yfResult?.timestamp || [];
  const closes = yfResult?.indicators?.quote?.[0]?.close || [];
  let prevClose = Number(meta.chartPreviousClose || meta.previousClose || 0);
  const points = [];
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (typeof c !== 'number' || Number.isNaN(c) || c <= 0) continue;
    const d = new Date(ts[i] * 1000 + 8 * 3600 * 1000);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const tStr = `${hh}:${mm}`;
    if (tStr >= '09:00' && tStr <= '13:35') {
      points.push({ t: tStr, p: Number(c.toFixed(2)) });
    }
  }
  let price = points.length > 0 ? points[points.length - 1].p : (Number(meta.regularMarketPrice || 0) || 0);
  let openP = 0, highP = 0, lowP = 0;
  if (misItem) {
    const numOf = v => Number(String(v || '').replace(/,/g, '').trim());
    const misP = numOf(misItem.z);
    const misPrev = numOf(misItem.y);
    const misO = numOf(misItem.o);
    const misH = numOf(misItem.h);
    const misL = numOf(misItem.l);
    if (!Number.isNaN(misPrev) && misPrev > 0) prevClose = misPrev;
    if (!Number.isNaN(misO) && misO > 0) openP = Number(misO.toFixed(2));
    if (!Number.isNaN(misH) && misH > 0) highP = Number(misH.toFixed(2));
    if (!Number.isNaN(misL) && misL > 0) lowP = Number(misL.toFixed(2));
    if (!Number.isNaN(misP) && misP > 0) {
      price = Number(misP.toFixed(2));
      const nowT = new Date(Date.now() + 8 * 3600 * 1000);
      const curHHMM = `${String(nowT.getUTCHours()).padStart(2, '0')}:${String(nowT.getUTCMinutes()).padStart(2, '0')}`;
      const plotT = (curHHMM >= '09:00' && curHHMM <= '13:35') ? curHHMM : '13:30';
      if (points.length === 0) {
        if (openP > 0) points.push({ t: '09:00', p: openP });
        else if (prevClose > 0) points.push({ t: '09:00', p: Number(prevClose.toFixed(2)) });
      }
      if (points.length === 0 || plotT > points[points.length - 1].t) {
        points.push({ t: plotT, p: price });
      } else {
        points[points.length - 1].p = price;
      }
    }
  }
  if (!(prevClose > 0) && points.length > 0) prevClose = points[0].p;
  const change = prevClose > 0 ? price - prevClose : 0;
  const pct = prevClose > 0 ? (change / prevClose) * 100 : 0;
  return {
    symbol,
    name,
    price: Number(price.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    open: openP || null,
    high: highP || null,
    low: lowP || null,
    change: Number(change.toFixed(2)),
    pct: Number(pct.toFixed(2)),
    points
  };
}

async function fetchTwIntradayBundle(taifexCard) {
  const [twiiRes, twoiiRes, misRes] = await Promise.all([
    fetchChart('^TWII', '1d', '1m').catch(() => null).then(r => r || fetchChart('^TWII', '1d', '5m').catch(() => null)),
    fetchChart('^TWOII', '1d', '5m').catch(() => null).then(r => r || fetchChart('^TWO', '1d', '5m').catch(() => null)),
    safeFetch('https://mis.twse.com.tw/stock/api/getStockInfo.jsp?json=1&delay=0&ex_ch=tse_t00.tw|otc_o00.tw&_=' + Date.now(), {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
    }, 6000).then(r => (r.ok ? r.json() : null)).catch(() => null)
  ]);
  const misMap = {};
  if (misRes && Array.isArray(misRes.msgArray)) {
    for (const it of misRes.msgArray) {
      if (it && it.c) misMap[String(it.c).trim()] = it;
    }
  }
  const twii = parseTwIntradaySeries('^TWII', '加權指數', twiiRes, misMap['t00']);
  const twoii = parseTwIntradaySeries('^TWOII', '櫃買指數', twoiiRes, misMap['o00']);
  const txf = taifexCard || { symbol: 'TXF', name: '台股期貨', price: 0, prevClose: 0, change: 0, pct: 0, points: [], sparkline: [] };
  return { twii, twoii, txf };
}

async function fetchTwseSectorHeatmap() {
  const TARGET_SECTORS = [
    '半導體類指數', '電腦及週邊設備類指數', '電子零組件類指數', '光電類指數',
    '通信網路類指數', '金融保險類指數', '航運類指數', '鋼鐵類指數',
    '生技醫療類指數', '電機機械類指數', '塑膠類指數', '水泥類指數'
  ];
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  for (let offset = 0; offset < 7; offset++) {
    const d = new Date(now.getTime() - offset * 86400000);
    const day = d.getUTCDay();
    if (day === 0 || day === 6) continue;
    const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
    try {
      const url = offset === 0
        ? 'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=IND'
        : `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&type=IND&date=${ymd}`;
      const r = await safeFetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
      });
      if (!r.ok) continue;
      const json = await r.json();
      if (json?.stat && json.stat !== 'OK') continue;
      const tables = Array.isArray(json?.tables) ? json.tables : [];
      const rows = [];
      for (const tb of tables) {
        if (!Array.isArray(tb.data)) continue;
        for (const row of tb.data) {
          const rawName = String(row[0] || '').trim();
          if (!TARGET_SECTORS.includes(rawName)) continue;
          const close = Number(String(row[1] || '').replace(/,/g, '').trim()) || 0;
          const signStr = String(row[2] || '');
          const pctAbs = Math.abs(Number(String(row[4] || '').replace(/,/g, '').trim()) || 0);
          const pct = signStr.includes('-') ? -pctAbs : pctAbs;
          rows.push({
            name: rawName.replace('類指數', '').replace('及週邊設備', '週邊'),
            close: Number(close.toFixed(2)),
            pct: Number(pct.toFixed(2))
          });
        }
      }
      if (rows.length > 0) {
        const dataDate = String(json?.date || ymd);
        return { sectors: rows, dataDate };
      }
    } catch (_) {}
  }
  return { sectors: [], dataDate: '' };
}


async function fetchTaifexCard(preferredType = 'auto') {
  const quoteUrl = 'https://mis.taifex.com.tw/futures/api/getQuoteList';
  const chartUrl = 'https://mis.taifex.com.tw/futures/api/getChartData1Min';
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0',
    'Origin': 'https://mis.taifex.com.tw',
    'Referer': 'https://mis.taifex.com.tw/futures/'
  };

  let order = ['1', '0'];
  if (preferredType === '0') order = ['0', '1'];
  else if (preferredType === '1') order = ['1', '0'];
  else {
    const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
    const twDay = taipeiNow.getUTCDay();
    const twMins = taipeiNow.getUTCHours() * 60 + taipeiNow.getUTCMinutes();
    const isDaySession = twDay >= 1 && twDay <= 5 && twMins >= 525 && twMins <= 825;
    order = isDaySession ? ['0', '1'] : ['1', '0'];
  }
  for (const marketType of order) {
    try {
      const r = await safeFetch(quoteUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          MarketType: marketType,
          SymbolType: 'F',
          KindID: '1',
          CID: 'TXF',
          ExpireMonth: '',
          RowSize: '全部',
          PageNo: '',
          SortColumn: '',
          AscDesc: 'A'
        })
      });
      if (!r.ok) continue;
      const json = await r.json();
      const list = json?.RtData?.QuoteList || [];
      // 挑選近月台指期合約（排除現貨 TXF-S 及價差單 "/"）
      const near = list.find(q =>
        q.SymbolID &&
        !String(q.SymbolID).includes('/') &&
        !String(q.SymbolID).endsWith('-S') &&
        Number(q.CLastPrice) > 0
      );
      if (!near) continue;

      const price = Number(near.CLastPrice) || 0;
      const prevClose = Number(near.CRefPrice) || price;
      const change = Number(near.CDiff) || (price - prevClose);
      const pct = Number(near.CDiffRate) || (prevClose > 0 ? (change / prevClose) * 100 : 0);

      let sparkline = [];
      let points = [];
      try {
        const cr = await safeFetch(chartUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ SymbolID: near.SymbolID })
        });
        if (cr.ok) {
          const cjson = await cr.json();
          const pts = cjson?.RtData?.QuoteList || cjson?.RtData?.ChartData || [];
          if (Array.isArray(pts) && pts.length > 1) {
            const parsedPts = [];
            for (const pt of pts) {
              const rawT = Array.isArray(pt) ? String(pt[0] || '') : String(pt.CTime || pt.Time || '');
              const val = Number(Array.isArray(pt) ? pt[1] : (pt.CLastPrice || pt.Price || pt.Close));
              if (!Number.isNaN(val) && val > 0) {
                const digits = rawT.replace(/\D/g, '');
                const tFmt = digits.length >= 4 ? `${digits.slice(0, 2)}:${digits.slice(2, 4)}` : '';
                parsedPts.push({ t: tFmt, p: Number(val.toFixed(0)) });
              }
            }
            points = parsedPts.filter((_, i) => i % 3 === 0 || i === parsedPts.length - 1);
            const rawPrices = parsedPts.map(x => x.p);
            if (rawPrices.length > 36) {
              const step = rawPrices.length / 36;
              for (let i = 0; i < 36; i++) sparkline.push(rawPrices[Math.floor(i * step)]);
              sparkline[sparkline.length - 1] = price;
            } else {
              sparkline = rawPrices;
            }
          }
        }
      } catch (_) {}

      // 不再硬湊 5 點假 M 字線，若拿不到真實分鐘線則留空讓前端顯示精緻震幅位置條
      const txfOpen = Number(near.COpenPrice) || prevClose;
      const txfHigh = Number(near.CHighPrice) || Math.max(txfOpen, price);
      const txfLow = Number(near.CLowPrice) || Math.min(txfOpen, price);
      const taipeiNowStatus = new Date(Date.now() + 8 * 3600 * 1000);
      const twDayS = taipeiNowStatus.getUTCDay();
      const twMinsS = taipeiNowStatus.getUTCHours() * 60 + taipeiNowStatus.getUTCMinutes();
      const isLiveNow = marketType === '0'
        ? (twDayS >= 1 && twDayS <= 5 && twMinsS >= 525 && twMinsS <= 825)
        : ((twDayS >= 1 && twDayS <= 5 && twMinsS >= 900) || (twDayS >= 2 && twDayS <= 6 && twMinsS <= 300));
      const rawTimeDigits = String(near.CTime || '').replace(/\D/g, '');
      const quoteTime = rawTimeDigits.length >= 4 ? `${rawTimeDigits.slice(0, 2)}:${rawTimeDigits.slice(2, 4)}` : '';
      return {
        symbol: near.SymbolID,
        name: marketType === '1' ? '台指期電子盤(夜)' : '台指期(日盤)',
        price: Number(price.toFixed(0)),
        prevClose: Number(prevClose.toFixed(0)),
        open: Number(txfOpen.toFixed(0)),
        high: Number(txfHigh.toFixed(0)),
        low: Number(txfLow.toFixed(0)),
        change: Number(change.toFixed(0)),
        pct: Number(pct.toFixed(2)),
        sessionStatus: isLiveNow ? '交易中' : '已收盤',
        quoteTime,
        sparkline,
        points
      };
    } catch (_) {}
  }
  return null;
}

async function fetchChart(symbol, range = '1d', interval = '15m') {
  const url = range === 'max_daily'
    ? `${YF_BASE}${encodeURIComponent(symbol)}?period1=${Math.floor(new Date('2004-01-01T00:00:00Z').getTime() / 1000)}&period2=${Math.floor(Date.now() / 1000) + 86400}&interval=1d`
    : `${YF_BASE}${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const res = await safeFetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  });
  if (!res.ok) return null;
  const json = await res.json();
  return json?.chart?.result?.[0] || null;
}

async function fetchTwHistory(sym, range = '3y') {
  const yf = /^\d/.test(sym) ? `${sym}.TW` : sym;
  let r = await fetchChart(yf, range, '1d').catch(() => null);
  if (!r && yf.endsWith('.TW')) {
    r = await fetchChart(yf.replace('.TW', '.TWO'), range, '1d').catch(() => null);
  }
  return r;
}


function rocSlashToIso(raw) {
  const m = String(raw || '').trim().match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  return `${Number(m[1]) + 1911}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
}

async function fetchTpexCurrentMonth(sym) {
  if (!/^\d/.test(sym)) return [];
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  const yyyy = taipeiNow.getUTCFullYear();
  const mm = String(taipeiNow.getUTCMonth() + 1).padStart(2, '0');
  const url = `https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=${encodeURIComponent(sym)}&date=${yyyy}/${mm}/01&response=json`;
  try {
    const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 6000);
    if (!r.ok) return [];
    const json = await r.json();
    const rows = Array.isArray(json?.tables?.[0]?.data) ? json.tables[0].data : (Array.isArray(json?.aaData) ? json.aaData : []);
    const parseN = v => Number(String(v || '').replace(/,/g, '').trim());
    const out = [];
    for (const row of rows) {
      const date = rocSlashToIso(row[0]);
      const close = parseN(row[6]);
      if (date && !Number.isNaN(close) && close > 0) {
        const openRaw = parseN(row[3]);
        const highRaw = parseN(row[4]);
        const lowRaw = parseN(row[5]);
        const volRaw = parseN(row[1]);
        const open = !Number.isNaN(openRaw) && openRaw > 0 ? openRaw : close;
        const high = !Number.isNaN(highRaw) && highRaw > 0 ? highRaw : Math.max(open, close);
        const low = !Number.isNaN(lowRaw) && lowRaw > 0 ? lowRaw : Math.min(open, close);
        out.push({
          date,
          open: Number(open.toFixed(2)),
          high: Number(high.toFixed(2)),
          low: Number(low.toFixed(2)),
          close: Number(close.toFixed(2)),
          adjclose: Number(close.toFixed(2)),
          volume: !Number.isNaN(volRaw) && volRaw >= 0 ? Math.round(volRaw * 1000) : 0
        });
      }
    }
    return out;
  } catch (_) {
    return [];
  }
}

async function fetchTwseCurrentMonth(sym) {
  if (!/^\d/.test(sym)) return [];
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  const ym01 = `${taipeiNow.getUTCFullYear()}${String(taipeiNow.getUTCMonth() + 1).padStart(2, '0')}01`;
  const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?response=json&date=${ym01}&stockNo=${encodeURIComponent(sym)}`;
  try {
    const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
    if (!r.ok) return [];
    const json = await r.json();
    if (!json || json.stat !== 'OK' || !Array.isArray(json.data)) return [];
    const fields = json.fields || [];
    const idxVol = fields.findIndex(f => f.includes('成交股數'));
    const idxOpen = fields.findIndex(f => f.includes('開盤價'));
    const idxHigh = fields.findIndex(f => f.includes('最高價'));
    const idxLow = fields.findIndex(f => f.includes('最低價'));
    const idxClose = fields.findIndex(f => f.includes('收盤價'));
    const parseN = v => Number(String(v || '').replace(/,/g, '').trim());
    const out = [];
    for (const row of json.data) {
      const date = rocSlashToIso(row[0]);
      const close = parseN(row[idxClose >= 0 ? idxClose : 6]);
      if (date && !Number.isNaN(close) && close > 0) {
        const openRaw = parseN(row[idxOpen >= 0 ? idxOpen : 3]);
        const highRaw = parseN(row[idxHigh >= 0 ? idxHigh : 4]);
        const lowRaw = parseN(row[idxLow >= 0 ? idxLow : 5]);
        const volRaw = parseN(row[idxVol >= 0 ? idxVol : 1]);
        const open = !Number.isNaN(openRaw) && openRaw > 0 ? openRaw : close;
        const high = !Number.isNaN(highRaw) && highRaw > 0 ? highRaw : Math.max(open, close);
        const low = !Number.isNaN(lowRaw) && lowRaw > 0 ? lowRaw : Math.min(open, close);
        out.push({
          date,
          open: Number(open.toFixed(2)),
          high: Number(high.toFixed(2)),
          low: Number(low.toFixed(2)),
          close: Number(close.toFixed(2)),
          adjclose: Number(close.toFixed(2)),
          volume: !Number.isNaN(volRaw) && volRaw >= 0 ? Math.round(volRaw) : 0
        });
      }
    }
    if (out.length > 0) return out;
    return await fetchTpexCurrentMonth(sym);
  } catch (_) {
    return await fetchTpexCurrentMonth(sym);
  }
}

function mergeTwseMonthIntoSeries(yfSeries, twseMonth) {
  if (!twseMonth || twseMonth.length === 0) return yfSeries;
  const byDate = {};
  for (const pt of yfSeries) byDate[pt.date] = pt;
  for (const pt of twseMonth) {
    if (byDate[pt.date]) {
      const oldClose = byDate[pt.date].close;
      const oldAdj = byDate[pt.date].adjclose || oldClose;
      const adjRatio = (oldClose > 0 && oldAdj > 0) ? (oldAdj / oldClose) : 1;
      byDate[pt.date] = {
        ...byDate[pt.date],
        open: pt.open || byDate[pt.date].open || pt.close,
        high: pt.high || byDate[pt.date].high || pt.close,
        low: pt.low || byDate[pt.date].low || pt.close,
        close: pt.close,
        adjclose: Number((pt.close * adjRatio).toFixed(4)),
        volume: pt.volume > 0 ? pt.volume : (byDate[pt.date].volume || 0)
      };
    } else {
      byDate[pt.date] = pt;
    }
  }
  return Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date));
}

function extractDailySeries(result) {
  const ts = result?.timestamp || [];
  const q = result?.indicators?.quote?.[0] || {};
  const opens = q.open || [];
  const highs = q.high || [];
  const lows = q.low || [];
  const closes = q.close || [];
  const volumes = q.volume || [];
  const adj = result?.indicators?.adjclose?.[0]?.adjclose || closes;
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (typeof c === 'number' && !Number.isNaN(c) && c > 0) {
      const o = typeof opens[i] === 'number' && !Number.isNaN(opens[i]) && opens[i] > 0 ? opens[i] : c;
      const h = typeof highs[i] === 'number' && !Number.isNaN(highs[i]) && highs[i] > 0 ? highs[i] : Math.max(o, c);
      const l = typeof lows[i] === 'number' && !Number.isNaN(lows[i]) && lows[i] > 0 ? lows[i] : Math.min(o, c);
      const v = typeof volumes[i] === 'number' && !Number.isNaN(volumes[i]) && volumes[i] >= 0 ? volumes[i] : 0;
      const a = typeof adj[i] === 'number' && !Number.isNaN(adj[i]) && adj[i] > 0 ? adj[i] : c;
      // Convert UTC timestamp to Taipei local date (UTC+8)
      const d = new Date(ts[i] * 1000 + 8 * 3600 * 1000);
      out.push({
        date: d.toISOString().slice(0, 10),
        open: Number(o.toFixed(2)),
        high: Number(h.toFixed(2)),
        low: Number(l.toFixed(2)),
        close: Number(c.toFixed(2)),
        adjclose: Number(a.toFixed(4)),
        volume: Math.round(v)
      });
    }
  }
  return out;
}

function parseIntradayCard(metaItem, result, isProgressive = false) {
  const meta = result?.meta || {};
  const ts = result?.timestamp || [];
  const rawCloses = result?.indicators?.quote?.[0]?.close || [];
  let pairs = [];
  for (let i = 0; i < rawCloses.length; i++) {
    const v = rawCloses[i];
    if (typeof v === 'number' && !Number.isNaN(v)) {
      pairs.push({ t: Number(ts[i] || 0), v: Number(v.toFixed(2)) });
    }
  }

  const price = meta.regularMarketPrice || (pairs.length ? pairs[pairs.length - 1].v : 0) || 0;
  const prevClose = meta.chartPreviousClose || meta.previousClose || (pairs.length ? pairs[0].v : price) || price;
  const change = price - prevClose;
  const pct = prevClose > 0 ? (change / prevClose) * 100 : 0;

  let sparkline = [];
  let sparklineX = null;

  const regStart = Number(meta.currentTradingPeriod?.regular?.start || 0);
  const regEnd = Number(meta.currentTradingPeriod?.regular?.end || 0);
  if (isProgressive && regStart > 0 && regEnd > regStart && pairs.length > 0) {
    const inSession = pairs.filter(p => p.t >= regStart && p.t <= regEnd);
    const usePairs = inSession.length >= 2 ? inSession : pairs;
    const maxPts = 96;
    let sampled = usePairs;
    if (usePairs.length > maxPts) {
      sampled = [];
      const step = (usePairs.length - 1) / (maxPts - 1);
      for (let i = 0; i < maxPts; i++) {
        sampled.push(usePairs[Math.round(i * step)]);
      }
    }
    sparkline = sampled.map(p => p.v);
    sparklineX = sampled.map(p => {
      const ratio = (p.t - regStart) / (regEnd - regStart);
      return Number(Math.max(0, Math.min(1, ratio)).toFixed(4));
    });
  } else {
    sparkline = pairs.slice(-72).map(p => p.v);
  }

  const out = {
    symbol: metaItem.symbol,
    name: metaItem.name,
    price: Number(price.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    change: Number(change.toFixed(2)),
    pct: Number(pct.toFixed(2)),
    sparkline
  };
  if (sparklineX) out.sparklineX = sparklineX;
  return out;
}

function computePerfFromHistory(result) {
  const pairs = extractDailySeries(result);
  if (pairs.length < 2) return null;
  const last = pairs[pairs.length - 1].close;
  const calcPct = idx => {
    const base = pairs[Math.max(0, idx)]?.close;
    return base > 0 ? Number((((last - base) / base) * 100).toFixed(2)) : 0;
  };
  const yrStart = `${new Date().getFullYear()}-01-01`;
  const ytdRow = pairs.find(p => p.date >= yrStart) || pairs[0];
  const ytd = ytdRow.close > 0 ? Number((((last - ytdRow.close) / ytdRow.close) * 100).toFixed(2)) : 0;
  return {
    d1: calcPct(pairs.length - 2),
    d5: calcPct(pairs.length - 6),
    d20: calcPct(pairs.length - 21),
    ytd
  };
}


function extractDualDailySeries(result) {
  if (!result) return [];
  const timestamps = result.timestamp || [];
  const rawCloses = result.indicators?.quote?.[0]?.close || [];
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose || rawCloses;
  const byDate = new Map();
  for (let i = 0; i < timestamps.length; i++) {
    const c = rawCloses[i];
    const ac = adjCloses[i];
    const closeVal = c != null ? Number(c) : (ac != null ? Number(ac) : null);
    const adjVal = ac != null ? Number(ac) : closeVal;
    if (closeVal == null || adjVal == null || closeVal <= 0 || adjVal <= 0 || !Number.isFinite(closeVal) || !Number.isFinite(adjVal)) continue;
    const d = new Date(timestamps[i] * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
    byDate.set(d, { date: d, close: Number(closeVal.toFixed(4)), adjclose: Number(adjVal.toFixed(4)) });
  }
  const sorted = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  // 修正 Yahoo Finance adjclose 偶發的除權息/分割異常斷層，避免單日假跳空拉爆波動率
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const rawRet = cur.close / prev.close;
    const adjRet = cur.adjclose / prev.adjclose;
    if (Math.abs(adjRet - 1) > 0.35 && Math.abs(rawRet - 1) <= 0.15) {
      cur.adjclose = Number((prev.adjclose * rawRet).toFixed(4));
    }
  }
  return sorted;
}


async function fetchSingleStockIntraday(sym) {
  const isTwNum = /^\d/.test(sym);
  let yfRes = null;
  if (isTwNum) {
    yfRes = await fetchChart(`${sym}.TW`, '1d', '1m').catch(() => null);
    if (!yfRes) yfRes = await fetchChart(`${sym}.TWO`, '1d', '1m').catch(() => null);
    if (!yfRes) yfRes = await fetchChart(`${sym}.TW`, '1d', '5m').catch(() => null);
    if (!yfRes) yfRes = await fetchChart(`${sym}.TWO`, '1d', '5m').catch(() => null);
  } else {
    yfRes = await fetchChart(sym, '1d', '1m').catch(() => null) || await fetchChart(sym, '1d', '5m').catch(() => null);
  }

  let misItem = null;
  if (isTwNum) {
    try {
      const misUrl = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?json=1&delay=0&ex_ch=tse_${encodeURIComponent(sym)}.tw|otc_${encodeURIComponent(sym)}.tw&_=${Date.now()}`;
      const r = await safeFetch(misUrl, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 5000);
      if (r.ok) {
        const j = await r.json();
        const arr = Array.isArray(j?.msgArray) ? j.msgArray : [];
        misItem = arr.find(x => Number(String(x?.z || '').replace(/,/g, '')) > 0 || Number(String(x?.y || '').replace(/,/g, '')) > 0) || arr[0] || null;
      }
    } catch (_) {}
  }

  const meta = yfRes?.meta || {};
  const ts = yfRes?.timestamp || [];
  const q = yfRes?.indicators?.quote?.[0] || {};
  const closes = q.close || [];
  const vols = q.volume || [];
  let prevClose = Number(meta.chartPreviousClose || meta.previousClose || 0);

  const points = [];
  let cumPV = 0;
  let cumV = 0;
  let cumPSum = 0;
  for (let i = 0; i < ts.length; i++) {
    const c = closes[i];
    if (typeof c !== 'number' || Number.isNaN(c) || c <= 0) continue;
    const d = new Date(ts[i] * 1000 + 8 * 3600 * 1000);
    const tStr = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    if (isTwNum && (tStr < '09:00' || tStr > '13:35')) continue;
    const vRaw = Number(vols[i] || 0);
    const vLots = vRaw > 0 ? Math.round(vRaw / 1000) : 0;
    cumPV += c * (vRaw > 0 ? vRaw : 0);
    cumV += (vRaw > 0 ? vRaw : 0);
    cumPSum += c;
    const avg = cumV > 0 ? (cumPV / cumV) : (cumPSum / (points.length + 1));
    points.push({ t: tStr, p: Number(c.toFixed(2)), avg: Number(avg.toFixed(2)), v: vLots });
  }

  let price = points.length > 0 ? points[points.length - 1].p : (Number(meta.regularMarketPrice || 0) || 0);
  let openP = 0, highP = 0, lowP = 0;
  let stockName = '';
  if (misItem) {
    const numOf = v => Number(String(v || '').replace(/,/g, '').trim());
    stockName = String(misItem.n || '').trim();
    const misP = numOf(misItem.z);
    const misPrev = numOf(misItem.y);
    const misO = numOf(misItem.o);
    const misH = numOf(misItem.h);
    const misL = numOf(misItem.l);
    if (!Number.isNaN(misPrev) && misPrev > 0) prevClose = misPrev;
    if (!Number.isNaN(misO) && misO > 0) openP = Number(misO.toFixed(2));
    if (!Number.isNaN(misH) && misH > 0) highP = Number(misH.toFixed(2));
    if (!Number.isNaN(misL) && misL > 0) lowP = Number(misL.toFixed(2));
    if (!Number.isNaN(misP) && misP > 0) {
      price = Number(misP.toFixed(2));
      const nowT = new Date(Date.now() + 8 * 3600 * 1000);
      const curHHMM = `${String(nowT.getUTCHours()).padStart(2, '0')}:${String(nowT.getUTCMinutes()).padStart(2, '0')}`;
      const plotT = (curHHMM >= '09:00' && curHHMM <= '13:35') ? curHHMM : '13:30';
      if (points.length > 0) {
        if (plotT > points[points.length - 1].t) {
          points.push({ t: plotT, p: price, avg: points[points.length - 1].avg, v: 0 });
        } else {
          points[points.length - 1].p = price;
        }
      }
    }
  }
  if (!(prevClose > 0) && points.length > 0) prevClose = points[0].p;
  if (!(openP > 0) && points.length > 0) openP = points[0].p;
  if (!(highP > 0) && points.length > 0) highP = Math.max(...points.map(x => x.p));
  if (!(lowP > 0) && points.length > 0) lowP = Math.min(...points.map(x => x.p));
  const change = prevClose > 0 ? price - prevClose : 0;
  const pct = prevClose > 0 ? (change / prevClose) * 100 : 0;
  return {
    symbol: sym,
    name: stockName,
    price: Number(price.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    open: Number(openP.toFixed(2)),
    high: Number(highP.toFixed(2)),
    low: Number(lowP.toFixed(2)),
    change: Number(change.toFixed(2)),
    pct: Number(pct.toFixed(2)),
    points
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const intradaySymbol = String(req.query.intradaySymbol || '').trim().toUpperCase();
  const historySymbol = String(req.query.historySymbol || '').trim();
  const batchHistory = String(req.query.batchHistory || '') === '1';
  const compareSym = String(req.query.compare || '0050').trim();
  const rawSymbols = String(req.query.symbols || '')
    .split(',').map(s => s.trim()).filter(s => /^(\^[A-Z0-9._-]{1,12}|[A-Z0-9._-]{1,12})$/i.test(s)).slice(0, 30);

  try {
    if (intradaySymbol) {
      if (!/^[A-Z0-9._-]{2,12}$/i.test(intradaySymbol)) {
        return res.status(400).json({ error: 'Invalid symbol' });
      }
      const intraday = await fetchSingleStockIntraday(intradaySymbol);
      res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
      return res.status(200).json(intraday);
    }

    // 單檔近 3 年日線 + 證交所本益比/殖利率/股價淨值比 + 月營收 YoY
    if (historySymbol) {
      const nowMs = Date.now();
      global.__twseOpenCache = global.__twseOpenCache || { bwTs: 0, bwData: null, revTs: 0, revData: null, finTs: 0, finData: null, bsTs: 0, bsData: null };
      const cache = global.__twseOpenCache;
      const bwPromise = (cache.bwData && nowMs - cache.bwTs < 600000)
        ? Promise.resolve(cache.bwData)
        : safeFetch('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL', {
            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
          }, 8000).then(async resp => {
            if (!resp.ok) return null;
            const j = await resp.json();
            if (Array.isArray(j) && j.length > 0) { cache.bwData = j; cache.bwTs = Date.now(); }
            return j;
          }).catch(() => null);
      const revPromise = (cache.revData && nowMs - cache.revTs < 600000)
        ? Promise.resolve(cache.revData)
        : safeFetch('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', {
            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
          }, 8000).then(async resp => {
            if (!resp.ok) return null;
            const j = await resp.json();
            if (Array.isArray(j) && j.length > 0) { cache.revData = j; cache.revTs = Date.now(); }
            return j;
          }).catch(() => null);
      const isFinTarget = /^\d{4,6}$/.test(historySymbol) && !/^00/.test(historySymbol);
      const finPromise = !isFinTarget
        ? Promise.resolve(null)
        : ((cache.finData && nowMs - cache.finTs < 600000)
          ? Promise.resolve(cache.finData)
          : Promise.all([
              safeFetch('https://openapi.twse.com.tw/v1/opendata/t187ap06_L_ci', { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 6000).then(r => r.ok ? r.json() : []).catch(() => []),
              safeFetch('https://openapi.twse.com.tw/v1/opendata/t187ap06_L_fh', { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 6000).then(r => r.ok ? r.json() : []).catch(() => [])
            ]).then(([ci, fh]) => {
              const merged = [...(Array.isArray(ci) ? ci : []), ...(Array.isArray(fh) ? fh.map(x => ({ ...x, __isFh: true })) : [])];
              if (merged.length > 0) { cache.finData = merged; cache.finTs = Date.now(); }
              return merged;
            }).catch(() => null));
      const bsPromise = !isFinTarget
        ? Promise.resolve(null)
        : ((cache.bsData && nowMs - cache.bsTs < 600000)
          ? Promise.resolve(cache.bsData)
          : safeFetch('https://openapi.twse.com.tw/v1/opendata/t187ap07_L_ci', {
              headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
            }, 6000).then(async resp => {
              if (!resp.ok) return null;
              const j = await resp.json();
              if (Array.isArray(j) && j.length > 0) { cache.bsData = j; cache.bsTs = Date.now(); }
              return j;
            }).catch(() => null));

      const [r, bwRes, revRes, finRes, bsRes] = await Promise.all([
        fetchTwHistory(historySymbol, '3y'),
        bwPromise,
        revPromise,
        finPromise,
        bsPromise
      ]);
      const series = r ? extractDailySeries(r) : [];
      let valuation = null;
      if (Array.isArray(bwRes)) {
        const hit = bwRes.find(row => String(row.Code || '').trim() === historySymbol);
        if (hit) {
          const pe = Number(String(hit.PEratio || '').replace(/,/g, '').trim());
          const pb = Number(String(hit.PBratio || '').replace(/,/g, '').trim());
          const yld = Number(String(hit.DividendYield || '').replace(/,/g, '').trim());
          valuation = {
            pe: !Number.isNaN(pe) && pe > 0 ? pe : null,
            pb: !Number.isNaN(pb) && pb > 0 ? pb : null,
            yield: !Number.isNaN(yld) && yld > 0 ? yld : null
          };
        }
      }
      // 單檔快速備援：若 BWIBBU_ALL 逾時，改抓證交所單股日殖利率與本益比
      if (!valuation && /^\d{4,6}$/.test(historySymbol) && !/^00/.test(historySymbol)) {
        try {
          const singleBw = await safeFetch(
            `https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU?stockNo=${encodeURIComponent(historySymbol)}&response=json`,
            { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } },
            5000
          ).then(resp => (resp.ok ? resp.json() : null)).catch(() => null);
          if (singleBw && singleBw.stat === 'OK' && Array.isArray(singleBw.data) && singleBw.data.length > 0) {
            const lastRow = singleBw.data[singleBw.data.length - 1];
            const fields = singleBw.fields || [];
            const iYld = fields.findIndex(f => f.includes('殖利率'));
            const iPe = fields.findIndex(f => f.includes('本益比'));
            const iPb = fields.findIndex(f => f.includes('股價淨值比'));
            const parseNum = v => { const n = Number(String(v || '').replace(/,/g, '').trim()); return !Number.isNaN(n) && n > 0 ? n : null; };
            valuation = {
              yield: parseNum(lastRow[iYld >= 0 ? iYld : 1]),
              pe: parseNum(lastRow[iPe >= 0 ? iPe : 3]),
              pb: parseNum(lastRow[iPb >= 0 ? iPb : 4])
            };
          }
        } catch (_) {}
      }
      let revenue = null;
      if (Array.isArray(revRes)) {
        const rHit = revRes.find(row => String(row['公司代號'] || '').trim() === historySymbol);
        if (rHit) {
          const monthRevK = Number(String(rHit['營業收入-當月營收'] || '').replace(/,/g, '').trim()) || 0;
          const mom = Number(String(rHit['營業收入-上月比較增減(%)'] || '').replace(/,/g, '').trim());
          const yoy = Number(String(rHit['營業收入-去年同月增減(%)'] || '').replace(/,/g, '').trim());
          const cumYoy = Number(String(rHit['累計營業收入-前期比較增減(%)'] || '').replace(/,/g, '').trim());
          revenue = {
            ym: String(rHit['資料年月'] || '').trim(),
            monthRevYi: Number((monthRevK / 100000).toFixed(2)),
            mom: Number.isNaN(mom) ? null : Number(mom.toFixed(2)),
            yoy: Number.isNaN(yoy) ? null : Number(yoy.toFixed(2)),
            cumYoy: Number.isNaN(cumYoy) ? null : Number(cumYoy.toFixed(2))
          };
        }
      }
      let fundamentals = null;
      const pickByKey = (row, kws) => {
        if (!row) return null;
        for (const kw of kws) {
          const k = Object.keys(row).find(key => key.includes(kw));
          if (k !== undefined && row[k] !== undefined && row[k] !== '') {
            const n = Number(String(row[k]).replace(/,/g, '').trim());
            if (!Number.isNaN(n)) return n;
          }
        }
        return null;
      };
      const finRow = Array.isArray(finRes) ? finRes.find(row => String(row['公司代號'] || '').trim() === historySymbol) : null;
      const bsRow = Array.isArray(bsRes) ? bsRes.find(row => String(row['公司代號'] || '').trim() === historySymbol) : null;
      if (finRow || bsRow) {
        const revAmt = pickByKey(finRow, ['營業收入', '淨收益']);
        const grossAmt = pickByKey(finRow, ['營業毛利']);
        const opAmt = pickByKey(finRow, ['營業利益']);
        const netAmt = pickByKey(finRow, ['本期淨利', '稅後淨利', '歸屬於母公司業主']);
        const nonOpAmt = pickByKey(finRow, ['營業外收入及支出']);
        const epsVal = pickByKey(finRow, ['基本每股盈餘']);
        const assets = pickByKey(bsRow, ['資產總計', '資產總額']);
        const liab = pickByKey(bsRow, ['負債總計', '負債總額']);
        const equity = pickByKey(bsRow, ['權益總計', '權益總額']);
        const yr = String((finRow || bsRow)['年度'] || '').trim();
        const qtr = String((finRow || bsRow)['季別'] || '').trim();
        const qNum = Number(qtr) || 4;
        const grossMargin = (revAmt && revAmt > 0 && grossAmt !== null) ? Number(((grossAmt / revAmt) * 100).toFixed(1)) : null;
        const opMargin = (revAmt && revAmt > 0 && opAmt !== null) ? Number(((opAmt / revAmt) * 100).toFixed(1)) : null;
        const netMargin = (revAmt && revAmt > 0 && netAmt !== null) ? Number(((netAmt / revAmt) * 100).toFixed(1)) : null;
        const nonOpRatio = (netAmt && Math.abs(netAmt) > 0 && nonOpAmt !== null) ? Number(((Math.abs(nonOpAmt) / Math.abs(netAmt)) * 100).toFixed(1)) : null;
        const debtRatio = (assets && assets > 0 && liab !== null) ? Number(((liab / assets) * 100).toFixed(1)) : null;
        const roeEst = (equity && equity > 0 && netAmt !== null) ? Number((((netAmt * (4 / Math.max(1, Math.min(4, qNum)))) / equity) * 100).toFixed(1)) : null;
        fundamentals = {
          period: yr && qtr ? `${yr}Q${qtr}` : '',
          isFinancial: Boolean(finRow?.__isFh),
          eps: epsVal,
          grossMargin,
          opMargin,
          netMargin,
          nonOpRatio,
          debtRatio,
          roeEst
        };
      }
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({ symbol: historySymbol, series, valuation, revenue, fundamentals });
    }

    const backtestMode = String(req.query.backtest || '') === '1';
    if (backtestMode) {
      const targetSyms = rawSymbols.slice(0, 6);
      const reqRange = ['1y', '3y', '5y', '10y'].includes(String(req.query.range || '')) ? String(req.query.range) : 'max_daily';
      const btResults = await Promise.all(
        targetSyms.map(async s => {
          let r = await fetchTwHistory(s, reqRange);
          if (!r && reqRange === 'max_daily') r = await fetchTwHistory(s, '10y');
          return {
            symbol: s,
            name: r?.meta?.shortName || r?.meta?.longName || s,
            series: extractDualDailySeries(r)
          };
        })
      );
      const seriesBySymbol = {};
      const namesBySymbol = {};
      for (const item of btResults) {
        if (item.series.length > 0) {
          seriesBySymbol[item.symbol] = item.series;
          namesBySymbol[item.symbol] = item.name;
        }
      }
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
      return res.status(200).json({ seriesBySymbol, namesBySymbol });
    }

    // 批次真實歷史日線 (Yahoo 3年歷史 + 疊加當月證交所官方 STOCK_DAY 收盤價，避免美股休市日漏資料)
    if (batchHistory) {
      const allSyms = Array.from(new Set([...rawSymbols, compareSym, '^TWII', '0050', '00981A'].filter(Boolean)));
      const yfResults = await Promise.all(
        allSyms.map(async s => {
          const r = await fetchTwHistory(s, '3y');
          return { s, series: r ? extractDailySeries(r) : [] };
        })
      );

      // 分批補齊當月證交所官方日收盤價（每批 3 檔避免證交所限流）
      const twSyms = allSyms.filter(s => /^\d/.test(s));
      const twseMap = {};
      for (let i = 0; i < twSyms.length; i += 3) {
        const chunk = twSyms.slice(i, i + 3);
        const chunkRes = await Promise.all(chunk.map(async s => ({ s, rows: await fetchTwseCurrentMonth(s) })));
        chunkRes.forEach(item => { twseMap[item.s] = item.rows; });
      }

      const historyBySymbol = {};
      for (const item of yfResults) {
        const merged = mergeTwseMonthIntoSeries(item.series, twseMap[item.s]);
        if (merged.length > 0) historyBySymbol[item.s] = merged;
      }
      res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
      return res.status(200).json({ historyBySymbol });
    }

    if (String(req.query.screener || '') === '1') {
      const [bwRes, dayRes, revRes] = await Promise.all([
        safeFetch('https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL', { headers: { Accept: 'application/json' } }).then(r => r.ok ? r.json() : []).catch(() => []),
        safeFetch('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', { headers: { Accept: 'application/json' } }).then(r => r.ok ? r.json() : []).catch(() => []),
        safeFetch('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', { headers: { Accept: 'application/json' } }).then(r => r.ok ? r.json() : []).catch(() => [])
      ]);
      const dayMap = {};
      if (Array.isArray(dayRes)) {
        for (const row of dayRes) {
          const code = String(row.Code || '').trim();
          const close = Number(String(row.ClosingPrice || '').replace(/,/g, '').trim());
          const chg = Number(String(row.Change || '').replace(/,/g, '').trim());
          if (!code || !(close > 0)) continue;
          const prev = close - (Number.isNaN(chg) ? 0 : chg);
          const pct = prev > 0 && !Number.isNaN(chg) ? (chg / prev) * 100 : 0;
          dayMap[code] = { price: Number(close.toFixed(2)), pct: Number(pct.toFixed(2)) };
        }
      }
      const revMap = {};
      if (Array.isArray(revRes)) {
        for (const row of revRes) {
          const code = String(row['公司代號'] || '').trim();
          const yoy = Number(String(row['營業收入-去年同月增減(%)'] || '').replace(/,/g, '').trim());
          if (code && !Number.isNaN(yoy)) revMap[code] = Number(yoy.toFixed(2));
        }
      }
      const items = [];
      if (Array.isArray(bwRes)) {
        for (const row of bwRes) {
          const code = String(row.Code || '').trim();
          if (!code || !/^\d{4,6}$/.test(code)) continue;
          const rawPe = String(row.PEratio ?? '').trim();
          const rawDy = String(row.DividendYield ?? '').trim();
          const rawPb = String(row.PBratio ?? '').trim();
          const pe = rawPe ? Number(rawPe) : NaN;
          const dy = rawDy ? Number(rawDy) : NaN;
          const pb = rawPb ? Number(rawPb) : NaN;
          const dInfo = dayMap[code] || { price: 0, pct: 0 };
          if (!(dInfo.price > 0)) continue;
          items.push({
            symbol: code,
            name: String(row.Name || '').trim(),
            price: dInfo.price,
            pct: dInfo.pct,
            pe: !Number.isNaN(pe) && pe > 0 ? Number(pe.toFixed(2)) : null,
            yield: !Number.isNaN(dy) && dy >= 0 ? Number(dy.toFixed(2)) : 0,
            pb: !Number.isNaN(pb) && pb > 0 ? Number(pb.toFixed(2)) : null,
            revYoy: revMap[code] !== undefined ? revMap[code] : null
          });
        }
      }
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({ items, count: items.length });
    }

    if (String(req.query.sectors || '') === '1') {
      const { sectors, dataDate } = await fetchTwseSectorHeatmap();
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({ sectors, count: sectors.length, dataDate });
    }

    if (String(req.query.intl || '') === '1') {
      const intlRes = await Promise.all(
        MARKET_CARDS.intl.map(m => fetchChart(m.symbol, '1d', '15m').catch(() => null))
      );
      const items = MARKET_CARDS.intl.map((m, i) => ({
        ...parseIntradayCard(m, intlRes[i]),
        flag: m.flag
      }));
      res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
      return res.status(200).json({ items, fetchedAt: new Date().toISOString() });
    }

    if (String(req.query.tw || '') === '1') {
      const taifexDay = await fetchTaifexCard('0');
      const twMarket = await fetchTwIntradayBundle(taifexDay);
      res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
      return res.status(200).json({ twMarket, fetchedAt: new Date().toISOString() });
    }

    if (String(req.query.futures || '') === '1') {
      const [futRes, taifexAuto] = await Promise.all([
        Promise.all(MARKET_CARDS.futures.map(m => fetchChart(m.symbol, '1d', '5m').catch(() => null))),
        fetchTaifexCard('auto')
      ]);
      const futures = [
        ...MARKET_CARDS.futures.map((m, i) => parseIntradayCard(m, futRes[i], true)),
        taifexAuto || { symbol: 'TXF-M', name: '台指期', price: 0, prevClose: 0, change: 0, pct: 0, sparkline: [] }
      ];
      res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
      return res.status(200).json({ futures, fetchedAt: new Date().toISOString() });
    }

    // 指數與期貨(5m高精細)、總經 4 格卡片 + 台股即時分時(日盤期貨) + 期貨夜盤(電子盤)
    const [idxRes, futRes, macRes, taifexDay, taifexAuto] = await Promise.all([
      Promise.all(MARKET_CARDS.indices.map(m => fetchChart(m.symbol, '1d', '5m').catch(() => null))),
      Promise.all(MARKET_CARDS.futures.map(m => fetchChart(m.symbol, '1d', '5m').catch(() => null))),
      Promise.all(MARKET_CARDS.macro.map(m => fetchChart(m.symbol, '1d', '15m').catch(() => null))),
      fetchTaifexCard('0'),
      fetchTaifexCard('auto')
    ]);
    const twMarket = await fetchTwIntradayBundle(taifexDay);
    const indices = MARKET_CARDS.indices.map((m, i) => parseIntradayCard(m, idxRes[i]));
    const futures = [
      ...MARKET_CARDS.futures.map((m, i) => parseIntradayCard(m, futRes[i], true)),
      taifexAuto || { symbol: 'TXF-M', name: '台指期', price: 0, prevClose: 0, change: 0, pct: 0, sparkline: [] }
    ];
    const macro = MARKET_CARDS.macro.map((m, i) => parseIntradayCard(m, macRes[i]));


    const perfTargets = ['^TWII', '^GSPC', ...rawSymbols];
    const perfResults = await Promise.all(
      perfTargets.map(async k => {
        const r = await fetchTwHistory(k, '1y');
        return { key: k, perf: r ? computePerfFromHistory(r) : null };
      })
    );

    const perfMap = {};
    for (const item of perfResults) {
      if (item.perf) perfMap[item.key] = item.perf;
    }

    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({
      indices,
      futures,
      macro,
      twMarket,
      perfMap,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to fetch market data' });
  }
};
