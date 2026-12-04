import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLink, decimal, normalizeEvidence, normalizeRaw, redact, precheck,
  counts, canRetry, recoverTask
} from '../src/core.js';

const sku = '100123456789012345';
const evidence = (extra = {}) => ({
  verified: true, sku, selfOperated: true, currency: 'CNY',
  strikeState: 'present', strikePrice: '129.90', currentPrice: '99.00',
  shopName: '合成规则测试店铺（非真实查询）', ...extra
});

test('URL：严格限制协议、精确域名、凭证、端口及商品路径', () => {
  const invalid = [
    '', null, '2919299', 'item.jd.com/2919299.html',
    'javascript:https://item.jd.com/2919299.html', 'ftp://item.jd.com/2919299.html',
    'https://item.jd.com.evil.example/2919299.html',
    'https://evil-item.jd.com/2919299.html', 'https://jd.com/2919299.html',
    'https://item.jd.com@evil.example/2919299.html',
    'https://user:pass@item.jd.com/2919299.html',
    'https://item.jd.com:8443/2919299.html',
    'https://item.jd.com/0.html', 'https://item.jd.com/0000.html',
    'https://item.jd.com/12345678901234567890123456.html',
    'https://item.jd.com/123.htm', 'https://item.jd.com/123.html/',
    'https://item.jd.com/a/123.html', 'https://item.jd.com/%31.html',
    'https://item.jd.com/1e10.html', 'https://item.jd.com/-1.html',
    'https://item.jd.com/１２３.html', 'https://item.jd.com./123.html'
  ];
  for (const value of invalid) assert.equal(parseLink(value).valid, false, String(value));
});

test('URL：大数字不经过 Number；健康域名和追踪参数正确规范化', () => {
  for (const id of [sku, '1234567890123456789012345', '000001']) {
    const result = parseLink(` https://item.jd.com/${id}.html?utm_source=test&token=fake#detail `);
    assert.deepEqual(result, {valid: true, sku: id, url: `https://item.jd.com/${id}.html`, health: false});
  }
  assert.deepEqual(parseLink(`http://item.jingdonghealth.cn/${sku}.html?utm_campaign=test`), {
    valid: true, sku, url: `https://item.jingdonghealth.cn/${sku}.html`, health: true
  });
});

test('decimal：以十进制文本保留精度，不接受零、负数、指数或条件价格', () => {
  for (const [input, expected] of [['00012.3400', '12.3400'], ['0.000001', '0.000001'],
    [' 199.90 ', '199.90'], [12.25, '12.25'], ['999999999999.999999', '999999999999.999999']]) {
    assert.equal(decimal(input), expected);
  }
  for (const value of [null, undefined, {}, [], true, 0, '000.000', -1, '-1', '+1',
    '1e2', '1,000', '￥10', '券后10', '.1', '1.', '1.0000001', '1000000000000',
    Infinity, NaN, 0.1 + 0.2]) assert.equal(decimal(value), null, String(value));
});

test('证据：未核验、SKU 不同或真实原始响应一律不猜测字段', () => {
  for (const value of [null, {}, evidence({verified: false}), evidence({sku: 'other'}), evidence({sku: Number(sku)})]) {
    const result = normalizeEvidence(value, sku);
    assert.equal(result.price, null);
    assert.equal(result.current, null);
    assert.equal(result.shop, '待核实');
    assert.equal(result.status, 'review');
  }
  const raw = normalizeRaw({price: '1.00', originalPrice: '20.00', isSelf: true}, sku);
  assert.equal(raw.price, null);
  assert.equal(raw.shop, '待核实');
});

test('证据：仅经确认的自营布尔字段可以确定店铺类型', () => {
  for (const [value, expected] of [[true, '自营'], [false, '非自营'], ['true', '待核实'],
    ['自营', '待核实'], [1, '待核实'], [0, '待核实'], [null, '待核实'], [undefined, '待核实']]) {
    const result = normalizeEvidence(evidence({selfOperated: value}), sku);
    assert.equal(result.shop, expected);
    assert.equal(Object.hasOwn(result, 'screenshot'), false);
    if (expected === '待核实') assert.equal(result.status, 'review');
  }
});

test('证据：明确划线价优先，单一无条件售价才可回填，成功不要求截图', () => {
  const strike = normalizeEvidence(evidence({ordinaryPrices: ['1.00', '2.00']}), sku);
  assert.equal(strike.price, '129.90');
  assert.equal(strike.current, '99.00');
  assert.equal(strike.source, '原始划线价');
  assert.equal(strike.status, 'success');
  assert.equal(Object.hasOwn(strike, 'screenshot'), false);
  assert.doesNotMatch(strike.note, /截图/);
  const ordinary = normalizeEvidence(evidence({strikeState: 'absent', ordinaryPrices: ['019.900'], selfOperated: false}), sku);
  assert.equal(ordinary.price, '19.900');
  assert.equal(ordinary.source, '单一售价回填');
  assert.equal(ordinary.shop, '非自营');
});

test('证据：未知划线状态、多售价、条件售价、无效金额不得推测', () => {
  const cases = [
    {strikeState: 'unknown', ordinaryPrices: ['20']},
    {strikeState: 'absent', ordinaryPrices: ['20', '30']},
    {strikeState: 'absent', ordinaryPrices: ['20'], conditional: true},
    {strikeState: 'absent', ordinaryPrices: []},
    {strikeState: 'present', strikePrice: '0', ordinaryPrices: ['20']},
    {strikeState: 'present', strikePrice: '券后20'},
    {strikeState: 'absent', ordinaryPrices: ['-20']}
  ];
  for (const extra of cases) {
    const result = normalizeEvidence(evidence(extra), sku);
    assert.equal(result.price, null, JSON.stringify(extra));
    assert.equal(result.source, '待核实');
    assert.equal(result.status, 'review');
  }
});

test('证据：非人民币、规格不符、字段冲突禁止回填；过期数据必须待复核', () => {
  for (const extra of [{currency: 'USD'}, {currency: undefined}, {specMismatch: true}, {conflict: true}]) {
    const result = normalizeEvidence(evidence(extra), sku);
    assert.equal(result.price, null);
    assert.equal(result.source, '待核实');
    assert.equal(result.status, 'review');
    if (extra.currency !== 'CNY' && 'currency' in extra) assert.equal(result.current, null);
  }
  const stale = normalizeEvidence(evidence({stale: true}), sku);
  assert.equal(stale.status, 'review');
  assert.match(stale.note, /过期/);
});

test('脱敏：递归处理对象、数组、敏感键、Bearer 和 URL 凭证，且不修改原对象', () => {
  const input = {
    accessToken: 'fake-token', COOKIE: 'fake-cookie', authorization: 'fake-auth',
    password: 'fake-password', clientSecret: 'fake-secret', api_key: 'fake-key',
    'api-key': 'fake-key2', credential: 'fake-credential',
    nested: [{safe: '业务文本000001', text: 'Bearer fake.abc-123'}],
    url: 'https://example.invalid/?token=FAKE&key=FAKE&sign=FAKE&signature=FAKE&secret=FAKE&access_token=FAKE&sku=123'
  };
  const snapshot = structuredClone(input);
  const result = redact(input);
  for (const key of ['accessToken', 'COOKIE', 'authorization', 'password', 'clientSecret', 'api_key', 'api-key', 'credential']) {
    assert.equal(result[key], '[已脱敏]');
  }
  assert.equal(result.nested[0].safe, '业务文本000001');
  assert.equal(result.nested[0].text, 'Bearer [已脱敏]');
  assert.equal(result.url.includes('FAKE'), false);
  assert.match(result.url, /sku=123/);
  assert.deepEqual(input, snapshot);
});

test('脱敏：超过最大递归深度会截断，包括循环引用', () => {
  const cyclic = {}; cyclic.self = cyclic;
  assert.match(JSON.stringify(redact(cyclic)), /超出记录深度/);
});

test('precheck：内部空行保留、尾空行裁剪、重复 SKU 保持独立业务行及原行号', () => {
  const matrix = [
    ['业务编码', '商品名', '规格', '商品链接', '划线价'],
    ['000001', '合成甲', '规格甲', `https://item.jd.com/${sku}.html`, ''],
    [],
    ['000002', '合成乙', '规格乙', `https://item.jd.com/${sku}.html?utm_source=test`, ''],
    ['000003', '健康', '', 'https://item.jingdonghealth.cn/123.html', '50.00'],
    ['000004', '无效', '', 'https://example.invalid/1.html', ''],
    [], ['', '', '', '   ']
  ];
  const result = precheck(matrix, 1, {code: 0, name: 1, spec: 2, link: 3, existing: 4});
  assert.deepEqual({total: result.total, valid: result.valid, invalid: result.invalid,
    duplicates: result.duplicates, unique: result.unique, skipped: result.skipped, queryCount: result.queryCount},
    {total: 5, valid: 3, invalid: 2, duplicates: 1, unique: 2, skipped: 1, queryCount: 1});
  assert.deepEqual(result.rows.map(r => r.rowNumber), [2, 3, 4, 5, 6]);
  assert.deepEqual(result.rows.map(r => r.id), ['r2', 'r3', 'r4', 'r5', 'r6']);
  assert.equal(result.rows[0].code, '000001');
  assert.equal(result.rows[2].code, '000002');
  assert.equal(result.rows[2].spec, '规格乙');
  assert.equal(result.rows[2].original, matrix[3][3]);
  assert.equal(result.rows[3].health, true);
  assert.equal(result.rows[3].status, 'skipped');
  assert.notStrictEqual(result.rows[0], result.rows[2]);
  result.rows[0].attempts.push({id: 'only-first'});
  assert.deepEqual(result.rows[2].attempts, []);
  assert.deepEqual(counts(result.rows), {todo: 2, failed: 2, skipped: 1});
});

test('precheck：空输入、无链接、已有结果跳过及覆盖策略', () => {
  const mapping = {code: 0, name: 1, spec: 2, link: 3, existing: 4};
  assert.equal(precheck([], 1, mapping).total, 0);
  assert.equal(precheck([['表头'], []], 1, mapping).total, 0);
  const matrix = [['表头'], ['000001', '', '', 'https://item.jd.com/123.html', 0]];
  assert.equal(precheck(matrix, 1, mapping).rows[0].status, 'skipped');
  assert.equal(precheck(matrix, 1, mapping, 'overwrite').rows[0].status, 'todo');
  assert.equal(precheck(matrix, 1, {...mapping, existing: -1}).rows[0].status, 'todo');
  assert.equal(precheck([['表头'], ['000001']], 1, mapping).rows[0].status, 'failed');
});

test('恢复：prepared/running 变为 unknown，标记不确定且暂停，绝不自动重发', () => {
  const task = {state: 'active', rows: [
    {status: 'running', sku, attempts: [{id: 'a'}]},
    {status: 'prepared', sku, attempts: []},
    {status: 'partial', sku, attempts: [{completedAt: '2026-11-05T00:00:00Z'}]}
  ]};
  assert.strictEqual(recoverTask(task), task);
  assert.equal(task.state, 'paused');
  assert.deepEqual(task.rows.map(r => r.status), ['unknown', 'unknown', 'partial']);
  assert.equal(task.rows[0].attempts[0].uncertain, true);
  assert.match(task.rows[0].note, /不会自动重发/);
  assert.equal(canRetry(task.rows[0]), false);
  assert.equal(canRetry(task.rows[1]), false);
  const snapshot = structuredClone(task);
  recoverTask(task);
  assert.deepEqual(task, snapshot);
});

test('重试：只允许有 SKU、无任何不确定提交记录的 failed/cancelled', () => {
  for (const status of ['todo', 'prepared', 'running', 'unknown', 'review', 'partial', 'success', 'skipped']) {
    assert.equal(canRetry({status, sku, attempts: []}), false, status);
  }
  for (const status of ['failed', 'cancelled']) {
    assert.equal(canRetry({status, sku, attempts: []}), true);
    assert.equal(canRetry({status, sku: '', attempts: []}), false);
    assert.equal(canRetry({status, sku, attempts: [{uncertain: true}, {uncertain: false}]}), false);
  }
});
