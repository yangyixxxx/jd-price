import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, writeFile, readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import {precheck, normalizeEvidence} from '../src/core.js';
import {
  readWorkbook, autoMap, suggestSheet, makeTemplate, makeDemo, exportWorkbook, toBase64, fromBase64
} from '../src/workbook.js';

const artifacts = new URL('../artifacts/', import.meta.url);
const sheet = '商品表_合成测试';
const disclaimer = '合成规则测试，非真实查询数据；未调用任何连接器或付费接口；价格和店铺仅用于单元测试。';
const header = ['睿择编码', '商品名', '规格', '商品链接', '过往三方价格', '划线价', '截图', '店铺类型'];
const input = [
  [disclaimer], header,
  ['000001', '合成划线价（非真实）', '规格A', 'https://item.jd.com/123.html', '业务原文001.20', '', '原截图文本', '原店铺文本'],
  [],
  ['000002', '重复SKU独立业务行（非真实）', '规格B', 'https://item.jd.com/123.html?utm_source=synthetic', '', '', '', ''],
  ['000003', '失败空链接（非真实）', '规格C', '', '', '', '', ''],
  ['000004', '健康已有价格跳过（非真实）', '规格D', 'https://item.jingdonghealth.cn/456.html', '', '888.00', '保留原截图', '原店铺类型'],
  ['000005', '大数字冲突（非真实）', '', 'https://item.jd.com/100123456789012345.html', '', '', '', ''],
  ['000006', '请求失败（非真实）', '', 'https://item.jd.com/789.html', '', '', '', ''],
  ['000007', '结果未知（非真实）', '', 'https://item.jd.com/790.html', '', '', '', ''],
  ['000008', '条件价格不回填（非真实）', '', 'https://item.jd.com/791.html', '', '', '', ''],
  ['000009', '店铺未核实（非真实）', '', 'https://item.jd.com/792.html', '', '', '', '']
];
let sourceXlsx;
let sourceXls;

function buildSource(type) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(input), sheet);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['测试说明'], [disclaimer]]), '测试说明_非真实数据');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['业务编码', '原始文本'], ['000001', '保持原样的独立工作表']]), '保留业务表_测试');
  return Buffer.from(XLSX.write(wb, {type: 'buffer', bookType: type}));
}

function buildTask(extension) {
  const matrix = readWorkbook(extension === 'xls' ? sourceXls : sourceXlsx).matrices[sheet];
  const checked = precheck(matrix, 2, autoMap(matrix[1]));
  const task = {id: '规则测试_非真实查询', sheet, headerRow: 2, extension, xlsConsent: true, rows: checked.rows};
  for (const row of task.rows) {
    if (row.status !== 'todo') continue;
    if (row.rowNumber === 9) {row.status = 'failed'; row.note = '合成请求失败，未发起真实查询'; continue;}
    if (row.rowNumber === 10) {row.status = 'unknown'; row.note = '合成结果未知，禁止自动重发'; continue;}
    const extra = row.rowNumber === 5 ? {strikeState: 'absent', ordinaryPrices: ['49.50'], selfOperated: false}
      : row.rowNumber === 8 ? {conflict: true}
      : row.rowNumber === 11 ? {strikeState: 'absent', ordinaryPrices: ['1.00'], conditional: true}
      : row.rowNumber === 12 ? {selfOperated: undefined} : {};
    row.result = normalizeEvidence({verified: true, sku: row.sku, currency: 'CNY', selfOperated: true,
      strikeState: 'present', strikePrice: '129.90', currentPrice: '99.00',
      shopName: '合成店铺（非真实查询）', ...extra}, row.sku);
    row.status = row.result.status;
    row.note = `非真实查询；${row.result.note}`;
    row.attempts = [{completedAt: '2026-11-05T00:00:00Z', evidencePath: null}];
  }
  return task;
}

before(async () => {
  await mkdir(artifacts, {recursive: true});
  sourceXlsx = buildSource('xlsx');
  sourceXls = buildSource('biff8');
  await writeFile(new URL('规则测试输入_非真实查询.xlsx', artifacts), sourceXlsx);
  await writeFile(new URL('规则测试输入_非真实查询.xls', artifacts), sourceXls);
});

for (const extension of ['xlsx', 'xls']) {
  test(`SheetJS：实际 ${extension} 文件重新导入、多工作表、空行、业务文本和大数字 SKU`, async () => {
    const bytes = await readFile(new URL(`规则测试输入_非真实查询.${extension}`, artifacts));
    const parsed = readWorkbook(bytes);
    assert.deepEqual(parsed.names, [sheet, '测试说明_非真实数据', '保留业务表_测试']);
    const matrix = parsed.matrices[sheet];
    assert.equal(matrix.length, input.length);
    assert.equal(matrix[2][0], '000001');
    assert.equal(matrix[2][4], '业务原文001.20');
    assert.ok(matrix[3].every(v => v === ''));
    assert.equal(matrix[7][3], 'https://item.jd.com/100123456789012345.html');
    assert.equal(parsed.matrices['保留业务表_测试'][1][0], '000001');
    assert.deepEqual(autoMap(matrix[1]), {link: 3, code: 0, name: 1, spec: 2, existing: 5});
    console.log(`REOPEN_INPUT ${extension}: ${fileURLToPath(new URL(`规则测试输入_非真实查询.${extension}`, artifacts))}; sheets=${parsed.names.length}; dataRows=${matrix.length - 2}`);
  });

  test(`ExcelJS：${extension} 另存实际文件后重开，原始行、000001、数值价格和失败空值`, async () => {
    const task = buildTask(extension);
    const filename = extension === 'xlsx' ? '规则测试结果_非真实查询.xlsx' : '规则测试结果_xls转换_非真实查询.xlsx';
    const target = new URL(filename, artifacts);
    const output = await exportWorkbook(task, extension === 'xlsx' ? sourceXlsx : sourceXls);
    assert.ok(output.byteLength > 0);
    await writeFile(target, Buffer.from(output));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await readFile(target));
    assert.equal(wb.worksheets.length, 3);
    const ws = wb.getWorksheet(sheet);
    assert.ok(ws.rowCount > 2);
    assert.equal(ws.rowCount, input.length);
    assert.equal(ws.getCell('A1').value, disclaimer);
    assert.equal(ws.getCell('A3').value, '000001');
    assert.equal(ws.getCell('A3').type, ExcelJS.ValueType.String);
    assert.equal(ws.getCell('A5').value, '000002');
    assert.equal(ws.getCell('D5').value, input[4][3]);
    assert.equal(ws.getCell('A4').value ?? '', '');
    for (let row = 3; row <= input.length; row++) {
      for (let col = 1; col <= 5; col++) {
        assert.equal(ws.getRow(row).getCell(col).value ?? '', input[row - 1][col - 1] ?? '', `original row=${row} col=${col}`);
      }
    }
    const locations = {};
    ws.getRow(2).eachCell((cell, col) => {locations[cell.text] = col;});
    const cell = (row, title) => ws.getRow(row).getCell(locations[title]);
    assert.equal(cell(3, '划线价').value, 129.9);
    assert.equal(cell(3, '划线价').type, ExcelJS.ValueType.Number);
    assert.equal(cell(3, '当前价格').value, 99);
    assert.equal(cell(3, '当前价格').type, ExcelJS.ValueType.Number);
    assert.equal(cell(3, '划线价').numFmt, '0.00####');
    assert.equal(cell(5, '划线价').value, 49.5);
    assert.equal(cell(5, '店铺类型').value, '非自营');
    assert.equal(cell(8, '京东商品ID').value, '100123456789012345');
    assert.equal(cell(8, '京东商品ID').type, ExcelJS.ValueType.String);
    for (const row of [4, 6, 8, 9, 10, 11]) assert.equal(cell(row, '划线价').value, null, `blank strike row ${row}`);
    for (const row of [4, 6, 9, 10]) assert.equal(cell(row, '当前价格').value, null, `blank current row ${row}`);
    assert.equal(cell(9, '处理状态').value, '失败');
    assert.equal(cell(10, '处理状态').value, '结果未知');
    assert.equal(cell(12, '店铺类型').value, '待核实');
    assert.equal(cell(7, '划线价').value, '888.00');
    assert.equal(cell(7, '店铺类型').value, '原店铺类型');
    assert.equal(ws.getCell('G7').value, '保留原截图');
    assert.equal(cell(7, '处理状态').value, null);
    assert.equal(wb.getWorksheet('保留业务表_测试').getCell('A2').value, '000001');
    assert.equal(wb.getWorksheet('测试说明_非真实数据').getCell('A2').value, disclaimer);
    const reread = readWorkbook(await readFile(target));
    assert.equal(reread.matrices[sheet].length, input.length);
    console.log(`REOPEN_OUTPUT ${extension}: ${fileURLToPath(target)}; sheets=${wb.worksheets.length}; rows=${ws.rowCount}; headerRows=2; dataRows=${ws.rowCount - 2}; taskRows=${task.rows.length}; nonblankBusinessRows=${input.slice(2).filter(row => row.length > 0).length}`);
  });
}

test('上传表适配：识别 RZ码、商品名称、商品规格、链接，并优先选择带商品链接的工作表', () => {
  const names=['不含链接','含链接','Sheet3'];
  const matrices={
    '不含链接':[['RZ码','商品名称','商品规格'],['RZ0001','商品甲','1盒']],
    '含链接':[['RZ码','商品名称','商品规格','链接'],['RZ0002','商品乙','2盒','https://item.jingdonghealth.cn/12345.html?tracking=ignored']],
    'Sheet3':[]
  };
  assert.equal(suggestSheet(names,matrices),'含链接');
  assert.deepEqual(autoMap(matrices['含链接'][0]),{link:3,code:0,name:1,spec:2,existing:-1});
  const checked=precheck(matrices['含链接'],1,autoMap(matrices['含链接'][0]));
  assert.equal(checked.total,1);assert.equal(checked.valid,1);
  assert.equal(checked.rows[0].code,'RZ0002');assert.equal(checked.rows[0].sku,'12345');
  assert.equal(checked.rows[0].original,matrices['含链接'][1][3]);
});

test('makeTemplate：写入指定模板并重新打开，样例是输入且000001仍为文本', async () => {
  const target = new URL('京东查价输入模板.xlsx', artifacts);
  await writeFile(target, Buffer.from(makeTemplate()));
  const reopened = readWorkbook(await readFile(target));
  assert.deepEqual(reopened.names, ['商品表']);
  assert.equal(reopened.matrices['商品表'].length, 2);
  assert.equal(reopened.matrices['商品表'][1][0], '000001');
  assert.match(reopened.matrices['商品表'][1][1], /非查询结果/);
  assert.equal(reopened.matrices['商品表'][1][5], '');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await readFile(target));
  assert.equal(wb.getWorksheet('商品表').getCell('A2').type, ExcelJS.ValueType.String);
  console.log(`REOPEN_TEMPLATE: ${fileURLToPath(target)}; rows=2; sampleInputRows=1; queryResultRows=0`);
});

test('makeDemo：.xls/.xlsx 演示输入多表且无伪造价格', () => {
  for (const type of ['xlsx', 'biff8']) {
    const parsed = readWorkbook(makeDemo(type));
    assert.equal(parsed.names.length, 2);
    assert.equal(parsed.matrices['商品表'].length, 7);
    assert.equal(parsed.matrices['商品表'][1][0], '000001');
    for (const row of parsed.matrices['商品表'].slice(1)) assert.equal(row[5], '');
    assert.match(parsed.matrices['说明'][1][0], /没有伪造的查询结果/);
  }
});

test('ExcelJS：.xls 未明确同意转换时拒绝另存', async () => {
  const task = buildTask('xls'); task.xlsConsent = false;
  await assert.rejects(exportWorkbook(task, sourceXls), /必须明确同意/);
});

test('ExcelJS：重复结果列必须拒绝写入，避免覆盖错误列', async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['商品链接', '划线价', '划线价'], ['https://item.jd.com/1.html']]), '重复结果列_测试');
  const source = XLSX.write(wb, {type: 'buffer', bookType: 'xlsx'});
  await assert.rejects(exportWorkbook({extension: 'xlsx', sheet: '重复结果列_测试', headerRow: 1, rows: []}, source), /结果列.*重复/);
});

test('导入限制：超过15MB或200列拒绝读取', () => {
  assert.throws(() => readWorkbook(new Uint8Array(15 * 1024 * 1024 + 1)), /超过 15 MB/);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([Array.from({length: 201}, (_, i) => `列${i}`)]), '超宽_测试');
  assert.throws(() => readWorkbook(XLSX.write(wb, {type: 'buffer', bookType: 'xlsx'})), /超过 200 列/);
});

test('base64：工作簿字节无损往返', () => {
  assert.deepEqual(fromBase64(toBase64(sourceXlsx)), new Uint8Array(sourceXlsx));
});

test('安全回归：失败行即使残留旧 result 也必须清空两种价格', async () => {
  const task = buildTask('xlsx');
  const failed = task.rows.find(row => row.rowNumber === 9);
  failed.result = {price: '199.00', current: '99.00', shop: '自营', source: '旧残留证据'};
  const output = await exportWorkbook(task, sourceXlsx);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(output);
  const ws = wb.getWorksheet(sheet);
  const locations = {};
  ws.getRow(2).eachCell((cell, col) => {locations[cell.text] = col;});
  assert.deepEqual({strike: ws.getRow(9).getCell(locations['划线价']).value,
    current: ws.getRow(9).getCell(locations['当前价格']).value},
    {strike: null, current: null}, '失败行不能导出残留价格');
});
