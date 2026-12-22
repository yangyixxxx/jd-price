import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DETAIL,normalizeAction,findReusable} from '../src/core.js';
import {exportWorkbook,makeDemo,readWorkbook} from '../src/workbook.js';
import {correctedRow,queryOutcome} from '../src/manual-review.js';
test('查价结果二分显示，未完成和未知不能误算',()=>{
  const result={originalCandidate:'15.90'};
  assert.equal(queryOutcome({status:'partial',result}),'success');
  assert.equal(queryOutcome({status:'failed',result}),'failed');
  assert.equal(queryOutcome({status:'review',result:{}}),'failed');
  for(const status of ['todo','prepared','running','collecting','unknown','skipped','cancelled'])assert.equal(queryOutcome({status,result}),null);
});
const sku='2919299';
const sample=shop_name=>({code:0,data:{num_iid:sku,price:'8',promotion_price:'6',orginal_price:'20',seller_info:{shop_name},skus:{sku:[{sku_id:'123',orginal_price:'60'},{sku_id:sku,orginal_price:'18'}]}}});
test('按店名两项独立判断，空店名和错配不推断',()=>{
  for(const [name,type,self] of [['某自营旗舰店','旗舰店','自营'],['某旗舰店','旗舰店','非自营'],['京东自营药房','非旗舰','自营'],['京东大药房','非旗舰','非自营'],['  ','待核实','待核实'],[null,'待核实','待核实']]){
    const x=normalizeAction(sample(name),sku,DETAIL);
    assert.deepEqual([x.shopTypeRaw,x.shop],[type,self]);assert.equal(x.originalCandidate,'18');assert.ok(x.priceConflict);assert.equal(x.price,null);
  }
  assert.equal(normalizeAction(sample('自营旗舰店'),'12',DETAIL).canReuse,false);
  assert.equal(normalizeAction({code:301},sku,DETAIL).status,'failed');
});
test('历史回执在同一任务可按店名解析并复用',()=>{
  const a=JSON.parse(readFileSync('artifacts/京东V3_2919299_真实脱敏响应.json','utf8'));
  const data=a.reply?.data??(a.ok?a.data:a);
  const src={id:1,sku,normalizedUrl:'https://item.jd.com/2919299.html',attempts:[{itemId:sku,actionId:DETAIL,phase:'received',reply:{ok:true,data}}]};
  const x=findReusable([src],{...src,id:2},DETAIL)?.result;
  assert.deepEqual([x?.shopName,x?.shopTypeRaw,x?.shop,x?.originalCandidate],['京东大药房','非旗舰','非自营','22']);
});
test('另存店铺类型和是否自营互不覆盖，人工优先，原价不代替划线价',async()=>{
  const result=normalizeAction(sample('品牌旗舰店'),sku,DETAIL);
  const r={sku,rowNumber:2,attempts:[],status:result.status,result};
  const manual=correctedRow({...r,rowNumber:3},{price:'17',type:'非旗舰',shop:'自营'},new Date().toISOString());
  const buf=await exportWorkbook({actionId:DETAIL,sheet:'商品表',extension:'xlsx',headerRow:1,rows:[r,manual]},makeDemo());
  const [h,...rows]=readWorkbook(buf).matrices['商品表'];
  const values=rows.slice(0,2).map(row=>['店铺类型','是否自营','划线价','接口原价候选'].map(k=>row[h.indexOf(k)]));
  assert.deepEqual(values,[['旗舰店','非自营','','18'],['非旗舰','自营','17.00','18']]);
});
