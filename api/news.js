async function safeFetch(url, opts = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Vercel Serverless Function: 透過 Google News RSS 與 PTT Stock 抓取台股新聞與股板熱度
function decodeXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function stripTags(str) {
  return decodeXml(String(str || '').replace(/<[^>]+>/g, ''));
}

function parseRssItems(xml) {
  const items = [];
  const itemMatches = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];
  for (const block of itemMatches.slice(0, 12)) {
    const titleRaw = (block.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const linkRaw = (block.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
    const pubRaw = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '';
    const srcRaw = (block.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1] || 'Google 新聞';

    const fullTitle = decodeXml(titleRaw);
    const source = decodeXml(srcRaw);
    const cleanTitle = fullTitle.replace(/\s*-\s*[^-]+$/, '').trim() || fullTitle;
    let dateStr = '';
    if (pubRaw) {
      const d = new Date(pubRaw);
      if (!Number.isNaN(d.getTime())) dateStr = d.toISOString().slice(0, 10);
    }
    if (cleanTitle && linkRaw) {
      items.push({
        title: cleanTitle,
        link: decodeXml(linkRaw),
        source,
        date: dateStr
      });
    }
  }
  return items;
}

const PTT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
  Cookie: 'over18=1',
  Accept: 'text/html'
};

function parsePttIndex(html) {
  const posts = [];
  const entBlocks = html.split('<div class="r-ent">').slice(1);
  for (const blk of entBlocks) {
    const nrecRaw = stripTags((blk.match(/<div class="nrec">([\s\S]*?)<\/div>/) || [])[1] || '');
    const titleMatch = blk.match(/<div class="title">[\s\S]*?<a href="([^"]+)">([\s\S]*?)<\/a>/);
    if (!titleMatch) continue;
    const href = titleMatch[1].trim();
    const title = decodeXml(stripTags(titleMatch[2]));
    const date = stripTags((blk.match(/<div class="date">([\s\S]*?)<\/div>/) || [])[1] || '').trim();
    const nrecNum = nrecRaw === '爆' ? 100 : (nrecRaw.startsWith('X') ? -10 : (Number(nrecRaw) || 0));
    posts.push({
      title,
      link: href.startsWith('http') ? href : `https://www.ptt.cc${href}`,
      nrec: nrecRaw || '0',
      nrecNum,
      date
    });
  }
  const prevMatch = html.match(/href="([^"]+)"[^>]*>&lsaquo;\s*上頁<\/a>/);
  const prevUrl = prevMatch ? `https://www.ptt.cc${prevMatch[1]}` : null;
  return { posts, prevUrl };
}

const PTT_KEYWORDS = [
  { label: '老蘇／哲哲', type: 'topic', re: /老蘇|哲哲|折折|分析師/ },
  { label: '噴／起飛', type: 'bull', re: /噴|起飛|噴出|大漲|創高|好爽|數錢|嘎爆/ },
  { label: '崩／崩盤', type: 'bear', re: /崩|崩盤|大跌|跳水|綠油油|殺盤|瀑布/ },
  { label: '多蛙／多軍', type: 'bull', re: /多蛙|多軍|做多|買爆|歐印|all\s*in/i },
  { label: '空蛙／空軍', type: 'bear', re: /空蛙|空軍|做空|空爆|放空/ },
  { label: '外資／小兒', type: 'topic', re: /外資|小兒|投信|大媽/ },
  { label: '夜盤／期貨', type: 'topic', re: /夜盤|期貨|台指|台指期|小台/ },
  { label: '反彈／V轉', type: 'bull', re: /反彈|V轉|v轉|止跌|翻紅|抄底/ },
  { label: 'AI／輝達', type: 'topic', re: /\bAI\b|ai|輝達|老黃|算力|伺服器/ },
  { label: '丸子／完了', type: 'bear', re: /丸子|完了|下去|畢業|睡公園|吃土/ },
  { label: '漲停', type: 'bull', re: /漲停|鎖死|亮燈/ },
  { label: '倒貨／出貨', type: 'bear', re: /倒貨|出貨|套牢|住套房|割韭菜/ },
  { label: '995／救命', type: 'bear', re: /995|救命|好慘|虧慘|賠慘/ },
  { label: '匯率／台幣', type: 'topic', re: /匯率|台幣|美金|美元|升值|貶值/ },
  { label: '國安／糖漿', type: 'topic', re: /國安|糖漿|護盤|八大/ }
];

const STOCK_MENTION_DICT = [
  { symbol: 'NVDA', name: '輝達', market: 'US', re: /\bNVDA\b|輝達|老黃|皮衣/i },
  { symbol: 'TSM', name: '台積ADR', market: 'US', re: /\bTSM\b|台積ADR|台積電ADR/i },
  { symbol: '2330', name: '台積電', market: 'TW', re: /\b2330\b|台積電(?!ADR)|台積(?!電?ADR)|護國神山|\bGG\b/ },
  { symbol: '00631L', name: '元大台灣50正2', market: 'TW', re: /\b00631L\b|正二|正2/i },
  { symbol: '0050', name: '元大台灣50', market: 'TW', re: /\b0050\b/ },
  { symbol: '0056', name: '元大高股息', market: 'TW', re: /\b0056\b/ },
  { symbol: '00878', name: '國泰永續高股息', market: 'TW', re: /\b00878\b/ },
  { symbol: '00919', name: '群益台灣精選高息', market: 'TW', re: /\b00919\b/ },
  { symbol: '00713', name: '元大台灣高息低波', market: 'TW', re: /\b00713\b/ },
  { symbol: '00850', name: '元大臺灣ESG永續', market: 'TW', re: /\b00850\b/ },
  { symbol: '00981A', name: '主動統一台股增長', market: 'TW', re: /\b00981A\b/i },
  { symbol: '2317', name: '鴻海', market: 'TW', re: /\b2317\b|鴻海|海公公/ },
  { symbol: '2454', name: '聯發科', market: 'TW', re: /\b2454\b|聯發科|發哥/ },
  { symbol: '2382', name: '廣達', market: 'TW', re: /\b2382\b|廣達/ },
  { symbol: '3231', name: '緯創', market: 'TW', re: /\b3231\b|緯創/ },
  { symbol: '2376', name: '技嘉', market: 'TW', re: /\b2376\b|技嘉/ },
  { symbol: '2327', name: '國巨', market: 'TW', re: /\b2327\b|國巨/ },
  { symbol: '2383', name: '台光電', market: 'TW', re: /\b2383\b|台光電/ },
  { symbol: '1815', name: '富喬', market: 'TW', re: /\b1815\b|富喬/ },
  { symbol: '3017', name: '奇鋐', market: 'TW', re: /\b3017\b|奇鋐/ },
  { symbol: '2303', name: '聯電', market: 'TW', re: /\b2303\b|聯電|二哥/ },
  { symbol: '2603', name: '長榮', market: 'TW', re: /\b2603\b|長榮|阿榮/ },
  { symbol: '2609', name: '陽明', market: 'TW', re: /\b2609\b|陽明/ },
  { symbol: '2881', name: '富邦金', market: 'TW', re: /\b2881\b|富邦金/ },
  { symbol: '2882', name: '國泰金', market: 'TW', re: /\b2882\b|國泰金/ },
  { symbol: '2891', name: '中信金', market: 'TW', re: /\b2891\b|中信金/ },
  { symbol: '2308', name: '台達電', market: 'TW', re: /\b2308\b|台達電/ },
  { symbol: 'TSLA', name: '特斯拉', market: 'US', re: /\bTSLA\b|特斯拉/i },
  { symbol: 'ORCL', name: '甲骨文', market: 'US', re: /\bORCL\b|甲骨文/i },
  { symbol: 'AAPL', name: '蘋果', market: 'US', re: /\bAAPL\b|蘋果/i },
  { symbol: 'AMD', name: '超微', market: 'US', re: /\bAMD\b/i },
  { symbol: 'MU', name: '美光', market: 'US', re: /\bMU\b|美光/i }
];

async function fetchPttStockPulse() {
  const [r0, rSearch] = await Promise.all([
    safeFetch('https://www.ptt.cc/bbs/Stock/index.html', { headers: PTT_HEADERS }),
    safeFetch('https://www.ptt.cc/bbs/Stock/search?q=' + encodeURIComponent('閒聊'), { headers: PTT_HEADERS }).catch(() => null)
  ]);
  if (!r0.ok) throw new Error('PTT HTTP ' + r0.status);
  const html0 = await r0.text();
  const page0 = parsePttIndex(html0);
  let allPosts = [...page0.posts];

  if (page0.prevUrl) {
    try {
      const r1 = await safeFetch(page0.prevUrl, { headers: PTT_HEADERS });
      if (r1.ok) {
        const page1 = parsePttIndex(await r1.text());
        allPosts = [...page1.posts, ...allPosts];
      }
    } catch (_) {}
  }

  // 最新爆文（優先「爆」，其次推文數 >= 50）
  const seenLink = new Set();
  const hotPosts = allPosts
    .filter(p => {
      if (!p.link || seenLink.has(p.link)) return false;
      seenLink.add(p.link);
      return p.nrec === '爆' || p.nrecNum >= 50;
    })
    .sort((a, b) => b.nrecNum - a.nrecNum)
    .slice(0, 6);

  // 透過搜尋頁精準定位最新盤後／盤中閒聊（不怕被新聞洗版），找不到再退回首頁清單
  let searchPosts = [];
  if (rSearch && rSearch.ok) {
    try {
      searchPosts = parsePttIndex(await rSearch.text()).posts;
    } catch (_) {}
  }
  const chatFromSearch = searchPosts.filter(p => p.title.includes('[閒聊]') && (p.title.includes('盤後閒聊') || p.title.includes('盤中閒聊')));
  const chatFromIndex = allPosts.filter(p => p.title.includes('[閒聊]') && (p.title.includes('盤後閒聊') || p.title.includes('盤中閒聊'))).reverse();
  const chatCandidates = chatFromSearch.length > 0 ? chatFromSearch : chatFromIndex;
  const targetChat = chatCandidates[0] || null;

  let chatStats = null;
  let stockRanking = [];

  if (targetChat) {
    const rChat = await safeFetch(targetChat.link, { headers: PTT_HEADERS });
    if (rChat.ok) {
      const chatHtml = await rChat.text();
      const pushBlocks = chatHtml.split('<div class="push">').slice(1);
      const pushes = [];
      for (const pb of pushBlocks) {
        const contentRaw = (pb.match(/<span class="[^"]*push-content[^"]*">([\s\S]*?)<\/span>/) || [])[1] || '';
        const text = decodeXml(stripTags(contentRaw)).replace(/^:\s*/, '').trim();
        if (text) pushes.push(text);
      }

      const kwCounts = PTT_KEYWORDS.map(k => ({ label: k.label, type: k.type, count: 0 }));
      let bullCount = 0;
      let bearCount = 0;
      const stockHits = {};

      for (const text of pushes) {
        PTT_KEYWORDS.forEach((k, idx) => {
          if (k.re.test(text)) {
            kwCounts[idx].count += 1;
            if (k.type === 'bull') bullCount += 1;
            if (k.type === 'bear') bearCount += 1;
          }
        });

        const hitInPush = new Set();
        for (const item of STOCK_MENTION_DICT) {
          if (item.re.test(text)) {
            hitInPush.add(item.symbol);
            if (!stockHits[item.symbol]) {
              stockHits[item.symbol] = { symbol: item.symbol, name: item.name, market: item.market, count: 0, comments: [] };
            }
            stockHits[item.symbol].count += 1;
            if (stockHits[item.symbol].comments.length < 15) {
              stockHits[item.symbol].comments.push(text.slice(0, 90));
            }
          }
        }
        // 自動掃描字典外 4~6 碼台股／ETF 代號
        const codeMatches = text.match(/\b(00\d{2,4}[A-Z]?|[1-9]\d{3})\b/gi) || [];
        for (const rawCode of codeMatches) {
          const code = rawCode.toUpperCase();
          if (hitInPush.has(code)) continue;
          if (/^(199\d|20[0-3]\d|1000|2000|3000|4000|5000|9999)$/.test(code)) continue;
          hitInPush.add(code);
          if (!stockHits[code]) {
            stockHits[code] = { symbol: code, name: code, market: 'TW', count: 0, comments: [] };
          }
          stockHits[code].count += 1;
          if (stockHits[code].comments.length < 15) {
            stockHits[code].comments.push(text.slice(0, 90));
          }
        }
      }

      const totalSent = bullCount + bearCount;
      chatStats = {
        title: targetChat.title,
        link: targetChat.link,
        totalPushes: pushes.length,
        bullCount,
        bearCount,
        bullPct: totalSent > 0 ? Math.round((bullCount / totalSent) * 100) : 50,
        bearPct: totalSent > 0 ? Math.round((bearCount / totalSent) * 100) : 50,
        keywords: kwCounts.filter(k => k.count > 0).sort((a, b) => b.count - a.count).slice(0, 12)
      };

      stockRanking = Object.values(stockHits)
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);
    }
  }

  return {
    hotPosts,
    chatStats,
    stockRanking,
    fetchedAt: new Date().toISOString()
  };
}


const PROGRAM_FEEDS = [
  { name: '理財達人秀', url: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLVu0pIxQ7F-yvxR_dCP_zBgChK3s84b99' },
  { name: '理財達人秀(追盤勢)', url: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLVu0pIxQ7F-w4Sycuf1TrWPXwHTXTs6Mi' },
  { name: '鈔錢部署', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCA_hK5eRICBdSOLlXKESvEg' },
  { name: '錢線百分百', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC_ObC9O0ZQ2FhW6u9_iFlZA' },
  { name: '財經一路發', url: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PL0VpXJuJSa7fR8COvhQ8J6Hpey1lN96h-' },
  { name: '財經一路發', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCOc2A2GJ9-WhjZSUO3nVEgQ', titleFilter: '財經一路發' }
];

const STOCK_ALIAS_MAP = {
  '2330': ['台積電', '台積', '護國神山'],
  '2317': ['鴻海', '海公公'],
  '2454': ['聯發科', '發哥'],
  '2308': ['台達電'],
  '2382': ['廣達'],
  '3231': ['緯創'],
  '0050': ['台灣50', '0050'],
  '0056': ['元大高股息', '0056'],
  '00878': ['00878', '永續高股息'],
  '00919': ['00919'],
  '00631L': ['00631L', '正2', '正二'],
  '2881': ['富邦金'],
  '2882': ['國泰金'],
  '2891': ['中信金']
};

function classifySentiment(text) {
  const bullMatches = (text.match(/上看|創高|史高|買點|撿便宜|大買|買進|反攻|反彈|噴|受惠|看旺|起飛|續強|亮燈|閉眼買|轉強|爆賺|穩了/g) || []).length;
  const bearMatches = (text.match(/小心|警訊|重挫|套牢|減碼|風險|破底|賣超|快逃|下修|暴跌|殺低|追繳|泡沫|危機|承壓|保守|觀望/g) || []).length;
  if (bullMatches > bearMatches && bullMatches >= 1) return '樂觀';
  if (bearMatches > bullMatches && bearMatches >= 1) return '謹慎';
  return '中立';
}

function summarizeProgramText(title, desc) {
  const cleanTitle = String(title || '')
    .replace(/【[^】]+】/g, '')
    .replace(/《[^》]+》/g, '')
    .replace(/│[^│]+│/g, '')
    .replace(/\b20\d{6}[-_]\d+\b/g, '')
    .trim();
  const lines = String(desc || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(s =>
      s.length >= 8 &&
      !/https?:\/\/|reurl\.cc|pse\.is|bit\.ly/i.test(s) &&
      !/下載|APP|訂閱|按讚|小鈴鐺|粉絲團|LINE|詐騙|Podcast|版權|播出時間|官網|線上收聽|更多資訊|加入會員|非凡財經新聞/i.test(s)
    );
  const picked = lines.slice(0, 2).join('；');
  const combined = picked ? `${cleanTitle ? cleanTitle + '。' : ''}${picked}` : cleanTitle;
  return combined.slice(0, 140) + (combined.length > 140 ? '…' : '');
}

function parseYoutubeAtom(xml, programName) {
  const items = [];
  const entries = xml.match(/<entry>([\s\S]*?)<\/entry>/g) || [];
  for (const ent of entries.slice(0, 12)) {
    const title = decodeXml((ent.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
    const link = (ent.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/) || ent.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '';
    const pub = (ent.match(/<published>([\s\S]*?)<\/published>/) || [])[1] || '';
    const desc = decodeXml((ent.match(/<media:description>([\s\S]*?)<\/media:description>/) || [])[1] || '');
    const date = pub ? pub.slice(0, 10) : '';
    if (title && link) {
      items.push({ program: programName, title, desc, link, date });
    }
  }
  return items;
}

async function fetchFinancialPrograms(holdings) {
  const feedResults = await Promise.all(
    PROGRAM_FEEDS.map(async f => {
      try {
        const r = await safeFetch(f.url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/atom+xml, text/xml' } });
        if (!r.ok) return [];
        const parsed = parseYoutubeAtom(await r.text(), f.name);
        return f.titleFilter ? parsed.filter(it => it.title.includes(f.titleFilter)) : parsed;
      } catch (_) {
        return [];
      }
    })
  );

  // 補抓 Google 新聞財經節目／達人觀點（針對使用者前 4 檔持股）
  const topNames = holdings.slice(0, 4).map(h => h.name || h.symbol).filter(Boolean);
  let newsItems = [];
  if (topNames.length > 0) {
    try {
      const q = `(${topNames.join(' OR ')}) (理財達人秀 OR 鈔錢部署 OR 錢線百分百 OR 財經一路發 OR 達人觀點)`;
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
      const nr = await safeFetch(rssUrl, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/rss+xml, text/xml' } });
      if (nr.ok) {
        newsItems = parseRssItems(await nr.text()).map(n => ({
          program: n.source || '財經觀點',
          title: n.title,
          desc: '',
          link: n.link,
          date: n.date
        }));
      }
    } catch (_) {}
  }

  const allRaw = [...feedResults.flat(), ...newsItems];
  const seen = new Set();
  const results = [];

  for (const item of allRaw) {
    if (!item.link || seen.has(item.link)) continue;
    seen.add(item.link);
    const haystack = `${item.title} ${item.desc}`;
    const matched = [];
    for (const h of holdings) {
      const aliases = Array.from(new Set([h.symbol, h.name, ...(STOCK_ALIAS_MAP[h.symbol] || [])].filter(Boolean)));
      if (aliases.some(a => a.length >= 2 && haystack.includes(a))) {
        matched.push({ symbol: h.symbol, name: h.name || h.symbol });
      }
    }
    results.push({
      program: item.program,
      title: item.title,
      summary: summarizeProgramText(item.title, item.desc),
      sentiment: classifySentiment(haystack),
      matchedStocks: matched,
      link: item.link,
      date: item.date || ''
    });
  }

  // 依日期由新到舊排序（不讓舊的命中集數把昨天最新各節目擠到後面；庫存篩選由前端勾選控制）
  results.sort((a, b) => {
    const cmp = String(b.date).localeCompare(String(a.date));
    if (cmp !== 0) return cmp;
    return (b.matchedStocks.length > 0 ? 1 : 0) - (a.matchedStocks.length > 0 ? 1 : 0);
  });

  return results.slice(0, 45);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (String(req.query.programs || '') === '1') {
    try {
      const syms = String(req.query.symbols || '').split(',').map(s => s.trim()).filter(Boolean);
      const names = String(req.query.names || '').split(',').map(s => s.trim());
      const holdings = syms.map((symbol, i) => ({ symbol, name: names[i] || symbol }));
      const items = await fetchFinancialPrograms(holdings);
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({ items, count: items.length, fetchedAt: new Date().toISOString() });
    } catch (err) {
      return res.status(502).json({ error: 'Failed to fetch financial programs', message: err.message });
    }
  }

  if (String(req.query.ptt || '') === '1') {
    try {
      const pttData = await fetchPttStockPulse();
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json(pttData);
    } catch (err) {
      return res.status(502).json({ error: 'Failed to fetch PTT Stock', message: err.message });
    }
  }

  const q = String(req.query.q || '台股').trim();
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;

  try {
    const r = await safeFetch(rssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/rss+xml, text/xml' }
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const xml = await r.text();
    const items = parseRssItems(xml);

    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({ query: q, items, count: items.length });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to fetch news RSS', message: err.message });
  }
};
