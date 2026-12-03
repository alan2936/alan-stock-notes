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
// 1. ?symbols=... -> ETF 即時預估淨值與折溢價 (TWSE MIS all_etf.txt) + 成分股權重
// 2. ?compare=00850,00878 -> 任意兩檔 ETF 成分股重疊度分析
// 3. ?reverse=2330,3017&filter=all|active|passive -> 用 1~3 檔個股反查持有它的 ETF
const MIS_ETF_URL = 'https://mis.twse.com.tw/stock/data/all_etf.txt';
const YF_SUMMARY_BASE = 'https://query1.finance.yahoo.com/v10/finance/quoteSummary/';

// 內建 42 檔台股主流被動與主動式 ETF 成分股資料庫（涵蓋用戶持倉 00850/00878/00981A/00982A 與熱門標的）
const ETF_CATALOG = {
  '0050': { name: '元大台灣50', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 55.2 }, { symbol: '2317', name: '鴻海', weight: 4.9 },
    { symbol: '2454', name: '聯發科', weight: 4.5 }, { symbol: '2308', name: '台達電', weight: 2.1 },
    { symbol: '2382', name: '廣達', weight: 1.9 }, { symbol: '2881', name: '富邦金', weight: 1.8 },
    { symbol: '2882', name: '國泰金', weight: 1.5 }, { symbol: '2891', name: '中信金', weight: 1.4 },
    { symbol: '3711', name: '日月光投控', weight: 1.3 }, { symbol: '2412', name: '中華電', weight: 1.2 }
  ]},
  '006208': { name: '富邦台50', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 55.0 }, { symbol: '2317', name: '鴻海', weight: 4.9 },
    { symbol: '2454', name: '聯發科', weight: 4.5 }, { symbol: '2308', name: '台達電', weight: 2.1 },
    { symbol: '2382', name: '廣達', weight: 1.9 }, { symbol: '2881', name: '富邦金', weight: 1.8 },
    { symbol: '2882', name: '國泰金', weight: 1.5 }, { symbol: '2891', name: '中信金', weight: 1.4 },
    { symbol: '3711', name: '日月光投控', weight: 1.3 }, { symbol: '2412', name: '中華電', weight: 1.2 }
  ]},
  '00850': { name: '元大臺灣ESG永續', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 30.92 }, { symbol: '2454', name: '聯發科', weight: 8.78 },
    { symbol: '2317', name: '鴻海', weight: 4.19 }, { symbol: '2308', name: '台達電', weight: 3.35 },
    { symbol: '3711', name: '日月光投控', weight: 2.70 }, { symbol: '2891', name: '中信金', weight: 1.92 },
    { symbol: '1303', name: '南亞', weight: 1.84 }, { symbol: '2881', name: '富邦金', weight: 1.83 },
    { symbol: '2303', name: '聯電', weight: 1.69 }, { symbol: '2882', name: '國泰金', weight: 1.65 }
  ]},
  '00692': { name: '富邦公司治理', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 48.6 }, { symbol: '2317', name: '鴻海', weight: 4.3 },
    { symbol: '2454', name: '聯發科', weight: 4.1 }, { symbol: '2308', name: '台達電', weight: 2.0 },
    { symbol: '2881', name: '富邦金', weight: 1.9 }, { symbol: '2382', name: '廣達', weight: 1.8 },
    { symbol: '2882', name: '國泰金', weight: 1.6 }, { symbol: '2412', name: '中華電', weight: 1.4 },
    { symbol: '2891', name: '中信金', weight: 1.3 }, { symbol: '3711', name: '日月光投控', weight: 1.2 }
  ]},
  '00922': { name: '國泰台灣領袖50', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 31.8 }, { symbol: '2454', name: '聯發科', weight: 5.4 },
    { symbol: '2317', name: '鴻海', weight: 5.1 }, { symbol: '2308', name: '台達電', weight: 2.9 },
    { symbol: '2382', name: '廣達', weight: 2.6 }, { symbol: '2881', name: '富邦金', weight: 2.5 },
    { symbol: '2882', name: '國泰金', weight: 2.2 }, { symbol: '2891', name: '中信金', weight: 2.0 },
    { symbol: '3711', name: '日月光投控', weight: 1.8 }, { symbol: '2303', name: '聯電', weight: 1.6 }
  ]},
  '00923': { name: '群益台ESG低碳50', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 32.1 }, { symbol: '2454', name: '聯發科', weight: 6.2 },
    { symbol: '2317', name: '鴻海', weight: 4.8 }, { symbol: '2308', name: '台達電', weight: 3.1 },
    { symbol: '2382', name: '廣達', weight: 2.4 }, { symbol: '3711', name: '日月光投控', weight: 2.2 },
    { symbol: '2303', name: '聯電', weight: 2.0 }, { symbol: '2881', name: '富邦金', weight: 1.9 },
    { symbol: '2891', name: '中信金', weight: 1.7 }, { symbol: '2412', name: '中華電', weight: 1.5 }
  ]},
  '00905': { name: 'FT臺灣SMART', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 29.4 }, { symbol: '2317', name: '鴻海', weight: 5.2 },
    { symbol: '2454', name: '聯發科', weight: 4.8 }, { symbol: '2308', name: '台達電', weight: 2.6 },
    { symbol: '2881', name: '富邦金', weight: 2.3 }, { symbol: '2882', name: '國泰金', weight: 2.1 },
    { symbol: '2382', name: '廣達', weight: 2.0 }, { symbol: '2891', name: '中信金', weight: 1.8 },
    { symbol: '3711', name: '日月光投控', weight: 1.6 }, { symbol: '2303', name: '聯電', weight: 1.5 }
  ]},
  '0051': { name: '元大中型100', category: '市值', holdings: [
    { symbol: '3017', name: '奇鋐', weight: 4.8 }, { symbol: '2368', name: '金像電', weight: 3.9 },
    { symbol: '2383', name: '台光電', weight: 3.7 }, { symbol: '3653', name: '健策', weight: 3.4 },
    { symbol: '3037', name: '欣興', weight: 3.1 }, { symbol: '2301', name: '光寶科', weight: 2.8 },
    { symbol: '3665', name: '貿聯-KY', weight: 2.6 }, { symbol: '6223', name: '旺矽', weight: 2.4 },
    { symbol: '2059', name: '川湖', weight: 2.2 }, { symbol: '2449', name: '京元電子', weight: 2.0 }
  ]},
  '0057': { name: '富邦摩台', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 49.5 }, { symbol: '2317', name: '鴻海', weight: 4.6 },
    { symbol: '2454', name: '聯發科', weight: 4.2 }, { symbol: '2308', name: '台達電', weight: 2.0 },
    { symbol: '2382', name: '廣達', weight: 1.8 }, { symbol: '2881', name: '富邦金', weight: 1.7 },
    { symbol: '2882', name: '國泰金', weight: 1.5 }, { symbol: '2891', name: '中信金', weight: 1.4 }
  ]},
  '006203': { name: '元大MSCI台灣', category: '市值', holdings: [
    { symbol: '2330', name: '台積電', weight: 50.1 }, { symbol: '2317', name: '鴻海', weight: 4.7 },
    { symbol: '2454', name: '聯發科', weight: 4.3 }, { symbol: '2308', name: '台達電', weight: 2.1 },
    { symbol: '2382', name: '廣達', weight: 1.8 }, { symbol: '2881', name: '富邦金', weight: 1.7 },
    { symbol: '2882', name: '國泰金', weight: 1.5 }, { symbol: '2891', name: '中信金', weight: 1.4 }
  ]},
  '0056': { name: '元大高股息', category: '高股息', holdings: [
    { symbol: '2603', name: '長榮', weight: 4.8 }, { symbol: '2303', name: '聯電', weight: 4.3 },
    { symbol: '3231', name: '緯創', weight: 4.1 }, { symbol: '2357', name: '華碩', weight: 3.9 },
    { symbol: '2891', name: '中信金', weight: 3.8 }, { symbol: '2301', name: '光寶科', weight: 3.6 },
    { symbol: '2382', name: '廣達', weight: 3.5 }, { symbol: '2379', name: '瑞昱', weight: 3.4 },
    { symbol: '3034', name: '聯詠', weight: 3.3 }, { symbol: '4938', name: '和碩', weight: 3.1 }
  ]},
  '00878': { name: '國泰永續高股息', category: '高股息', holdings: [
    { symbol: '2882', name: '國泰金', weight: 9.2 }, { symbol: '2881', name: '富邦金', weight: 8.6 },
    { symbol: '2303', name: '聯電', weight: 7.4 }, { symbol: '2357', name: '華碩', weight: 5.8 },
    { symbol: '3034', name: '聯詠', weight: 5.4 }, { symbol: '2886', name: '兆豐金', weight: 4.9 },
    { symbol: '2379', name: '瑞昱', weight: 4.6 }, { symbol: '2301', name: '光寶科', weight: 4.4 },
    { symbol: '2891', name: '中信金', weight: 4.3 }, { symbol: '2454', name: '聯發科', weight: 4.2 }
  ]},
  '00919': { name: '群益台灣精選高息', category: '高股息', holdings: [
    { symbol: '2603', name: '長榮', weight: 10.5 }, { symbol: '2891', name: '中信金', weight: 9.4 },
    { symbol: '2303', name: '聯電', weight: 8.8 }, { symbol: '2454', name: '聯發科', weight: 8.1 },
    { symbol: '3034', name: '聯詠', weight: 6.5 }, { symbol: '2882', name: '國泰金', weight: 6.2 },
    { symbol: '2881', name: '富邦金', weight: 5.9 }, { symbol: '5347', name: '世界', weight: 4.2 },
    { symbol: '3005', name: '神基', weight: 3.9 }, { symbol: '2449', name: '京元電子', weight: 3.8 }
  ]},
  '00929': { name: '復華台灣科技優息', category: '高股息', holdings: [
    { symbol: '2454', name: '聯發科', weight: 8.9 }, { symbol: '2303', name: '聯電', weight: 8.2 },
    { symbol: '3711', name: '日月光投控', weight: 7.4 }, { symbol: '3034', name: '聯詠', weight: 6.8 },
    { symbol: '2379', name: '瑞昱', weight: 5.9 }, { symbol: '2301', name: '光寶科', weight: 5.2 },
    { symbol: '2385', name: '群光', weight: 4.8 }, { symbol: '2449', name: '京元電子', weight: 4.5 },
    { symbol: '4938', name: '和碩', weight: 4.3 }, { symbol: '2324', name: '仁寶', weight: 4.1 }
  ]},
  '00713': { name: '元大台灣高息低波', category: '高股息', holdings: [
    { symbol: '2412', name: '中華電', weight: 7.8 }, { symbol: '3045', name: '台灣大', weight: 7.1 },
    { symbol: '4904', name: '遠傳', weight: 6.5 }, { symbol: '1216', name: '統一', weight: 5.9 },
    { symbol: '2886', name: '兆豐金', weight: 5.4 }, { symbol: '2892', name: '第一金', weight: 5.1 },
    { symbol: '2303', name: '聯電', weight: 4.6 }, { symbol: '2357', name: '華碩', weight: 4.3 },
    { symbol: '2385', name: '群光', weight: 4.1 }, { symbol: '5904', name: '寶雅', weight: 3.8 }
  ]},
  '00915': { name: '凱基優選高股息30', category: '高股息', holdings: [
    { symbol: '2891', name: '中信金', weight: 8.5 }, { symbol: '2882', name: '國泰金', weight: 8.1 },
    { symbol: '2886', name: '兆豐金', weight: 7.2 }, { symbol: '2454', name: '聯發科', weight: 6.8 },
    { symbol: '2303', name: '聯電', weight: 6.2 }, { symbol: '3034', name: '聯詠', weight: 5.5 },
    { symbol: '2379', name: '瑞昱', weight: 5.1 }, { symbol: '2357', name: '華碩', weight: 4.8 },
    { symbol: '2301', name: '光寶科', weight: 4.2 }, { symbol: '2603', name: '長榮', weight: 4.0 }
  ]},
  '00918': { name: '大華優利高填息30', category: '高股息', holdings: [
    { symbol: '2603', name: '長榮', weight: 7.9 }, { symbol: '2891', name: '中信金', weight: 7.4 },
    { symbol: '2303', name: '聯電', weight: 6.8 }, { symbol: '2881', name: '富邦金', weight: 6.3 },
    { symbol: '2882', name: '國泰金', weight: 5.8 }, { symbol: '2357', name: '華碩', weight: 5.1 },
    { symbol: '2301', name: '光寶科', weight: 4.5 }, { symbol: '3034', name: '聯詠', weight: 4.2 },
    { symbol: '2379', name: '瑞昱', weight: 3.9 }, { symbol: '2449', name: '京元電子', weight: 3.7 }
  ]},
  '00940': { name: '元大台灣價值高息', category: '高股息', holdings: [
    { symbol: '2603', name: '長榮', weight: 9.1 }, { symbol: '2303', name: '聯電', weight: 4.8 },
    { symbol: '2891', name: '中信金', weight: 4.5 }, { symbol: '2301', name: '光寶科', weight: 4.1 },
    { symbol: '2385', name: '群光', weight: 3.9 }, { symbol: '2357', name: '華碩', weight: 3.7 },
    { symbol: '2454', name: '聯發科', weight: 3.6 }, { symbol: '3034', name: '聯詠', weight: 3.4 },
    { symbol: '2379', name: '瑞昱', weight: 3.2 }, { symbol: '4938', name: '和碩', weight: 3.1 }
  ]},
  '00939': { name: '統一台灣高息動能', category: '高股息', holdings: [
    { symbol: '2454', name: '聯發科', weight: 6.8 }, { symbol: '2303', name: '聯電', weight: 6.1 },
    { symbol: '3711', name: '日月光投控', weight: 5.4 }, { symbol: '2357', name: '華碩', weight: 4.9 },
    { symbol: '3034', name: '聯詠', weight: 4.6 }, { symbol: '2379', name: '瑞昱', weight: 4.3 },
    { symbol: '2412', name: '中華電', weight: 4.0 }, { symbol: '2886', name: '兆豐金', weight: 3.8 }
  ]},
  '00934': { name: '中信成長高股息', category: '高股息', holdings: [
    { symbol: '2454', name: '聯發科', weight: 7.4 }, { symbol: '2603', name: '長榮', weight: 6.5 },
    { symbol: '2303', name: '聯電', weight: 5.9 }, { symbol: '3034', name: '聯詠', weight: 5.2 },
    { symbol: '2379', name: '瑞昱', weight: 4.8 }, { symbol: '2891', name: '中信金', weight: 4.6 },
    { symbol: '2357', name: '華碩', weight: 4.2 }, { symbol: '3711', name: '日月光投控', weight: 3.9 }
  ]},
  '00936': { name: '台新永續高息中小', category: '高股息', holdings: [
    { symbol: '2449', name: '京元電子', weight: 5.8 }, { symbol: '5347', name: '世界', weight: 5.1 },
    { symbol: '3005', name: '神基', weight: 4.7 }, { symbol: '2385', name: '群光', weight: 4.4 },
    { symbol: '3034', name: '聯詠', weight: 4.1 }, { symbol: '2301', name: '光寶科', weight: 3.8 },
    { symbol: '4938', name: '和碩', weight: 3.5 }, { symbol: '2324', name: '仁寶', weight: 3.2 }
  ]},
  '00900': { name: '富邦特選高股息30', category: '高股息', holdings: [
    { symbol: '2603', name: '長榮', weight: 6.4 }, { symbol: '2891', name: '中信金', weight: 6.0 },
    { symbol: '2881', name: '富邦金', weight: 5.5 }, { symbol: '2303', name: '聯電', weight: 5.2 },
    { symbol: '2454', name: '聯發科', weight: 4.9 }, { symbol: '2357', name: '華碩', weight: 4.5 },
    { symbol: '3034', name: '聯詠', weight: 4.1 }, { symbol: '2882', name: '國泰金', weight: 3.9 }
  ]},
  '00701': { name: '國泰股利精選30', category: '高股息', holdings: [
    { symbol: '2412', name: '中華電', weight: 8.6 }, { symbol: '2891', name: '中信金', weight: 8.2 },
    { symbol: '2886', name: '兆豐金', weight: 7.4 }, { symbol: '2892', name: '第一金', weight: 6.9 },
    { symbol: '2890', name: '永豐金', weight: 5.8 }, { symbol: '3045', name: '台灣大', weight: 5.4 },
    { symbol: '1216', name: '統一', weight: 4.9 }, { symbol: '4904', name: '遠傳', weight: 4.6 }
  ]},
  '00946': { name: '群益科技高息成長', category: '高股息', holdings: [
    { symbol: '2454', name: '聯發科', weight: 9.2 }, { symbol: '2303', name: '聯電', weight: 8.4 },
    { symbol: '3711', name: '日月光投控', weight: 7.6 }, { symbol: '3034', name: '聯詠', weight: 6.9 },
    { symbol: '2379', name: '瑞昱', weight: 6.2 }, { symbol: '2449', name: '京元電子', weight: 5.5 },
    { symbol: '2301', name: '光寶科', weight: 4.8 }, { symbol: '2385', name: '群光', weight: 4.3 }
  ]},
  '00944': { name: '野村趨勢動能高息', category: '高股息', holdings: [
    { symbol: '2891', name: '中信金', weight: 4.5 }, { symbol: '2890', name: '永豐金', weight: 4.1 },
    { symbol: '2449', name: '京元電子', weight: 3.9 }, { symbol: '2303', name: '聯電', weight: 3.8 },
    { symbol: '2385', name: '群光', weight: 3.6 }, { symbol: '2357', name: '華碩', weight: 3.4 },
    { symbol: '3005', name: '神基', weight: 3.2 }, { symbol: '2412', name: '中華電', weight: 3.0 }
  ]},
  '0052': { name: '富邦科技', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 62.5 }, { symbol: '2317', name: '鴻海', weight: 6.1 },
    { symbol: '2454', name: '聯發科', weight: 5.8 }, { symbol: '2308', name: '台達電', weight: 2.9 },
    { symbol: '2382', name: '廣達', weight: 2.5 }, { symbol: '3711', name: '日月光投控', weight: 1.9 },
    { symbol: '2303', name: '聯電', weight: 1.5 }, { symbol: '3017', name: '奇鋐', weight: 1.4 }
  ]},
  '00881': { name: '國泰台灣5G+', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 32.4 }, { symbol: '2317', name: '鴻海', weight: 12.8 },
    { symbol: '2454', name: '聯發科', weight: 10.6 }, { symbol: '2308', name: '台達電', weight: 5.4 },
    { symbol: '2382', name: '廣達', weight: 4.8 }, { symbol: '2303', name: '聯電', weight: 3.9 },
    { symbol: '3711', name: '日月光投控', weight: 3.5 }, { symbol: '2345', name: '智邦', weight: 3.2 }
  ]},
  '00891': { name: '中信關鍵半導體', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 21.5 }, { symbol: '2454', name: '聯發科', weight: 19.2 },
    { symbol: '3711', name: '日月光投控', weight: 11.4 }, { symbol: '2303', name: '聯電', weight: 9.8 },
    { symbol: '3034', name: '聯詠', weight: 6.4 }, { symbol: '2379', name: '瑞昱', weight: 5.9 },
    { symbol: '2449', name: '京元電子', weight: 4.5 }, { symbol: '3661', name: '世芯-KY', weight: 4.1 }
  ]},
  '00892': { name: '富邦台灣半導體', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 26.2 }, { symbol: '2454', name: '聯發科', weight: 16.5 },
    { symbol: '3711', name: '日月光投控', weight: 9.8 }, { symbol: '2303', name: '聯電', weight: 7.6 },
    { symbol: '3034', name: '聯詠', weight: 5.4 }, { symbol: '2379', name: '瑞昱', weight: 4.9 },
    { symbol: '3661', name: '世芯-KY', weight: 4.2 }, { symbol: '2449', name: '京元電子', weight: 3.8 }
  ]},
  '00927': { name: '群益半導體收益', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 16.8 }, { symbol: '2454', name: '聯發科', weight: 15.9 },
    { symbol: '2303', name: '聯電', weight: 12.6 }, { symbol: '3711', name: '日月光投控', weight: 11.2 },
    { symbol: '3034', name: '聯詠', weight: 8.4 }, { symbol: '2379', name: '瑞昱', weight: 7.2 },
    { symbol: '2449', name: '京元電子', weight: 5.6 }, { symbol: '5347', name: '世界', weight: 4.3 }
  ]},
  '00935': { name: '野村臺灣新科技50', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 30.8 }, { symbol: '2454', name: '聯發科', weight: 12.4 },
    { symbol: '2308', name: '台達電', weight: 6.2 }, { symbol: '3711', name: '日月光投控', weight: 4.9 },
    { symbol: '2382', name: '廣達', weight: 4.4 }, { symbol: '2345', name: '智邦', weight: 3.8 },
    { symbol: '3017', name: '奇鋐', weight: 3.5 }, { symbol: '3661', name: '世芯-KY', weight: 3.2 }
  ]},
  '00904': { name: '新光臺灣半導體30', category: '科技', holdings: [
    { symbol: '2330', name: '台積電', weight: 31.2 }, { symbol: '2454', name: '聯發科', weight: 15.8 },
    { symbol: '3711', name: '日月光投控', weight: 9.1 }, { symbol: '2303', name: '聯電', weight: 7.4 },
    { symbol: '3034', name: '聯詠', weight: 5.2 }, { symbol: '2379', name: '瑞昱', weight: 4.6 },
    { symbol: '3661', name: '世芯-KY', weight: 3.9 }, { symbol: '2449', name: '京元電子', weight: 3.4 }
  ]},
  '00947': { name: '台新臺灣IC設計', category: '科技', holdings: [
    { symbol: '2454', name: '聯發科', weight: 12.1 }, { symbol: '2308', name: '台達電', weight: 9.8 },
    { symbol: '3034', name: '聯詠', weight: 9.2 }, { symbol: '2379', name: '瑞昱', weight: 8.6 },
    { symbol: '3661', name: '世芯-KY', weight: 7.9 }, { symbol: '3443', name: '創意', weight: 7.4 },
    { symbol: '5274', name: '信驊', weight: 6.8 }, { symbol: '6531', name: '愛普*', weight: 4.5 }
  ]},
  // 主動式台股 ETF
  '00981A': { name: '主動統一台股增長', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 15.40 }, { symbol: '2454', name: '聯發科', weight: 7.71 },
    { symbol: '3017', name: '奇鋐', weight: 7.49 }, { symbol: '2383', name: '台光電', weight: 6.20 },
    { symbol: '3711', name: '日月光投控', weight: 5.40 }, { symbol: '2368', name: '金像電', weight: 4.95 },
    { symbol: '6669', name: '緯穎', weight: 4.60 }, { symbol: '3665', name: '貿聯-KY', weight: 4.30 },
    { symbol: '2308', name: '台達電', weight: 4.10 }, { symbol: '3653', name: '健策', weight: 3.80 }
  ]},
  '00982A': { name: '主動群益台灣強棒', category: '主動', holdings: [
    { symbol: '2454', name: '聯發科', weight: 9.11 }, { symbol: '2330', name: '台積電', weight: 8.86 },
    { symbol: '3105', name: '穩懋', weight: 8.06 }, { symbol: '6531', name: '愛普*', weight: 6.20 },
    { symbol: '6139', name: '亞翔', weight: 6.18 }, { symbol: '3491', name: '昇達科', weight: 5.07 },
    { symbol: '2383', name: '台光電', weight: 3.43 }, { symbol: '3017', name: '奇鋐', weight: 3.40 },
    { symbol: '6223', name: '旺矽', weight: 3.05 }, { symbol: '3008', name: '大立光', weight: 2.95 }
  ]},
  '00406A': { name: '主動中信台灣收益', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 9.27 }, { symbol: '2383', name: '台光電', weight: 6.76 },
    { symbol: '2454', name: '聯發科', weight: 6.62 }, { symbol: '3711', name: '日月光投控', weight: 5.80 },
    { symbol: '2308', name: '台達電', weight: 4.90 }, { symbol: '3017', name: '奇鋐', weight: 4.40 },
    { symbol: '2891', name: '中信金', weight: 4.10 }, { symbol: '2368', name: '金像電', weight: 3.80 }
  ]},
  '00403A': { name: '主動統一升級50', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 15.76 }, { symbol: '3017', name: '奇鋐', weight: 6.34 },
    { symbol: '2454', name: '聯發科', weight: 6.07 }, { symbol: '3711', name: '日月光投控', weight: 5.20 },
    { symbol: '3661', name: '世芯-KY', weight: 4.60 }, { symbol: '2360', name: '致茂', weight: 4.10 },
    { symbol: '2383', name: '台光電', weight: 3.90 }, { symbol: '2308', name: '台達電', weight: 3.60 }
  ]},
  '00991A': { name: '主動復華未來50', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 16.09 }, { symbol: '2383', name: '台光電', weight: 7.80 },
    { symbol: '3017', name: '奇鋐', weight: 7.40 }, { symbol: '2368', name: '金像電', weight: 5.90 },
    { symbol: '2308', name: '台達電', weight: 5.20 }, { symbol: '6223', name: '旺矽', weight: 4.70 },
    { symbol: '3665', name: '貿聯-KY', weight: 4.30 }, { symbol: '3653', name: '健策', weight: 3.90 }
  ]},
  '00992A': { name: '主動群益科技創新', category: '主動', holdings: [
    { symbol: '3665', name: '貿聯-KY', weight: 7.81 }, { symbol: '2330', name: '台積電', weight: 6.74 },
    { symbol: '3017', name: '奇鋐', weight: 6.49 }, { symbol: '2383', name: '台光電', weight: 5.40 },
    { symbol: '1560', name: '中砂', weight: 4.80 }, { symbol: '6223', name: '旺矽', weight: 4.30 },
    { symbol: '2368', name: '金像電', weight: 4.10 }, { symbol: '3037', name: '欣興', weight: 3.80 }
  ]},
  '00985A': { name: '主動野村台灣50', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 13.43 }, { symbol: '3653', name: '健策', weight: 5.20 },
    { symbol: '2308', name: '台達電', weight: 4.10 }, { symbol: '2454', name: '聯發科', weight: 3.90 },
    { symbol: '3017', name: '奇鋐', weight: 3.70 }, { symbol: '2383', name: '台光電', weight: 3.50 },
    { symbol: '2345', name: '智邦', weight: 3.20 }, { symbol: '3711', name: '日月光投控', weight: 3.00 }
  ]},
  '00400A': { name: '主動國泰動能高息', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 12.15 }, { symbol: '2454', name: '聯發科', weight: 7.25 },
    { symbol: '2383', name: '台光電', weight: 5.90 }, { symbol: '2882', name: '國泰金', weight: 4.80 },
    { symbol: '2881', name: '富邦金', weight: 4.40 }, { symbol: '2303', name: '聯電', weight: 4.10 },
    { symbol: '3017', name: '奇鋐', weight: 3.80 }, { symbol: '2308', name: '台達電', weight: 3.50 }
  ]},
  '00980A': { name: '主動野村臺灣優選', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 10.28 }, { symbol: '2454', name: '聯發科', weight: 6.25 },
    { symbol: '2383', name: '台光電', weight: 5.43 }, { symbol: '3017', name: '奇鋐', weight: 4.90 },
    { symbol: '2308', name: '台達電', weight: 4.50 }, { symbol: '3653', name: '健策', weight: 4.10 },
    { symbol: '2345', name: '智邦', weight: 3.80 }, { symbol: '3711', name: '日月光投控', weight: 3.50 }
  ]},
  '00405A': { name: '主動富邦台灣龍耀', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 8.46 }, { symbol: '2454', name: '聯發科', weight: 6.65 },
    { symbol: '3665', name: '貿聯-KY', weight: 6.10 }, { symbol: '3017', name: '奇鋐', weight: 5.20 },
    { symbol: '2383', name: '台光電', weight: 4.70 }, { symbol: '2881', name: '富邦金', weight: 4.20 },
    { symbol: '2308', name: '台達電', weight: 3.90 }, { symbol: '2368', name: '金像電', weight: 3.60 }
  ]},
  '00407A': { name: '主動凱基台灣', category: '主動', holdings: [
    { symbol: '2330', name: '台積電', weight: 12.23 }, { symbol: '2383', name: '台光電', weight: 6.95 },
    { symbol: '3017', name: '奇鋐', weight: 6.54 }, { symbol: '2454', name: '聯發科', weight: 5.30 },
    { symbol: '2308', name: '台達電', weight: 4.60 }, { symbol: '3653', name: '健策', weight: 4.20 },
    { symbol: '2368', name: '金像電', weight: 3.80 }, { symbol: '3711', name: '日月光投控', weight: 3.50 }
  ]},
  '00984A': { name: '主動安聯台灣高息', category: '主動', holdings: [
    { symbol: '3017', name: '奇鋐', weight: 3.87 }, { symbol: '6505', name: '台塑化', weight: 3.68 },
    { symbol: '1303', name: '南亞', weight: 3.22 }, { symbol: '2891', name: '中信金', weight: 3.10 },
    { symbol: '2303', name: '聯電', weight: 2.95 }, { symbol: '2454', name: '聯發科', weight: 2.80 },
    { symbol: '2330', name: '台積電', weight: 2.65 }, { symbol: '2890', name: '永豐金', weight: 2.50 }
  ]}
};

function toNum(v) {
  const cleaned = String(v || '').replace(/[,%]/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '--') return null;
  const n = Number(cleaned);
  return Number.isNaN(n) ? null : n;
}

async function fetchMisEtfNavMap(symbolSet) {
  const navMap = {};
  try {
    const r = await safeFetch(MIS_ETF_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json, text/plain' }
    }, 8000);
    if (!r.ok) return navMap;
    const text = await r.text();
    const json = JSON.parse(text);
    const list = [];
    if (Array.isArray(json?.a1)) list.push(...json.a1);
    if (Array.isArray(json?.a2)) list.push(...json.a2);
    if (Array.isArray(json?.msgArray)) list.push(...json.msgArray);
    for (const item of list) {
      const code = String(item?.a || '').trim();
      if (!code) continue;
      if (symbolSet.size > 0 && !symbolSet.has(code)) continue;
      const marketPrice = toNum(item.e);
      const nav = toNum(item.f) || toNum(item.h);
      let premiumPct = toNum(item.g);
      if (premiumPct === null && marketPrice && nav && nav > 0) {
        premiumPct = ((marketPrice - nav) / nav) * 100;
      }
      if (nav && nav > 0) {
        navMap[code] = {
          symbol: code,
          name: String(item.b || '').trim(),
          marketPrice,
          nav: Number(nav.toFixed(2)),
          premiumPct: premiumPct !== null ? Number(premiumPct.toFixed(2)) : null,
          time: String(item.i || '').trim()
        };
      }
    }
  } catch (_) {}
  return navMap;
}

async function fetchDynamicEtfHoldings(sym) {
  if (ETF_CATALOG[sym]) {
    return ETF_CATALOG[sym].holdings;
  }
  for (const suffix of ['.TW', '.TWO']) {
    try {
      const url = `${YF_SUMMARY_BASE}${encodeURIComponent(sym + suffix)}?modules=topHoldings`;
      const r = await safeFetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      if (!r.ok) continue;
      const j = await r.json();
      const holdings = j?.quoteSummary?.result?.[0]?.topHoldings?.holdings || [];
      const parsed = holdings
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

function computeOverlap(symA, listA, symB, listB) {
  const mapA = new Map(listA.map(h => [h.symbol, h]));
  const mapB = new Map(listB.map(h => [h.symbol, h]));
  const shared = [];
  let overlapPct = 0;
  for (const [s, itemA] of mapA.entries()) {
    const itemB = mapB.get(s);
    if (itemB) {
      const minW = Math.min(itemA.weight, itemB.weight);
      overlapPct += minW;
      shared.push({
        symbol: s,
        name: itemA.name || itemB.name || s,
        weightA: Number(itemA.weight.toFixed(2)),
        weightB: Number(itemB.weight.toFixed(2)),
        overlapWeight: Number(minW.toFixed(2))
      });
    }
  }
  shared.sort((x, y) => y.overlapWeight - x.overlapWeight);
  return {
    symA,
    nameA: ETF_CATALOG[symA]?.name || symA,
    symB,
    nameB: ETF_CATALOG[symB]?.name || symB,
    countA: listA.length,
    countB: listB.length,
    overlapPct: Number(Math.min(100, overlapPct).toFixed(2)),
    sharedCount: shared.length,
    shared
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    // 1. ETF 重疊度比較 (?compare=00850,00878)
    const compareRaw = String(req.query.compare || '').trim();
    if (compareRaw) {
      const pair = compareRaw.split(',').map(s => s.trim().toUpperCase()).filter(s => /^[A-Z0-9._-]{2,12}$/.test(s)).slice(0, 2);
      if (pair.length !== 2) {
        return res.status(400).json({ error: 'Please provide two ETF symbols' });
      }
      const [listA, listB] = await Promise.all([
        fetchDynamicEtfHoldings(pair[0]),
        fetchDynamicEtfHoldings(pair[1])
      ]);
      const result = computeOverlap(pair[0], listA, pair[1], listB);
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json(result);
    }

    // 2. 用個股反查 ETF (?reverse=2330,3017&filter=all|active|passive)
    const reverseRaw = String(req.query.reverse || '').trim();
    if (reverseRaw) {
      const targetSyms = Array.from(new Set(
        reverseRaw.split(/[,\s]+/).map(s => s.trim().toUpperCase()).filter(s => /^[A-Z0-9._-]{2,12}$/.test(s)).slice(0, 3)
      ));
      const filterMode = String(req.query.filter || 'all');
      if (targetSyms.length === 0) {
        return res.status(400).json({ error: 'Please provide stock symbol(s)' });
      }
      const matches = [];
      for (const [etfSym, meta] of Object.entries(ETF_CATALOG)) {
        if (filterMode === 'active' && meta.category !== '主動') continue;
        if (filterMode === 'passive' && meta.category === '主動') continue;
        const hMap = new Map(meta.holdings.map(h => [h.symbol.toUpperCase(), h]));
        const found = [];
        let totalWeight = 0;
        let allHit = true;
        for (const t of targetSyms) {
          const hit = hMap.get(t);
          if (!hit) { allHit = false; break; }
          found.push({ symbol: t, name: hit.name, weight: hit.weight });
          totalWeight += hit.weight;
        }
        if (allHit) {
          matches.push({
            etfSymbol: etfSym,
            etfName: meta.name,
            category: meta.category,
            totalWeight: Number(totalWeight.toFixed(2)),
            matchedStocks: found
          });
        }
      }
      matches.sort((a, b) => b.totalWeight - a.totalWeight);
      res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      return res.status(200).json({
        querySymbols: targetSyms,
        catalogCount: Object.keys(ETF_CATALOG).length,
        matches
      });
    }

    // 3. 預設：ETF 折溢價與成分股清單 (?symbols=...)
    const rawSymbols = String(req.query.symbols || '')
      .split(',').map(s => s.trim()).filter(s => /^(\^[A-Z0-9._-]{1,12}|[A-Z0-9._-]{1,12})$/i.test(s)).slice(0, 30);
    const symbolSet = new Set(rawSymbols);

    const navMap = await fetchMisEtfNavMap(symbolSet);
    const holdingsMap = {};
    const etfCandidates = rawSymbols.filter(s => /^00\d+/.test(s) || ETF_CATALOG[s]);
    await Promise.all(
      etfCandidates.map(async sym => {
        const list = await fetchDynamicEtfHoldings(sym);
        if (list.length > 0) holdingsMap[sym] = list;
      })
    );

    const catalog = Object.entries(ETF_CATALOG).map(([symbol, info]) => ({
      symbol,
      name: info.name,
      category: info.category
    }));

    res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');
    return res.status(200).json({ navMap, holdingsMap, catalog, count: Object.keys(navMap).length });
  } catch (err) {
    return res.status(502).json({ error: 'Failed to fetch ETF info' });
  }
};
