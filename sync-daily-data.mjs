import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.join(process.cwd(), 'public', 'data');
const ETF_OUT = path.join(OUT_DIR, 'active-etf-daily.json');
const CHIPS_OUT = path.join(OUT_DIR, 'chips-rank.json');

const ACTIVE_ETFS = [
  { symbol: '00981A', name: '主動統一台股增長' },
  { symbol: '00982A', name: '主動群益台灣強棒' },
  { symbol: '00406A', name: '主動中信台灣收益' },
  { symbol: '00403A', name: '主動統一升級50' },
  { symbol: '00991A', name: '主動復華未來50' },
  { symbol: '00992A', name: '主動群益科技創新' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function safeFetch(url, opts = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function taipeiDate(offsetDays = 0) {
  const d = new Date(Date.now() + 8 * 3600 * 1000 - offsetDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return { ymd: `${y}${m}${day}`, iso: `${y}-${m}-${day}`, dow: d.getUTCDay() };
}

function toNum(v) {
  const n = Number(String(v || '').replace(/[,%\s]/g, '').trim());
  return Number.isNaN(n) ? 0 : n;
}

async function fetchMoneyDjHoldings(sym) {
  // MoneyDJ 台股 ETF 持股明細頁（支援 .TW）
  const url = `https://www.moneydj.com/ETF/X/Basic/Basic0007B.xdjhtm?etfid=${encodeURIComponent(sym + '.TW')}`;
  try {
    const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 8000);
    if (!r.ok) return [];
    const html = await r.text();
    const holdings = [];
    // 解析持股表格列：通常含股票名稱/代號與持股比例(%)
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let m;
    while ((m = rowRe.exec(html)) !== null) {
      const rowHtml = m[1];
      const codeMatch = rowHtml.match(/etfid=([0-9]{4,6}[A-Z]?)|Basic0004\.xdjhtm\?a=([0-9]{4,6}[A-Z]?)|>([0-9]{4,6}[A-Z]?)\s+([^<\s][^<]{1,14})</i);
      const cells = [];
      const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      let tm;
      while ((tm = tdRe.exec(rowHtml)) !== null) {
        cells.push(tm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      }
      if (cells.length >= 2) {
        const pctCell = cells.find(c => /^\d+(\.\d+)?%?$/.test(c.replace(/,/g, '')) && Number(c.replace('%', '')) > 0 && Number(c.replace('%', '')) <= 100);
        const stockCell = cells[0] || '';
        const sm = stockCell.match(/^([0-9]{4,6}[A-Z]?)\s*(.*)$/);
        const code = sm ? sm[1] : (codeMatch ? (codeMatch[1] || codeMatch[2] || codeMatch[3] || '') : '');
        const name = sm && sm[2] ? sm[2].trim() : stockCell.replace(/[0-9]/g, '').trim();
        const weight = pctCell ? Number(Number(pctCell.replace('%', '')).toFixed(2)) : 0;
        if (code && weight > 0 && !holdings.some(h => h.symbol === code)) {
          holdings.push({ symbol: code, name: name || code, weight });
        }
      }
      if (holdings.length >= 15) break;
    }
    return holdings;
  } catch (_) {
    return [];
  }
}

async function fetchYahooHoldings(sym) {
  for (const suffix of ['.TW', '.TWO']) {
    try {
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym + suffix)}?modules=topHoldings`;
      const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 7000);
      if (!r.ok) continue;
      const j = await r.json();
      const list = j?.quoteSummary?.result?.[0]?.topHoldings?.holdings || [];
      const parsed = list
        .map(h => ({
          symbol: String(h.symbol || '').replace(/\.TW[O]?$/i, '').trim(),
          name: String(h.holdingName || h.symbol || '').trim(),
          weight: Number(((Number(h.holdingPercent?.raw || 0)) * 100).toFixed(2))
        }))
        .filter(h => h.symbol && h.weight > 0);
      if (parsed.length > 0) return parsed;
    } catch (_) {}
  }
  return [];
}

function diffHoldings(prevList = [], currList = []) {
  const prevMap = new Map(prevList.map(h => [h.symbol, h]));
  const currMap = new Map(currList.map(h => [h.symbol, h]));
  const added = [];
  const increased = [];
  const decreased = [];
  const removed = [];

  for (const h of currList) {
    const prev = prevMap.get(h.symbol);
    if (!prev) {
      added.push({ ...h, deltaWeight: h.weight });
    } else {
      const diff = Number((h.weight - prev.weight).toFixed(2));
      if (diff >= 0.05) increased.push({ ...h, prevWeight: prev.weight, deltaWeight: diff });
      else if (diff <= -0.05) decreased.push({ ...h, prevWeight: prev.weight, deltaWeight: diff });
    }
  }
  for (const p of prevList) {
    if (!currMap.has(p.symbol)) {
      removed.push({ ...p, deltaWeight: -p.weight });
    }
  }
  return { added, increased, decreased, removed };
}

async function syncActiveEtfs() {
  let existing = { updatedAt: '', isSeed: true, etfs: {} };
  if (fs.existsSync(ETF_OUT)) {
    try { existing = JSON.parse(fs.readFileSync(ETF_OUT, 'utf-8')); } catch (_) {}
  }
  const todayIso = taipeiDate(0).iso;
  const nextEtfs = { ...(existing.etfs || {}) };
  let liveUpdatedCount = 0;

  for (const meta of ACTIVE_ETFS) {
    let holdings = await fetchMoneyDjHoldings(meta.symbol);
    if (holdings.length === 0) holdings = await fetchYahooHoldings(meta.symbol);
    const prevEntry = existing.etfs?.[meta.symbol];
    if (holdings.length > 0) {
      const prevHoldings = prevEntry?.holdings || [];
      const changes = prevHoldings.length > 0 ? diffHoldings(prevHoldings, holdings) : { added: [], increased: [], decreased: [], removed: [] };
      nextEtfs[meta.symbol] = {
        symbol: meta.symbol,
        name: meta.name,
        dataDate: todayIso,
        holdings,
        changes
      };
      liveUpdatedCount++;
    } else if (prevEntry) {
      nextEtfs[meta.symbol] = prevEntry;
    }
    await sleep(300);
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    dataDate: todayIso,
    isSeed: liveUpdatedCount === 0 && Boolean(existing.isSeed),
    etfs: nextEtfs
  };
  fs.writeFileSync(ETF_OUT, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`Synced active ETFs: ${liveUpdatedCount}/${ACTIVE_ETFS.length} live updated.`);
}

async function fetchT86Day(ymd) {
  const url = `https://www.twse.com.tw/rwd/zh/fund/T86?response=json&date=${ymd}&selectType=ALLBUT0999`;
  try {
    const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } }, 8000);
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
    return rows;
  } catch (_) {
    return null;
  }
}

function buildRankSlice(dayObjs, who, includeEtf) {
  const agg = {};
  for (const d of dayObjs) {
    for (const r of d.rows) {
      if (!includeEtf && r.symbol.startsWith('00')) continue;
      if (!agg[r.symbol]) agg[r.symbol] = { symbol: r.symbol, name: r.name, foreign: 0, trust: 0, dealer: 0, total: 0 };
      agg[r.symbol].foreign += r.foreign;
      agg[r.symbol].trust += r.trust;
      agg[r.symbol].dealer += r.dealer;
      agg[r.symbol].total += r.total;
    }
  }
  const all = Object.values(agg);
  return {
    buyTop: all.filter(x => x[who] > 0).sort((a, b) => b[who] - a[who]).slice(0, 15),
    sellTop: all.filter(x => x[who] < 0).sort((a, b) => a[who] - b[who]).slice(0, 15)
  };
}

async function syncChipsRank() {
  const collected = [];
  for (let offset = 0; offset <= 40 && collected.length < 20; offset++) {
    const td = taipeiDate(offset);
    if (td.dow === 0 || td.dow === 6) continue;
    const rows = await fetchT86Day(td.ymd);
    if (rows && rows.length > 0) {
      collected.push({ ymd: td.ymd, rows });
    }
    await sleep(300);
  }
  if (collected.length === 0) {
    console.log('No T86 data fetched; skipping chips-rank update.');
    return;
  }
  const windows = [1, 5, 10, 20];
  const whos = ['trust', 'foreign', 'total'];
  const rankings = {};
  for (const days of windows) {
    const slice = collected.slice(0, days);
    for (const who of whos) {
      for (const includeEtf of [0, 1]) {
        const key = `${days}_${who}_${includeEtf}`;
        rankings[key] = {
          days,
          daysFound: slice.length,
          who,
          includeEtf: Boolean(includeEtf),
          latestDate: collected[0].ymd,
          ...buildRankSlice(slice, who, Boolean(includeEtf))
        };
      }
    }
  }
  const payload = {
    updatedAt: new Date().toISOString(),
    latestDate: collected[0].ymd,
    rankings
  };
  fs.writeFileSync(CHIPS_OUT, JSON.stringify(payload), 'utf-8');
  console.log(`Synced chips rankings for ${collected.length} trading days.`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await syncActiveEtfs();
  await syncChipsRank();
}

main().catch(err => {
  console.error(err);
  process.exit(0);
});
