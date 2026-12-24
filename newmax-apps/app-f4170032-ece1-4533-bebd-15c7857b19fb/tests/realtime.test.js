import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {ORIGIN,REALTIME,priceParams} from '../src/origin.js';
import {normalizeAction,DETAIL,findReusable} from '../src/core.js';
import {prepareBatch,settleBatch,retryRows} from '../src/managed-batch.js';
import {exportWorkbook} from '../src/workbook.js';
const sku='00123456789012345678',record={sku,sku_id:sku,currency:'CNY',price:'15.90',price_info:'{"originPrice":"99"}',shopName:'京东自营旗舰店',shopType:'其他'};
const parse=data=>normalizeAction(data,sku,ORIGIN,REALTIME);
const row=()=>({id:'r2',rowNumber:2,sku,attempts:[],status:'todo',normalizedUrl:`https://item.jd.com/${sku}.html`});
test('请求保留前导零，实时价格优先且按店名独立分类',()=>{
  assert.deepEqual(priceParams(sku),{sku,max_records:1});assert.throws(()=>priceParams(123));
  for(const [shopName,type,shop] of [['京东自营旗舰店','旗舰店','自营'],['品牌旗舰店','旗舰店','非自营'],['自营药房','非旗舰','自营'],['药房','非旗舰','非自营'],['','待核实','待核实']]){
    const r=parse({data:{records:[{...record,shopName}]}});assert.deepEqual([r.status,r.price,r.shopTypeRaw,r.shop],['success','15.90',type,shop]);
  }
});
test('无数据、错配、冲突、无效价格和旧字段均不回填',()=>{
  for(const data of [{records:[]},{records:[record,record]},{no_data:true,records:[record]},...[
    {sku:'1'},{sku:undefined},{sku_id:'1'},{currency:'USD'},{price:'0'},{no_data:true},{price:null},{price:undefined,priceInfo:{originPrice:'88'}},{ok:false}
  ].map(x=>({records:[{...record,...x}]})),{records:[{sku,price_info:record.price_info}]}]){
    const r=parse(data);assert.equal(r.price,null);assert.equal(r.canReuse,false);
  }
});
test('旧任务中新请求保留运行号；等待不重采，取回后匹配版本才复用',()=>{
  const r=row(),t={actionId:DETAIL,rows:[r]},p=prepareBatch(t,[r],33.75),a=r.attempts[0];
  settleBatch(p,{ok:true,results:[{requestId:a.requestId,data:{status:'running',run_id:'run_x'}}]});
  assert.deepEqual([a.phase,a.runId,r.status],['collecting','run_x','collecting']);assert.deepEqual(retryRows(t),[]);
  const dest={...row(),id:'r3'};a.phase='received';a.resultReply={ok:true,data:{run_id:'run_x',records:[record]}};
  assert.equal(findReusable([r],dest,ORIGIN,REALTIME).result.price,'15.90');delete a.version;
  assert.equal(findReusable([r],dest,ORIGIN,REALTIME),null);
});
test('新旧任务均另存实时划线价、店名分类及自营到独立列',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('商品');ws.addRow(['划线价','店铺类型','是否自营']);ws.addRow([null,null,null]);const bytes=await wb.xlsx.writeBuffer();
  for(const actionId of [ORIGIN,DETAIL]){
    const result=parse({records:[record]}),task={id:'测试',actionId,sheet:'商品',extension:'xlsx',headerRow:1,rows:[{...row(),status:result.status,result}]};
    const out=new ExcelJS.Workbook();await out.xlsx.load(await exportWorkbook(task,bytes));assert.deepEqual(out.worksheets[0].getRow(2).values.slice(1,4),[15.9,'旗舰店','自营']);
  }
});
