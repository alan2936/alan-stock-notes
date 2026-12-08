async function safeFetch(url, opts = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Vercel Serverless Function: 抓取台股盤後三大法人買賣超 (TWSE T86 / TPEx) 與融資融券變化 (TWSE MI_MARGN)
// 另支援 ?trendSymbol=2330 查詢近 10 個交易日三大法人買賣超趨勢與連買/連賣天數
const TWSE_T86 = 'https://www.twse.com.tw/rwd/zh/fund/T86';
const TWSE_MARGN = 'https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN';
const TPEX_3INSTI = 'https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading';
const TWSE_BFI82U = 'https://www.twse.com.tw/rwd/zh/fund/BFI82U';
const TWSE_NOTICE = 'https://openapi.twse.com.tw/v1/announcement/notice';
const TWSE_INSIDER_TRANSFER = 'https://openapi.twse.com.tw/v1/opendata/t187ap12_L';
const TWSE_PUNISH = 'https://openapi.twse.com.tw/v1/announcement/punish';
const TAIFEX_PC_RATIO = 'https://openapi.taifex.com.tw/v1/PutCallRatio';
const TAIFEX_INSTI_FUT = 'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate';

function toNum(v) {
  if (v === null || v === undefined) return 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isNaN(n) ? 0 : n;
}

function formatTaipeiYmd(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

async function fetchTwseWithFallback(baseUrl, selectType, dateParam = 'date') {
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  for (let offset = 0; offset <= 5; offset++) {
    const d = new Date(taipeiNow.getTime() - offset * 86400000);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const ymd = formatTaipeiYmd(d);
    const url = `${baseUrl}?response=json&${dateParam}=${ymd}${selectType ? `&selectType=${selectType}` : '&type=day'}`;
    try {
      const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      if (!r.ok) continue;
      const json = await r.json();
      if (json && json.stat === 'OK') {
        return { ymd, json };
      }
    } catch (_) {
      // Try previous trading day
    }
  }
  return null;
}

function calcStreak(arr) {
  if (!arr || arr.length === 0) return 0;
  const last = arr[arr.length - 1];
  if (last === 0) return 0;
  const sign = last > 0 ? 1 : -1;
  let count = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    if ((sign > 0 && arr[i] > 0) || (sign < 0 && arr[i] < 0)) count++;
    else break;
  }
  return sign * count;
}

async function fetch10DayTrend(sym) {
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  const candidateYmds = [];
  for (let offset = 0; offset <= 20 && candidateYmds.length < 13; offset++) {
    const d = new Date(taipeiNow.getTime() - offset * 86400000);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    candidateYmds.push(formatTaipeiYmd(d));
  }

  const fetchOneDay = async ymd => {
      const url = `${TWSE_T86}?response=json&date=${ymd}&selectType=ALLBUT0999`;
      try {
        const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
        if (!r.ok) return null;
        const json = await r.json();
        if (!json || json.stat !== 'OK' || !Array.isArray(json.data)) return null;
        const fields = json.fields || [];
        const idxCode = fields.findIndex(f => f.includes('證券代號'));
        const idxForeign = fields.findIndex(f => f.includes('外陸資買賣超股數(不含外資自營商)'));
        const idxTrust = fields.findIndex(f => f.includes('投信買賣超股數'));
        const idxDealer = fields.findIndex(f => f.includes('自營商買賣超股數') && !f.includes('外資'));
        const idxTotal = fields.findIndex(f => f.includes('三大法人買賣超股數'));
        const row = json.data.find(rw => String(rw[idxCode >= 0 ? idxCode : 0] || '').trim() === sym);
        if (!row) return null;
        const foreign = Math.round(toNum(row[idxForeign >= 0 ? idxForeign : 4]) / 1000);
        const trust = Math.round(toNum(row[idxTrust >= 0 ? idxTrust : 10]) / 1000);
        const dealer = Math.round(toNum(row[idxDealer >= 0 ? idxDealer : 11]) / 1000);
        const total = idxTotal >= 0 ? Math.round(toNum(row[idxTotal]) / 1000) : foreign + trust + dealer;
        return {
          date: `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`,
          foreign,
          trust,
          dealer,
          total
        };
      } catch (_) {
        return null;
      }
  };
  const results = [];
  for (let i = 0; i < candidateYmds.length && results.length < 10; i += 4) {
    const chunk = candidateYmds.slice(i, i + 4);
    const chunkRes = await Promise.all(chunk.map(fetchOneDay));
    for (const item of chunkRes) {
      if (item) results.push(item);
    }
  }

  const series = results.filter(Boolean).slice(0, 10).reverse();
  return {
    symbol: sym,
    series,
    foreignStreak: calcStreak(series.map(s => s.foreign)),
    trustStreak: calcStreak(series.map(s => s.trust)),
    totalStreak: calcStreak(series.map(s => s.total))
  };
}


async function fetchT86DayRows(ymd) {
  if (!global.__twseT86Cache) global.__twseT86Cache = {};
  const cached = global.__twseT86Cache[ymd];
  if (cached && Date.now() - cached.ts < 3600000) return cached.rows;
  const url = `${TWSE_T86}?response=json&date=${ymd}&selectType=ALLBUT0999`;
  try {
    const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 5500);
    if (!r.ok) return null;
    const json = await r.json();
    if (!json || json.stat !== 'OK' || !Array.isArray(json.data)) return null;
    const fields = json.fields || [];
    const idxCode = fields.findIndex(f => f.includes('證券代號'));
    const idxName = fields.findIndex(f => f.includes('證券名稱'));
    const idxForeign = fields.findIndex(f => f.includes('外陸資買賣超股數(不含外資自營商)'));
    const idxTrust = fields.findIndex(f => f.includes('投信買賣超股數'));
    const idxDealer = fields.findIndex(f => f.includes('自營商買賣超股數') && !f.includes('外資'));
    const idxTotal = fields.findIndex(f => f.includes('三大法人買賣超股數'));
    const rows = [];
    for (const row of json.data) {
      const code = String(row[idxCode >= 0 ? idxCode : 0] || '').trim();
      if (!code || !/^\d{4,6}[A-Z]?$/.test(code)) continue;
      const foreign = Math.round(toNum(row[idxForeign >= 0 ? idxForeign : 4]) / 1000);
      const trust = Math.round(toNum(row[idxTrust >= 0 ? idxTrust : 10]) / 1000);
      const dealer = Math.round(toNum(row[idxDealer >= 0 ? idxDealer : 11]) / 1000);
      const total = idxTotal >= 0 ? Math.round(toNum(row[idxTotal]) / 1000) : foreign + trust + dealer;
      rows.push({
        symbol: code,
        name: String(row[idxName >= 0 ? idxName : 1] || '').trim(),
        foreign,
        trust,
        dealer,
        total
      });
    }
    global.__twseT86Cache[ymd] = { ts: Date.now(), rows };
    return rows;
  } catch (_) {
    return null;
  }
}

async function fetchInstiRank({ days = 1, who = 'trust', includeEtf = false }) {
  const targetDays = [1, 5, 10, 20].includes(days) ? days : 1;
  const sortKey = ['trust', 'foreign', 'total'].includes(who) ? who : 'trust';
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  const candidateYmds = [];
  for (let offset = 0; offset <= 40 && candidateYmds.length < targetDays + 6; offset++) {
    const d = new Date(taipeiNow.getTime() - offset * 86400000);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    candidateYmds.push(formatTaipeiYmd(d));
  }

  const collected = [];
  for (let i = 0; i < candidateYmds.length && collected.length < targetDays; i += 5) {
    const chunk = candidateYmds.slice(i, i + 5);
    const chunkRes = await Promise.all(chunk.map(async ymd => ({ ymd, rows: await fetchT86DayRows(ymd) })));
    for (const item of chunkRes) {
      if (item.rows && item.rows.length > 0 && collected.length < targetDays) {
        collected.push(item);
      }
    }
  }

  const agg = {};
  for (const dayObj of collected) {
    for (const r of dayObj.rows) {
      if (!includeEtf && r.symbol.startsWith('00')) continue;
      if (!agg[r.symbol]) {
        agg[r.symbol] = { symbol: r.symbol, name: r.name, foreign: 0, trust: 0, dealer: 0, total: 0 };
      }
      agg[r.symbol].foreign += r.foreign;
      agg[r.symbol].trust += r.trust;
      agg[r.symbol].dealer += r.dealer;
      agg[r.symbol].total += r.total;
    }
  }

  const all = Object.values(agg);
  const buyTop = all.filter(x => x[sortKey] > 0).sort((a, b) => b[sortKey] - a[sortKey]).slice(0, 15);
  const sellTop = all.filter(x => x[sortKey] < 0).sort((a, b) => a[sortKey] - b[sortKey]).slice(0, 15);
  return {
    days: targetDays,
    daysFound: collected.length,
    who: sortKey,
    includeEtf,
    latestDate: collected[0]?.ymd || '',
    buyTop,
    sellTop
  };
}


async function fetchTaifexForeignOi() {
  const taipeiNow = new Date(Date.now() + 8 * 3600 * 1000);
  const endD = new Date(taipeiNow.getTime());
  const startD = new Date(taipeiNow.getTime() - 10 * 86400000);
  const fmtSlash = d => `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`;
  try {
    const body = new URLSearchParams({
      queryStartDate: fmtSlash(startD),
      queryEndDate: fmtSlash(endD),
      commodityId: 'TXF'
    }).toString();
    const r = await safeFetch('https://www.taifex.com.tw/cht/3/futContractsDateDown', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://www.taifex.com.tw/cht/3/futContractsDate'
      },
      body
    }, 8000);
    if (r.ok) {
      const buf = await r.arrayBuffer();
      let text = '';
      try {
        text = new TextDecoder('big5').decode(buf);
      } catch (_) {
        text = new TextDecoder('utf-8').decode(buf);
      }
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length >= 2) {
        const parseCsvRow = line => line.split(',').map(c => c.replace(/^"|"$/g, '').trim());
        const headers = parseCsvRow(lines[0]);
        const idxDate = headers.findIndex(h => h.includes('日期'));
        const idxWho = headers.findIndex(h => h.includes('身份'));
        const idxNetOi = headers.findIndex(h => h.includes('未平倉') && h.includes('口數') && h.includes('淨'));
        const idxLongOi = headers.findIndex(h => h.includes('多方未平倉') && h.includes('口數'));
        const idxShortOi = headers.findIndex(h => h.includes('空方未平倉') && h.includes('口數'));
        const byDate = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = parseCsvRow(lines[i]);
          const who = cols[idxWho >= 0 ? idxWho : 2] || '';
          if (!who.includes('外資')) continue;
          const dateStr = cols[idxDate >= 0 ? idxDate : 0] || '';
          let netOi = null;
          if (idxNetOi >= 0 && cols[idxNetOi] !== undefined && cols[idxNetOi] !== '') {
            netOi = Math.round(toNum(cols[idxNetOi]));
          } else if (idxLongOi >= 0 && idxShortOi >= 0) {
            netOi = Math.round(toNum(cols[idxLongOi]) - toNum(cols[idxShortOi]));
          } else if (cols.length > 13) {
            netOi = Math.round(toNum(cols[13]));
          }
          if (dateStr && netOi !== null && !Number.isNaN(netOi)) {
            byDate.push({ date: dateStr, netOi });
          }
        }
        if (byDate.length > 0) {
          byDate.sort((a, b) => a.date.localeCompare(b.date));
          const latest = byDate[byDate.length - 1];
          const prev = byDate.length >= 2 ? byDate[byDate.length - 2] : null;
          return {
            foreignNetOi: latest.netOi,
            foreignNetOiChange: prev ? (latest.netOi - prev.netOi) : null,
            oiDate: latest.date
          };
        }
      }
    }
  } catch (_) {}
  return null;
}


async function fetchTdccDistribution(sym) {
  const now = Date.now();
  if (!global.__tdccCsvCache || now - global.__tdccCsvCache.ts > 1800000) {
    const r = await safeFetch('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    }, 9000);
    if (!r.ok) return null;
    const text = await r.text();
    const lines = text.split(/\r?\n/);
    const map = {};
    let dataDate = '';
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = line.split(',');
      if (cols.length < 6) continue;
      const dateStr = cols[0].trim();
      const code = cols[1].trim();
      const tier = Number(cols[2].trim());
      const holders = Number(cols[3].trim()) || 0;
      const pct = Number(cols[5].trim()) || 0;
      if (!code || Number.isNaN(tier)) continue;
      if (!dataDate && /^\d{8}$/.test(dateStr)) dataDate = dateStr;
      if (!map[code]) {
        map[code] = { dataDate: dateStr, totalHolders: 0, retailPct: 0, midPct: 0, big400Pct: 0, big1000Pct: 0, big400Holders: 0, big1000Holders: 0 };
      }
      const entry = map[code];
      if (tier >= 1 && tier <= 5) entry.retailPct += pct;
      else if (tier >= 6 && tier <= 11) entry.midPct += pct;
      else if (tier >= 12 && tier <= 15) {
        entry.big400Pct += pct;
        entry.big400Holders += holders;
        if (tier === 15) {
          entry.big1000Pct += pct;
          entry.big1000Holders += holders;
        }
      }
      if (tier === 17) entry.totalHolders = holders;
      else if (tier >= 1 && tier <= 15 && entry.totalHolders === 0) {
        // fallback sum if tier 17 absent
      }
    }
    global.__tdccCsvCache = { ts: now, dataDate, map };
  }
  const hit = global.__tdccCsvCache?.map?.[sym];
  if (!hit) return null;
  const dRaw = hit.dataDate || global.__tdccCsvCache.dataDate || '';
  const fmtDate = dRaw.length === 8 ? `${dRaw.slice(0, 4)}-${dRaw.slice(4, 6)}-${dRaw.slice(6, 8)}` : dRaw;
  return {
    symbol: sym,
    dataDate: fmtDate,
    totalHolders: hit.totalHolders,
    retailPct: Number(hit.retailPct.toFixed(2)),
    midPct: Number(hit.midPct.toFixed(2)),
    big400Pct: Number(hit.big400Pct.toFixed(2)),
    big1000Pct: Number(hit.big1000Pct.toFixed(2)),
    big400Holders: hit.big400Holders,
    big1000Holders: hit.big1000Holders
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const tdccSym = String(req.query.tdccSymbol || '').trim().toUpperCase();
  if (tdccSym) {
    if (!/^[A-Z0-9._-]{2,12}$/i.test(tdccSym)) {
      return res.status(400).json({ error: 'Invalid symbol' });
    }
    try {
      const tdcc = await fetchTdccDistribution(tdccSym);
      res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
      return res.status(200).json({ tdcc });
    } catch (err) {
      return res.status(502).json({ error: 'Failed to fetch TDCC distribution' });
    }
  }

  if (String(req.query.rank || '') === '1') {
    try {
      const days = Number(req.query.days || 1);
      const who = String(req.query.who || 'trust').trim();
      const includeEtf = String(req.query.includeEtf || '0') === '1';
      const rankData = await fetchInstiRank({ days, who, includeEtf });
      res.setHeader('Cache-Control', 's-maxage=1800, stale-while-revalidate=3600');
      return res.status(200).json(rankData);
    } catch (err) {
      return res.status(502).json({ error: 'Failed to fetch chips rank' });
    }
  }

  const trendSym = String(req.query.trendSymbol || '').trim();
  if (trendSym) {
    try {
      const trend = await fetch10DayTrend(trendSym);
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=7200');
      return res.status(200).json(trend);
    } catch (err) {
      return res.status(502).json({ error: 'Failed to fetch chips trend' });
    }
  }

  const rawSymbols = String(req.query.symbols || '')
    .split(',').map(s => s.trim()).filter(s => /^(\^[A-Z0-9._-]{1,12}|[A-Z0-9._-]{1,12})$/i.test(s)).slice(0, 30);
  const symbolSet = new Set(rawSymbols);
  const chips = {};
  let dataDate = '';

  try {
    const fetchJsonSafe = (url, ms = 6000) => safeFetch(url, { headers: { Accept: 'application/json' } }, ms).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const [t86Res, margnRes, bfiRes, tpexRes, noticeRes, punishRes, transferRes, pcRes, txfOiCsvRes, futInstiRes] = await Promise.all([
      fetchTwseWithFallback(TWSE_T86, 'ALLBUT0999'),
      fetchTwseWithFallback(TWSE_MARGN, 'ALL'),
      fetchTwseWithFallback(TWSE_BFI82U, '', 'dayDate'),
      fetchJsonSafe(TPEX_3INSTI),
      fetchJsonSafe(TWSE_NOTICE),
      fetchJsonSafe(TWSE_PUNISH),
      fetchJsonSafe(TWSE_INSIDER_TRANSFER, 7000),
      fetchJsonSafe(TAIFEX_PC_RATIO),
      fetchTaifexForeignOi(),
      fetchJsonSafe(TAIFEX_INSTI_FUT, 8000)
    ]);

    let marketSummary = null;
    if (bfiRes && Array.isArray(bfiRes.json.data)) {
      let foreignAmt = 0, trustAmt = 0, dealerAmt = 0, totalAmt = 0;
      for (const row of bfiRes.json.data) {
        const label = String(row[0] || '').replace(/\s+/g, '');
        const diffYi = toNum(row[3]) / 1e8;
        if (label.includes('外資')) foreignAmt += diffYi;
        else if (label.includes('投信')) trustAmt += diffYi;
        else if (label.includes('自營商')) dealerAmt += diffYi;
        else if (label.includes('合計')) totalAmt = diffYi;
      }
      if (!totalAmt) totalAmt = foreignAmt + trustAmt + dealerAmt;
      marketSummary = {
        date: bfiRes.ymd,
        foreign: Number(foreignAmt.toFixed(2)),
        trust: Number(trustAmt.toFixed(2)),
        dealer: Number(dealerAmt.toFixed(2)),
        total: Number(totalAmt.toFixed(2))
      };
    }

    if (t86Res && Array.isArray(t86Res.json.data)) {
      dataDate = t86Res.ymd;
      const fields = t86Res.json.fields || [];
      const idxCode = fields.findIndex(f => f.includes('證券代號'));
      const idxName = fields.findIndex(f => f.includes('證券名稱'));
      const idxForeign = fields.findIndex(f => f.includes('外陸資買賣超股數(不含外資自營商)'));
      const idxTrust = fields.findIndex(f => f.includes('投信買賣超股數'));
      const idxDealer = fields.findIndex(f => f.includes('自營商買賣超股數') && !f.includes('外資'));
      const idxTotal = fields.findIndex(f => f.includes('三大法人買賣超股數'));

      for (const row of t86Res.json.data) {
        const code = String(row[idxCode >= 0 ? idxCode : 0] || '').trim();
        if (!code || (symbolSet.size > 0 && !symbolSet.has(code))) continue;
        const foreign = Math.round(toNum(row[idxForeign >= 0 ? idxForeign : 4]) / 1000);
        const trust = Math.round(toNum(row[idxTrust >= 0 ? idxTrust : 10]) / 1000);
        const dealer = Math.round(toNum(row[idxDealer >= 0 ? idxDealer : 11]) / 1000);
        const total = idxTotal >= 0 ? Math.round(toNum(row[idxTotal]) / 1000) : foreign + trust + dealer;
        chips[code] = {
          symbol: code,
          name: String(row[idxName >= 0 ? idxName : 1] || '').trim(),
          foreign,
          trust,
          dealer,
          total,
          marginDiff: null,
          shortDiff: null,
          shortMarginRatio: null,
          market: 'TWSE'
        };
      }
    }

    if (margnRes && Array.isArray(margnRes.json.tables)) {
      if (!dataDate) dataDate = margnRes.ymd;
      const stockTable = margnRes.json.tables.find(t => Array.isArray(t.fields) && t.fields.some(f => f.includes('代號')));
      if (stockTable && Array.isArray(stockTable.data)) {
        for (const row of stockTable.data) {
          const code = String(row[0] || '').trim();
          if (!code || (symbolSet.size > 0 && !symbolSet.has(code))) continue;
          const marginPrev = toNum(row[5]);
          const marginCurr = toNum(row[6]);
          const shortPrev = toNum(row[11]);
          const shortCurr = toNum(row[12]);
          if (!chips[code]) {
            chips[code] = {
              symbol: code,
              name: String(row[1] || '').trim(),
              foreign: 0,
              trust: 0,
              dealer: 0,
              total: 0,
              market: 'TWSE'
            };
          }
          chips[code].marginDiff = Math.round(marginCurr - marginPrev);
          chips[code].shortDiff = Math.round(shortCurr - shortPrev);
          chips[code].shortMarginRatio = marginCurr > 0 ? Number(((shortCurr / marginCurr) * 100).toFixed(2)) : 0;
        }
      }
    }

    if (Array.isArray(tpexRes)) {
      for (const row of tpexRes) {
        const code = String(row.SecuritiesCompanyCode || '').trim();
        if (!code || chips[code] || (symbolSet.size > 0 && !symbolSet.has(code))) continue;
        const foreign = Math.round(toNum(row['ForeignInvestors_NetBuySell'] || row.Foreign_Net || 0) / 1000);
        const trust = Math.round(toNum(row['InvestmentTrust_NetBuySell'] || row.Trust_Net || 0) / 1000);
        const dealer = Math.round(toNum(row['Dealer_NetBuySell'] || row.Dealer_Net || 0) / 1000);
        const total = Math.round(toNum(row['Total_NetBuySell'] || (foreign + trust + dealer) * 1000) / 1000);
        chips[code] = {
          symbol: code,
          name: String(row.CompanyName || '').trim(),
          foreign,
          trust,
          dealer,
          total,
          marginDiff: null,
          shortDiff: null,
          shortMarginRatio: null,
          market: 'TPEx'
        };
      }
    }

    // 4. 解析注意股與處置股 (TWSE OpenAPI)
    const noticeList = [];
    const punishList = [];
    if (Array.isArray(noticeRes)) {
      for (const row of noticeRes) {
        const code = String(row.Code || row['證券代號'] || '').trim();
        if (!code) continue;
        noticeList.push({
          symbol: code,
          name: String(row.Name || row['證券名稱'] || '').trim(),
          reason: String(row.TradingInfoForAttention || row['注意交易資訊'] || '注意交易資訊').trim().slice(0, 60)
        });
      }
    }
    if (Array.isArray(punishRes)) {
      for (const row of punishRes) {
        const code = String(row.Code || row['證券代號'] || '').trim();
        if (!code) continue;
        punishList.push({
          symbol: code,
          name: String(row.Name || row['證券名稱'] || '').trim(),
          period: String(row.DispositionPeriod || row['處置起迄時間'] || '').trim(),
          measure: String(row.DispositionMeasures || row['處置措施'] || '分盤集合競價').trim().slice(0, 60)
        });
      }
    }

    // 5. 解析期交所外資台指期淨未平倉 & 選擇權 Put/Call Ratio
    let futuresInsti = null;
    try {
      let pcRatio = null;
      if (Array.isArray(pcRes) && pcRes.length > 0) {
        const latestPc = pcRes[pcRes.length - 1];
        const rawPc = latestPc['Put/CallRatio'] || latestPc['PutCallRatio'] || latestPc['買賣權未平倉量比率%'] || Object.values(latestPc).find(v => /^\d+(\.\d+)?$/.test(String(v || '').trim()) && Number(v) > 30 && Number(v) < 300);
        if (rawPc !== undefined) pcRatio = Number(Number(rawPc).toFixed(2));
      }
      let foreignNetOi = txfOiCsvRes?.foreignNetOi ?? null;
      let foreignNetOiChange = txfOiCsvRes?.foreignNetOiChange ?? null;
      if (foreignNetOi === null && Array.isArray(futInstiRes) && futInstiRes.length > 0) {
        const txRows = futInstiRes.filter(r => {
          const vals = Object.values(r).join(' ');
          return (vals.includes('臺股期貨') || vals.includes('台股期貨')) && (vals.includes('外資') || vals.includes('Foreign'));
        });
        const latestTx = txRows[txRows.length - 1];
        if (latestTx) {
          const keys = Object.keys(latestTx);
          const netKey = keys.find(k => /NetOpenInterest|OpenInterest.*Net|NetOI|多空.*未平倉.*淨|未平倉.*淨/i.test(k) && !/Amount|金額|契約金額/i.test(k));
          if (netKey) {
            foreignNetOi = Math.round(toNum(latestTx[netKey]));
          } else {
            const longKey = keys.find(k => /LongOpenInterest|多方未平倉.*口數/i.test(k) && !/Amount|金額/i.test(k));
            const shortKey = keys.find(k => /ShortOpenInterest|空方未平倉.*口數/i.test(k) && !/Amount|金額/i.test(k));
            if (longKey && shortKey) {
              foreignNetOi = Math.round(toNum(latestTx[longKey]) - toNum(latestTx[shortKey]));
            }
          }
        }
      }
      if (pcRatio !== null || foreignNetOi !== null) {
        futuresInsti = { pcRatio, foreignNetOi, foreignNetOiChange };
      }
    } catch (_) {}

    const insiderTransferList = [];
    if (Array.isArray(transferRes)) {
      for (const row of transferRes) {
        const code = String(row['公司代號'] || row['證券代號'] || row.Code || '').trim();
        if (!code) continue;
        const rawLots = Math.round(toNum(row['預定轉讓股數'] || row['申報轉讓股數'] || 0) / 1000);
        insiderTransferList.push({
          symbol: code,
          name: String(row['公司名稱'] || row['證券名稱'] || row.Name || '').trim(),
          declarer: String(row['申報人姓名'] || row['申報人身分'] || '內部人').trim().slice(0, 24),
          role: String(row['申報人身分'] || '').trim().slice(0, 16),
          lots: rawLots,
          method: String(row['轉讓方式'] || '').trim().slice(0, 20),
          period: String(row['有效轉讓期間'] || row['申報日期'] || '').trim().slice(0, 24)
        });
      }
    }

    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({
      chips,
      marketSummary,
      futuresInsti,
      noticeList,
      punishList,
      insiderTransferList,
      dataDate,
      count: Object.keys(chips).length
    });
  } catch (err) {
    return res.status(502).json({
      error: 'Failed to fetch chips data'
    });
  }
};
