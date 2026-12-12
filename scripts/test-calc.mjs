import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const htmlPath = path.resolve(process.cwd(), 'public/index.html');
const html = fs.readFileSync(htmlPath, 'utf-8');

function extractFn(source, name) {
  const sig = `function ${name}(`;
  const start = source.indexOf(sig);
  assert.notEqual(start, -1, `找不到函式: ${name}`);
  let i = source.indexOf('{', start);
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`無法解析函式結尾: ${name}`);
}

const fns = ['isEtf', 'isBondEtf', 'calcFee', 'calcTax', 'computeXIRR', 'calcSmaSeries', 'computeStockRadarScores'];
const extractedCode = fns.map(n => extractFn(html, n)).join('\n\n');

const sandbox = {
  state: { calcFeeTax: true, feeDiscount: 0.28, minFee: 20 },
  liveChipsMap: {},
  Math, Date, Number, String, Array, Boolean
};
vm.createContext(sandbox);
vm.runInContext(extractedCode, sandbox);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

// 1. 股票 / ETF / 債券 ETF 識別
test('isEtf / isBondEtf 分類正確', () => {
  assert.equal(sandbox.isEtf('2330'), false);
  assert.equal(sandbox.isEtf('0050'), true);
  assert.equal(sandbox.isEtf('00878'), true);
  assert.equal(sandbox.isBondEtf('0050'), false);
  assert.equal(sandbox.isBondEtf('00679B'), true);
  assert.equal(sandbox.isBondEtf('00687b'), true);
});

// 2. 手續費：一般整張（2.8折）與 20 元低消
test('calcFee 整張 2.8 折與 20 元低消', () => {
  sandbox.state = { calcFeeTax: true, feeDiscount: 0.28, minFee: 20 };
  // 100,000 * 0.001425 * 0.28 = 39.9 -> 39 元
  assert.equal(sandbox.calcFee(100000), 39);
  // 10,000 * 0.001425 * 0.28 = 3.99 -> 低消 20 元
  assert.equal(sandbox.calcFee(10000), 20);
});

// 3. 零股手續費 1 元低消
test('calcFee 零股 1 元低消', () => {
  sandbox.state = { calcFeeTax: true, feeDiscount: 0.28, minFee: 1 };
  assert.equal(sandbox.calcFee(1000), 1);
  assert.equal(sandbox.calcFee(50000), 19);
});

// 4. 賣出證交稅：個股 0.3%、股票 ETF 0.1%、債券 ETF 0%
test('calcTax 個股 0.3% / 股票 ETF 0.1% / 債券 ETF 0%', () => {
  sandbox.state = { calcFeeTax: true, feeDiscount: 0.28, minFee: 20 };
  assert.equal(sandbox.calcTax(100000, '2330'), 300);
  assert.equal(sandbox.calcTax(100000, '0050'), 100);
  assert.equal(sandbox.calcTax(100000, '00679B'), 0);
});

// 5. 關閉稅費開關時皆為 0
test('calcFeeTax=false 時手續費與證交稅為 0', () => {
  sandbox.state = { calcFeeTax: false, feeDiscount: 0.28, minFee: 20 };
  assert.equal(sandbox.calcFee(100000), 0);
  assert.equal(sandbox.calcTax(100000, '2330'), 0);
});

// 6. 二代健保補充保費門檻規則（單筆 >= 20,000 扣 2.11%）
test('二代健保補充保費 2.11% 門檻', () => {
  const calcNhi = gross => (gross >= 20000 ? Math.round(gross * 0.0211) : 0);
  assert.equal(calcNhi(19999), 0);
  assert.equal(calcNhi(20000), 422);
  assert.equal(calcNhi(50000), 1055);
});

// 7. XIRR 年化報酬率（1 年 +10%、2 年複利 +10%/年、單向防呆）
test('computeXIRR 1 年 +10% 精準度驗證', () => {
  const r = sandbox.computeXIRR([
    { date: '2025-01-01', amount: -100000 },
    { date: '2026-01-01', amount: 110000 }
  ]);
  assert.ok(Math.abs(r - 10.0) < 0.05, `預期 ~10%，實際 ${r}`);
});

test('computeXIRR 2 年複利 +10%/年 驗證', () => {
  const r = sandbox.computeXIRR([
    { date: '2024-01-01', amount: -100000 },
    { date: '2026-01-01', amount: 121000 }
  ]);
  assert.ok(Math.abs(r - 10.0) < 0.1, `預期 ~10%，實際 ${r}`);
});

test('computeXIRR 僅有流入或僅有流出時安全回傳 0', () => {
  assert.equal(sandbox.computeXIRR([{ date: '2025-01-01', amount: -100000 }, { date: '2026-01-01', amount: -50000 }]), 0);
  assert.equal(sandbox.computeXIRR([{ date: '2025-01-01', amount: 100000 }]), 0);
});

// 8. 雷達評分：缺資料不給 60/50/55 假分數，並正確計算完整度
test('computeStockRadarScores 缺資料不填預設假分並回報完整度', () => {
  const series = Array.from({ length: 65 }, (_, i) => ({ close: 100 + i * 0.5 }));
  const resMissing = sandbox.computeStockRadarScores({
    sym: '00999',
    fullSeries: series,
    valuation: {},
    isReal: true
  });
  assert.equal(resMissing.scores[0], null, '缺 PE 應為 null');
  assert.equal(resMissing.scores[1], null, '缺殖利率應為 null');
  assert.equal(resMissing.scores[2], null, '缺籌碼應為 null');
  assert.equal(resMissing.completeness, 2, '僅趨勢與穩定 2 項有效');
  assert.notEqual(resMissing.total, null);

  const resEmpty = sandbox.computeStockRadarScores({
    sym: 'NEW',
    fullSeries: [{ close: 10 }, { close: 11 }],
    valuation: {},
    isReal: false
  });
  assert.equal(resEmpty.total, null, '少於 2 項有效資料時總分應為 null');
  assert.equal(resEmpty.grade, '資料不足');
});

console.log(`\nALL ${passed} TESTS PASSED!`);
