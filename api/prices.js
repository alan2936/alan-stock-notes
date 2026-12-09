async function safeFetch(url, opts = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Vercel Serverless Function: 優先抓取證交所即時/當日最新成交價 (MIS)，失敗時退回 OpenAPI
const MIS_URL = 'https://mis.twse.com.tw/stock/api/getStockInfo.jsp';
const TWSE_URL = 'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL';
const TPEX_URL = 'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes';

function pickMisPrice(item) {
  const tryNums = [
    item.z,
    item.b ? String(item.b).split('_')[0] : null,
    item.a ? String(item.a).split('_')[0] : null,
    item.y
  ];
  for (const raw of tryNums) {
    const val = Number(String(raw || '').replace(/,/g, '').trim());
    if (!Number.isNaN(val) && val > 0) return val;
  }
  return 0;
}

function parseBookSide(priceStr, qtyStr) {
  const pArr = String(priceStr || '').split('_').filter(Boolean);
  const qArr = String(qtyStr || '').split('_').filter(Boolean);
  const rows = [];
  for (let i = 0; i < 5; i++) {
    const pRaw = pArr[i];
    const qRaw = qArr[i];
    if (pRaw === undefined) continue;
    const isMarket = pRaw === '漲停' || pRaw === '跌停' || pRaw === '市價';
    const price = isMarket ? pRaw : Number(String(pRaw).replace(/,/g, '').trim());
    const qty = Number(String(qRaw || '0').replace(/,/g, '').trim()) || 0;
    if ((isMarket || (!Number.isNaN(price) && price > 0)) && qty >= 0) {
      rows.push({ price, qty });
    }
  }
  return rows;
}

async function fetchYahooIndex(symbol) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2d&interval=1d`;
    const res = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 4500);
    if (!res.ok) return null;
    const j = await res.json();
    const meta = j?.chart?.result?.[0]?.meta;
    if (!meta || !meta.regularMarketPrice) return null;
    const price = Number(meta.regularMarketPrice);
    const prevClose = Number(meta.chartPreviousClose || meta.previousClose || price);
    const change = Number((price - prevClose).toFixed(2));
    const pct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
    return { price, prevClose, change, pct, volume: null, estVolume: null, source: 'Yahoo' };
  } catch (_) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // 1) 即時最佳五檔委買委賣 (?orderbook=2330)
  const orderbookSym = String(req.query.orderbook || '').trim().toUpperCase();
  if (orderbookSym) {
    if (!/^[A-Z0-9._-]{1,12}$/.test(orderbookSym)) {
      return res.status(400).json({ error: 'Invalid symbol' });
    }
    try {
      const channels = `tse_${orderbookSym}.tw|otc_${orderbookSym}.tw`;
      const misUrl = `${MIS_URL}?json=1&delay=0&ex_ch=${encodeURIComponent(channels)}&_=${Date.now()}`;
      const misRes = await safeFetch(misUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      }, 5000);
      if (!misRes.ok) return res.status(502).json({ error: 'MIS unavailable' });
      const misJson = await misRes.json();
      const list = Array.isArray(misJson.msgArray) ? misJson.msgArray : [];
      const item = list.find(it => String(it.c || '').trim().toUpperCase() === orderbookSym && (it.b || it.a || it.z || it.y));
      if (!item) {
        return res.status(200).json({ symbol: orderbookSym, bids: [], asks: [], empty: true });
      }
      const price = pickMisPrice(item);
      const prevClose = Number(String(item.y || '0').trim()) || 0;
      const open = Number(String(item.o || '0').trim()) || 0;
      const high = Number(String(item.h || '0').trim()) || 0;
      const low = Number(String(item.l || '0').trim()) || 0;
      const totalVol = Number(String(item.v || '0').trim()) || 0;
      const lastVol = Number(String(item.tv || '0').trim()) || 0;
      const bids = parseBookSide(item.b, item.g);
      const asks = parseBookSide(item.a, item.f);
      res.setHeader('Cache-Control', 's-maxage=5, stale-while-revalidate=10');
      return res.status(200).json({
        symbol: orderbookSym,
        name: String(item.n || '').trim(),
        price,
        prevClose,
        open,
        high,
        low,
        totalVol,
        lastVol,
        time: String(item.t || '').trim(),
        date: String(item.d || '').trim(),
        market: item.ex === 'otc' ? 'TPEx' : 'TWSE',
        bids,
        asks,
        source: 'MIS'
      });
    } catch (_) {
      return res.status(502).json({ error: 'Failed to fetch orderbook' });
    }
  }

  // 2) 大盤雙指數即時行情條 (?marketTape=1)
  if (req.query.marketTape === '1') {
    try {
      const misUrl = `${MIS_URL}?json=1&delay=0&ex_ch=${encodeURIComponent('tse_t00.tw|otc_o00.tw')}&_=${Date.now()}`;
      const misRes = await safeFetch(misUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      }, 4500).catch(() => null);
      let twii = null;
      let twoii = null;

      if (misRes && misRes.ok) {
        const misJson = await misRes.json().catch(() => null);
        const list = Array.isArray(misJson?.msgArray) ? misJson.msgArray : [];
        const nowTw = new Date(Date.now() + 8 * 3600 * 1000);
        const mins = nowTw.getUTCHours() * 60 + nowTw.getUTCMinutes();
        const elapsed = mins >= 540 && mins < 810 ? (mins - 540) : 0;

        for (const item of list) {
          const code = String(item.c || '').trim();
          const p = pickMisPrice(item);
          if (!(p > 0)) continue;
          const prev = Number(String(item.y || '0').trim()) || p;
          const change = Number((p - prev).toFixed(2));
          const pct = prev > 0 ? Number(((change / prev) * 100).toFixed(2)) : 0;
          const vol = Number(String(item.v || '0').trim()) || null; // MIS 指數 v 為成交金額(百萬)或億
          const estVol = (vol && elapsed >= 5 && elapsed < 270) ? Math.round(vol * (270 / elapsed)) : null;
          const entry = { price: p, prevClose: prev, change, pct, volume: vol, estVolume: estVol, time: String(item.t || '').trim(), source: 'MIS' };
          if (code === 't00') twii = entry;
          if (code === 'o00') twoii = entry;
        }
      }

      if (!twii || !twoii) {
        const [yTwii, yTwoii] = await Promise.all([
          !twii ? fetchYahooIndex('^TWII') : Promise.resolve(twii),
          !twoii ? fetchYahooIndex('^TWOII') : Promise.resolve(twoii)
        ]);
        if (!twii) twii = yTwii;
        if (!twoii) twoii = yTwoii;
      }

      res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');
      return res.status(200).json({ twii, twoii, fetchedAt: new Date().toISOString() });
    } catch (_) {
      return res.status(502).json({ error: 'Failed to fetch market tape' });
    }
  }

  const rawSymbols = String(req.query.symbols || '')
    .split(',').map(s => s.trim()).filter(s => /^(\^[A-Z0-9._-]{1,12}|[A-Z0-9._-]{1,12})$/i.test(s)).slice(0, 30);
  const symbolSet = new Set(rawSymbols);
  const prices = {};

  try {
    if (rawSymbols.length > 0) {
      const channels = rawSymbols.flatMap(s => [`tse_${s}.tw`, `otc_${s}.tw`]).join('|');
      const misUrl = `${MIS_URL}?json=1&delay=0&ex_ch=${encodeURIComponent(channels)}&_=${Date.now()}`;
      const misRes = await safeFetch(misUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      });

      if (misRes.ok) {
        const misJson = await misRes.json();
        const list = Array.isArray(misJson.msgArray) ? misJson.msgArray : [];
        for (const item of list) {
          const code = String(item.c || '').trim();
          if (!code || prices[code]) continue;
          const p = pickMisPrice(item);
          if (p > 0) {
            const prev = Number(String(item.y || '0').trim()) || 0;
            const chg = prev > 0 ? Number((p - prev).toFixed(2)) : 0;
            const pct = prev > 0 ? Number((((p - prev) / prev) * 100).toFixed(2)) : 0;
            prices[code] = {
              price: p,
              prevClose: prev,
              name: String(item.n || '').trim(),
              change: chg,
              pct,
              date: String(item.d || '').trim(),
              market: item.ex === 'otc' ? 'TPEx' : 'TWSE',
              source: 'MIS'
            };
          }
        }
      }
    }

    const missing = rawSymbols.filter(s => !prices[s]);
    if (rawSymbols.length === 0 || missing.length > 0) {
      const [twseRes, tpexRes] = await Promise.all([
        safeFetch(TWSE_URL, { headers: { Accept: 'application/json' } }),
        safeFetch(TPEX_URL, { headers: { Accept: 'application/json' } })
      ]);

      if (twseRes.ok) {
        const twseRows = await twseRes.json();
        if (Array.isArray(twseRows)) {
          for (const row of twseRows) {
            const code = String(row.Code || '').trim();
            if (!code || prices[code] || (symbolSet.size > 0 && !symbolSet.has(code))) continue;
            const closeVal = Number(String(row.ClosingPrice || '').replace(/,/g, '').trim());
            if (!Number.isNaN(closeVal) && closeVal > 0) {
              const chgVal = Number(String(row.Change || '0').replace(/,/g, '').trim()) || 0;
              const prevVal = closeVal - chgVal;
              prices[code] = {
                price: closeVal,
                prevClose: prevVal > 0 ? Number(prevVal.toFixed(2)) : 0,
                name: String(row.Name || '').trim(),
                change: chgVal,
                pct: prevVal > 0 ? Number(((chgVal / prevVal) * 100).toFixed(2)) : 0,
                date: String(row.Date || '').trim(),
                market: 'TWSE',
                source: 'TWSE_DAY'
              };
            }
          }
        }
      }

      if (tpexRes.ok) {
        const tpexRows = await tpexRes.json();
        if (Array.isArray(tpexRows)) {
          for (const row of tpexRows) {
            const code = String(row.SecuritiesCompanyCode || '').trim();
            if (!code || prices[code] || (symbolSet.size > 0 && !symbolSet.has(code))) continue;
            const closeVal = Number(String(row.Close || '').replace(/,/g, '').trim());
            if (!Number.isNaN(closeVal) && closeVal > 0) {
              const chgVal = Number(String(row.Change || '0').replace(/,/g, '').trim()) || 0;
              const prevVal = closeVal - chgVal;
              prices[code] = {
                price: closeVal,
                prevClose: prevVal > 0 ? Number(prevVal.toFixed(2)) : 0,
                name: String(row.CompanyName || '').trim(),
                change: chgVal,
                pct: prevVal > 0 ? Number(((chgVal / prevVal) * 100).toFixed(2)) : 0,
                date: String(row.Date || '').trim(),
                market: 'TPEx',
                source: 'TPEX_DAY'
              };
            }
          }
        }
      }
    }

    res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
    return res.status(200).json({
      prices,
      count: Object.keys(prices).length,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to fetch TWSE/TPEx data' });
  }
};
