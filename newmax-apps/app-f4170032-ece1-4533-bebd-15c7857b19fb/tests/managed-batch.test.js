import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverTask} from '../src/core.js';
import {ORIGIN} from '../src/origin.js';
import {batchCapacity,prepareBatch,dispatchBatch,discardBatch,settleBatch,lookupReceipt} from '../src/managed-batch.js';
import {selectBatch} from '../src/range-groups.js';
const task=(n=10)=>({id:'t',headerRow:1,actionId:ORIGIN,state:'paused',rows:Array.from({length:n},(_,i)=>({id:'r'+i,rowNumber:i+2,status:'todo',sku:String(10000+i),attempts:[],note:''}))});
const make=t=>prepareBatch(t,t.rows,110.7);
const receipt=({attempt:a})=>({requestId:a.requestId,credits:109,data:{records:[{sku:a.itemId,price:'15.90',currency:'CNY',shopName:'自营旗舰店'}]}});
test('缺主进程能力、旧版、拒绝或上限无效均不得假定支持',async()=>{
  const c={runBatch(){},getBatchCapabilities:async()=>({version:'managed-batch-v1',maxItems:30})};
  assert.equal((await batchCapacity(c)).maxItems,30);
  for(const b of [{}, {...c,getBatchCapabilities:()=>null},{...c,getBatchCapabilities:()=>{throw Error()}},{...c,getBatchCapabilities:()=>({version:'managed-batch-v1',maxItems:0})}])assert.equal(await batchCapacity(b),null);
});
test('十条只调用一次，参数不含费用，拒绝重复派发，保存各行真实费用与原价',async()=>{
  const t=task(),p=make(t),calls=[];
  const c={runBatch(input){calls.push(input);return {ok:true,results:p.entries.map(receipt)};}};
  const promise=dispatchBatch(c,p);assert.equal(calls.length,1);assert.throws(()=>dispatchBatch(c,p));
  assert.deepEqual(calls,[{actionId:ORIGIN,items:t.rows.map(r=>({requestId:r.attempts[0].requestId,params:{sku:r.sku,max_records:1}}))}]);
  assert.equal(new Set(calls[0].items.map(x=>x.requestId)).size,10);
  const stats=settleBatch(p,await promise);assert.equal(stats.received,10);
  for(const r of t.rows){assert.equal(r.attempts[0].credits,109);assert.equal(r.result.price,'15.90');assert.equal(r.result.shop,'自营');}
});
test('取消、限额且明确未提交，恢复待查；准备后关闭不留下请求',()=>{
  for(const code of ['cancelled','rate_limited']){const t=task(),p=make(t);settleBatch(p,{ok:false,code,submitted:false});assert.ok(t.rows.every(r=>r.status==='todo'&&r.attempts[0].submitted===false));}
  const t=task();discardBatch(make(t));assert.deepEqual(t,task());
});
test('账号变化、桥接异常或重载不得重发，核对本机运行号不改变未知状态',async()=>{
  for(const reply of [null,{ok:false,submitted:true,code:'context_changed'}, {ok:false,code:'failed'}]){
    const t=task(),p=make(t);await dispatchBatch({runBatch:()=>reply},p);
    assert.ok(recoverTask(structuredClone(t)).rows.every(r=>r.status==='unknown'));
    settleBatch(p,reply);assert.equal(selectBatch(t,t.rows,null).rows.length,0);
    const a=t.rows[0].attempts[0];await lookupReceipt({getRunReceipt:({requestId})=>({ok:true,receipt:{requestId,actionId:ORIGIN,run_id:'run_123'}})},a);assert.equal(a.runId,'run_123');assert.ok(a.uncertain);
  }
});
test('中途停止保留成功前缀，不确定项隔离，未执行尾部仍待查',()=>{
  const t=task(4),p=make(t);const first=receipt(p.entries[0]);delete first.credits;
  const s=settleBatch(p,{ok:false,submitted:true,results:[first],failedRequestId:p.entries[1].attempt.requestId,code:'insufficient_balance'});
  assert.equal(s.received,1);assert.equal(s.skipped,2);assert.equal(s.unknown,1);assert.equal(t.rows[0].attempts[0].credits,undefined);assert.deepEqual(t.rows.slice(1).map(r=>r.status),['unknown','todo','todo']);
});
test('重复回执、不匹配及缺项不串行、不计为免费',()=>{
  const t=task(3),p=make(t),r=receipt(p.entries[0]);settleBatch(p,{ok:true,results:[r,r]});assert.ok(t.rows.every(r=>r.status==='unknown'&&r.attempts[0].credits===undefined));
});
test('超限、计划外、重复 SKU、选择变化均拒绝',()=>{
  assert.throws(()=>make(task(5001)));const t=task(2);t.updateRule={mode:'range',startRow:3,endRow:3};assert.throws(()=>make(t));delete t.updateRule;
  t.rows[0].sku=t.rows[1].sku;assert.throws(()=>make(t));const p=prepareBatch(t,[t.rows[0]],110.7);t.rows[0].sku='33';assert.throws(()=>dispatchBatch({},p));
});

test('读取宿主容量，5000 条一次派发，旧宿主及字节超限时阻止派发',async()=>{
  const get=async(maxItems,maxInputBytes)=>batchCapacity({runBatch(){},getBatchCapabilities:()=>({version:'managed-batch-v1',maxItems,maxInputBytes})});
  assert.equal((await get(50)).maxItems,50);
  const t=task(5000),cap=await get(5000,4194304);
  const legacy=await get(30);
  assert.throws(()=>prepareBatch(t,t.rows,1,false,legacy));
  const p=prepareBatch(t,t.rows,1,false,cap);
  const calls=[];
  await dispatchBatch({runBatch(input){calls.push(input);return null;}},p);
  assert.equal(calls.length,1);assert.equal(calls[0].items.length,5000);
  const small=task(50),tiny=await get(50,512);
  assert.throws(()=>prepareBatch(small,small.rows,1,false,tiny));
  assert.ok(small.rows.every(r=>r.status==='todo'&&!r.attempts.length));
});
