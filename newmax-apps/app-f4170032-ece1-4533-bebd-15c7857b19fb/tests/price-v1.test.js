import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {ACTION,LEGACY_ACTION,PRICE_COLUMN,normalizeAction,findReusable,precheck} from '../src/core.js';
import {autoMap,exportWorkbook,makeTemplate,readWorkbook} from '../src/workbook.js';

const sku='100068873535';
const response=(...records)=>({code:0,data:{data:records},recordTime:'2026-11-20 08:00:00'});
const record={good_id:sku,price:'1076.00'};

test('现价 V1 按精确 SKU 提取并保留十进制原值，不解释金额单位或 shop_type',()=>{
  const result=normalizeAction(response({good_id:'7',price:99},{...record,shop_type:'自营'}),sku,ACTION);
  assert.equal(result.currentRaw,'1076.00');
  assert.equal(result.current,null);
  assert.equal(result.price,null);
  assert.equal(result.shop,'待核实');
  assert.equal(result.status,'partial');
  assert.equal(result.canReuse,true);
  assert.match(result.source,/单位未核实/);
  assert.equal(normalizeAction(response({...record,good_id:Number(sku)}),sku,ACTION).currentRaw,'1076.00');
});

test('现价 V1 结构漂移、空列表、缺价、错 SKU、重复 SKU 及精度风险不写入',()=>{
  const data=[{code:0,data:{num_iid:sku,price:'1076'}},response(),response({good_id:'2',price:'1076'}),response(record,record),response({...record,price:'-1'}),response({...record,price:'¥1076'}),response({...record,price:'0.00'}),response({...record,price:''})];
  for(const raw of data){const r=normalizeAction(raw,sku,ACTION);assert.equal(r.status,'review');assert.equal(r.currentRaw,undefined);assert.equal(r.canReuse,false);}
  const long='100123456789012345';
  assert.equal(normalizeAction(response({...record,good_id:Number(long)}),long,ACTION).status,'review');
  assert.equal(normalizeAction(response({...record,good_id:long}),long,ACTION).currentRaw,'1076.00');
  assert.equal(normalizeAction({code:301},sku,ACTION).status,'failed');
});

test('历史响应和现价解析分派；仅同任务同链接同 SKU 同动作复用',()=>{
  const legacy={code:0,data:{num_iid:sku,orginal_price:'49.90'}};
  assert.equal(normalizeAction(legacy,sku,LEGACY_ACTION).originalCandidate,'49.90');
  assert.equal(normalizeAction(legacy,sku,ACTION).canReuse,false);
  assert.equal(normalizeAction(response(record),sku,LEGACY_ACTION).canReuse,false);
  assert.equal(normalizeAction(response(record),sku,'unknown').canReuse,false);
  const row={id:'r2',sku,normalizedUrl:`https://item.jd.com/${sku}.html`};
  const attempt={phase:'received',actionId:ACTION,itemId:sku,reply:{ok:true,data:response(record)}};
  const source={...row,id:'r1',attempts:[attempt]};
  assert.equal(findReusable([source],row,ACTION).result.currentRaw,'1076.00');
  for(const a of [{...attempt,actionId:LEGACY_ACTION},{...attempt,itemId:'7'},{...attempt,uncertain:true},{...attempt,phase:'unknown'},{...attempt,reply:{ok:true,data:legacy}}]){
    assert.equal(findReusable([{...source,attempts:[a]}],row,ACTION),null);
  }
  assert.equal(findReusable([{...source,normalizedUrl:`https://item.jingdonghealth.cn/${sku}.html`}],row,ACTION),null);
});

test('现价模板独立列，预检只跳过已有现价；另存保留原价、自营和未成功行的旧现价',async()=>{
  const tmpl=readWorkbook(makeTemplate()).matrices['商品表'];
  assert.ok(tmpl[0].includes(PRICE_COLUMN));
  assert.ok(tmpl[0].every(h=>!h.includes('截图')));
  const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet('商品表');const other=wb.addWorksheet('备注');other.getCell('A1').value='保持不变';
  const headers=['业务编码','商品链接','划线价','店铺类型','当前价格',PRICE_COLUMN];ws.addRow(headers);
  const url=`https://item.jd.com/${sku}.html`;
  ws.addRow(['00001',url,199,'非自营',88]);
  ws.addRow(['00002',url,299,'自营',89,'旧值']);
  ws.addRow(['00003',url,399,'待核实',90,'保留值']);
  const original=await wb.xlsx.writeBuffer();const matrix=readWorkbook(original).matrices['商品表'];
  const map=autoMap(headers,PRICE_COLUMN);
  assert.deepEqual(precheck(matrix,1,map,'skip',PRICE_COLUMN).rows.map(r=>r.status),['todo','skipped','skipped']);
  const {rows}=precheck(matrix,1,map,'overwrite',PRICE_COLUMN);
  const result=normalizeAction(response(record),sku,ACTION);
  rows[0].status='partial';rows[0].result=result;
  rows[1].status='failed';rows[1].result=result;
  rows[2].status='skipped';rows[2].result=result;
  const exported=new ExcelJS.Workbook();
  await exported.xlsx.load(await exportWorkbook({id:'V1 合成用例',actionId:ACTION,extension:'xlsx',sheet:'商品表',headerRow:1,rows},original));
  const out=exported.getWorksheet('商品表');
  assert.equal(out.rowCount,4);assert.equal(out.getCell('A2').value,'00001');
  assert.equal(out.getCell('B2').value,url);assert.equal(out.getCell('C2').value,199);assert.equal(out.getCell('D2').value,'非自营');assert.equal(out.getCell('E2').value,88);
  assert.equal(out.getCell('F2').value,'1076.00');assert.equal(out.getCell('F2').type,ExcelJS.ValueType.String);
  assert.equal(out.getCell('F3').value,'旧值');assert.equal(out.getCell('F4').value,'保留值');
  assert.equal(exported.getWorksheet('备注').getCell('A1').value,'保持不变');
  assert.equal(readWorkbook(original).matrices['商品表'][1][5],'');
});
