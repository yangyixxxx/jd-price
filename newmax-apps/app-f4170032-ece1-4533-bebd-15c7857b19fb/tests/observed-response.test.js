import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {normalizeRaw,redact} from '../src/core.js';
const specimen=JSON.parse(await readFile(new URL('../artifacts/京东V3_2919299_真实脱敏响应.json',import.meta.url),'utf8'));
test('真实 V3 已存样例：只映射核验标识与文本，不推测划线价或自营',()=>{
  assert.equal(specimen.requestId,'4efaa207-8ca2-4058-81e6-31dfbf414436');
  assert.equal(specimen.reply.credits,110.7);
  const x=normalizeRaw(specimen.reply.data,'2919299');
  assert.equal(x.canReuse,true);assert.equal(x.status,'review');
  assert.equal(x.shopName,'京东大药房');assert.match(x.responseTitle,/桂附地黄丸/);
  assert.deepEqual(x.rawPrices,{price:'22',orginal_price:'22',promotion_price:'22'});
  assert.equal(x.price,null);assert.equal(x.current,null);assert.equal(x.shop,'待核实');
  assert.equal(Object.hasOwn(x,'screenshot'),false);assert.equal(x.providerRecordTime,specimen.reply.data.recordTime);
  assert.equal(x.originalCandidate,'22');assert.deepEqual(x.selfFields,{});
});
test('真实样例变体：业务错误、SKU错配、数值型SKU与结构漂移均禁止成功缓存',()=>{
  for(const raw of [{code:1,data:{}},{code:0,data:{num_iid:'other'}},{code:0,data:{num_iid:2919299}},{code:0,data:null},{code:'0',data:{num_iid:'2919299'}}]){
    const x=normalizeRaw(raw,'2919299');assert.equal(x.canReuse,false);assert.equal(x.price,null);
  }
  assert.equal(normalizeRaw({code:3,data:{}},'2919299').status,'failed');
});
test('保存的真实样例无凭据字段原值，脱敏可重复执行',()=>{
  assert.deepEqual(redact(specimen),specimen);
  assert.equal(specimen.reply.data.requestParams.query.itemId,'2919299');
});
