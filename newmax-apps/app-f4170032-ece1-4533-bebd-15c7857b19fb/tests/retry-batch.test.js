import test from 'node:test';
import assert from 'node:assert/strict';
import {DETAIL} from '../src/core.js';
import {retryRows,prepareBatch,dispatchBatch,settleBatch,discardBatch} from '../src/managed-batch.js';
const failed=n=>({id:`r${n}`,rowNumber:n,sku:String(n),normalizedUrl:`https://item.jd.com/${n}.html`,status:'failed',note:'业务错误',result:{status:'failed'},attempts:[{requestId:`old-${n}`,actionId:DETAIL,itemId:String(n),phase:'unverified',uncertain:false,reply:{ok:true,data:{code:301}}}]});
const make=()=>({actionId:DETAIL,rows:[3,11,12].map(failed)});
test('按原计划筛选，排除无效、人工修正、未知及成功 SKU，去重',()=>{
  const t=make();t.rows.push({...failed(4),manualReview:true},{...failed(5),normalizedUrl:'bad'}, {...failed(3),id:'copy'}, {...failed(11),id:'busy',status:'unknown'}, {...failed(12),id:'done',status:'partial',result:{originalCandidate:'12.00'}});
  assert.deepEqual(retryRows(t).map(r=>r.rowNumber),[3]);
  assert.throws(()=>prepareBatch(t,[t.rows[1]],1,true));
  t.updateRule={mode:'range',startRow:4,endRow:12};assert.deepEqual(retryRows(t),[]);
});
test('准备后取消、拒绝授权都保留原失败；再次选择不包含未知提交',()=>{
  const t=make();discardBatch(prepareBatch(t,t.rows,110.7,true));assert.deepEqual(t,make());
  settleBatch(prepareBatch(t,t.rows,110.7,true),{ok:false,submitted:false,code:'cancelled'});
  assert.equal(retryRows(t).length,3);assert.ok(t.rows.every(r=>r.status==='failed'&&r.note==='业务错误'));
  t.rows[0].attempts[0].uncertain=true;assert.equal(retryRows(t).length,2);
});
test('仅勾选的失败项一次派发；成功项更新，未知锁定，未执行保留原状态',async()=>{
  const t=make();t.rows.push(failed(13));const p=prepareBatch(t,t.rows.slice(0,3),110.7,true);let calls=0;
  const result=await dispatchBatch({runBatch({items,actionId}){calls++;assert.equal(actionId,'tools.jd.item_origin_price');assert.deepEqual(items.map(i=>i.params.sku),['3','11','12']);return {ok:false,submitted:true,code:'failed',failedRequestId:items[1].requestId,results:[{requestId:items[0].requestId,credits:109,data:{records:[{sku:'3',price:'9.90'}]}}]};}},p);
  settleBatch(p,result);assert.equal(calls,1);assert.equal(t.rows[0].result.price,'9.90');assert.equal(t.rows[0].attempts[0].requestId,'old-3');assert.equal(t.rows[1].status,'unknown');assert.equal(t.rows[2].status,'failed');assert.deepEqual(t.rows[3],failed(13));assert.deepEqual(retryRows(t).map(r=>r.rowNumber),[12,13]);
});

test('重采超过三十行仍遵守宿主容量，只提交一次',async()=>{
  const t={actionId:DETAIL,rows:Array.from({length:100},(_,i)=>failed(i+1))};
  assert.throws(()=>prepareBatch(t,t.rows,1,true,{maxItems:99,maxInputBytes:65536}));
  const p=prepareBatch(t,t.rows,1,true,{maxItems:100,maxInputBytes:65536}),calls=[];
  await dispatchBatch({runBatch:input=>calls.push(input)},p);
  assert.equal(calls.length,1);assert.equal(calls[0].items.length,100);
});
