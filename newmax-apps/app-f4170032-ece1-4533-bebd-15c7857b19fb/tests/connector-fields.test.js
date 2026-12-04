import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {normalizeRaw,OUTPUTS} from '../src/core.js';
import {makeTemplate,makeDemo,readWorkbook,exportWorkbook} from '../src/workbook.js';
const sku='2919299';
// 以下均为明确标注的合成规则输入，不作为真实价格证据。
const raw=(extra={})=>({code:0,data:{num_iid:sku,orginal_price:'22',price:'20',...extra}});
test('is_self严格接受商品层或店铺层布尔值，缺失和字符串不默认非自营',()=>{
  for(const [value,shop] of [[true,'自营'],[false,'非自营'],['true','待核实'],['false','待核实'],[null,'待核实'],[0,'待核实']]){
    assert.equal(normalizeRaw(raw({is_self:value}),sku).shop,shop);
    assert.equal(normalizeRaw(raw({seller_info:{is_self:value}}),sku).shop,shop);
  }
  assert.equal(normalizeRaw(raw(),sku).shop,'待核实');
  assert.equal(normalizeRaw(raw({is_self:true,seller_info:{is_self:false}}),sku).shop,'待核实');
});
test('原价候选独立保留，不以原价/促销价相等推断页面划线价或单一售价',()=>{
  const x=normalizeRaw(raw({is_self:true,promotion_price:'22'}),sku);
  assert.equal(x.originalCandidate,'22');assert.equal(x.price,null);assert.equal(x.current,null);
  assert.equal(x.shop,'自营');assert.equal(x.status,'review');assert.doesNotMatch(x.note,/截图/);
  assert.equal(normalizeRaw(raw({orginal_price:'券后22'}),sku).originalCandidate,null);
  assert.equal(normalizeRaw(raw({num_iid:'other',is_self:true}),sku).originalCandidate,undefined);
});
test('按请求SKU精确匹配规格，不取首项；规格原价冲突明确记录',()=>{
  const x=normalizeRaw(raw({skus:{sku:[{sku_id:'other',orginal_price:'1'},{sku_id:sku,orginal_price:'23'}]}}),sku);
  assert.equal(x.selectedSku.sku_id,sku);assert.equal(x.priceConflict,true);assert.match(x.note,/不一致/);
});
test('新模板与演示输入不含截图列，输出列不含截图状态',()=>{
  for(const bytes of [makeTemplate(),makeDemo(),makeDemo('biff8')]){
    const headers=readWorkbook(bytes).matrices['商品表'][0];
    assert.equal(headers.includes('截图'),false);assert.ok(headers.includes('店铺类型'));
  }
  assert.equal(OUTPUTS.includes('截图状态'),false);
});
test('候选价导出为独立数值列，正式价为空，失败行不带候选值，不生成截图状态',async()=>{
  const result=normalizeRaw(raw(),sku);
  const rows=[{rowNumber:2,status:'review',sku,attempts:[],result},{rowNumber:3,status:'failed',sku,attempts:[],result}];
  const bytes=await exportWorkbook({id:'合成字段规则测试',extension:'xlsx',sheet:'商品表',headerRow:1,rows},makeTemplate());
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes);const ws=wb.getWorksheet('商品表');const cols={};ws.getRow(1).eachCell((c,i)=>cols[c.text]=i);
  assert.equal(ws.getRow(2).getCell(cols['接口原价候选']).value,22);
  assert.equal(ws.getRow(2).getCell(cols['划线价']).value,null);
  assert.equal(ws.getRow(3).getCell(cols['接口原价候选']).value,null);
  assert.equal(cols['截图'],undefined);assert.equal(cols['截图状态'],undefined);
});
