import {ORIGIN,REALTIME,priceParams} from './origin.js';
import {queryable,normalizeAction,plannedRows,redact} from './core.js';
import {selectBatch} from './range-groups.js';
import {productUrl,queryOutcome} from './manual-review.js';

const taskCapacity={maxItems:5000,maxInputBytes:4*1024*1024};
export async function batchCapacity(connectors){
  try {
    const cap=await connectors?.getBatchCapabilities?.();
    if(cap?.version!=='managed-batch-v1'||!Number.isSafeInteger(cap.maxItems)||cap.maxItems<1||typeof connectors.runBatch!=='function')return null;
    // 未声明字节预算的旧版宿主仍按原有 64 KiB 校验。
    const maxInputBytes=cap.maxInputBytes??64*1024;
    if(!Number.isSafeInteger(maxInputBytes)||maxInputBytes<1)return null;
    return {maxItems:Math.min(cap.maxItems,taskCapacity.maxItems),maxInputBytes,legacy:cap.maxInputBytes===undefined};
  } catch {return null;}
}

function batchPayload(entries,capacity){
  if(!entries.length||entries.length>capacity.maxItems)throw Error('当前每批最多 '+capacity.maxItems+' 条，请缩小范围。');
  const payload={actionId:ORIGIN,items:entries.map(({attempt:a})=>({requestId:a.requestId,params:priceParams(a.itemId)}))};
  if(new TextEncoder().encode(JSON.stringify(payload)).byteLength>capacity.maxInputBytes)throw Error('清单超过宿主数据大小限制，请减少本批商品数量。');
  return payload;
}

// 明细显示失败不一定可重采：同一商品存在成功、人工修正或不确定记录时禁止再次付费。
export function retryRows(task){
  if(!queryable(task))return [];
  const blocked=new Set(task.rows.filter(r=>r.manualReview||queryOutcome(r)==='success'||
    ['unknown','running','prepared','collecting'].includes(r.status)||
    r.attempts.some(a=>a.uncertain||['unknown','inflight','collecting','prepared'].includes(a.phase))).map(r=>r.sku));
  return plannedRows(task.rows,task.updateRule).filter(r=>{
    if(blocked.has(r.sku)||queryOutcome(r)!=='failed'||!productUrl(r))return false;
    const last=r.attempts.findLast(a=>!['not_run','abandoned'].includes(a.phase));
    if(!last||![task.actionId,ORIGIN].includes(last.actionId)||last.itemId!==r.sku||
      !(['received','unverified'].includes(last.phase)&&last.reply?.ok||last.phase==='rejected'&&last.submitted===false))return false;
    blocked.add(r.sku);return true;
  });
}

export function prepareBatch(task,rows,unit,retry=false,capacity=taskCapacity){
  const candidates=retry?retryRows(task):selectBatch(task,plannedRows(task.rows,task.updateRule),null).rows;
  const allowed=new Set(candidates.map(r=>retry?r:r.sku));
  const scope=new Set(plannedRows(task.rows,task.updateRule));
  if(!queryable(task)||!Number.isFinite(unit)||unit<0||!rows.length||rows.length>capacity.maxItems||
    rows.some(r=>!scope.has(r)||(!retry&&r.status!=='todo')||r.manualReview||typeof r.sku!=='string'||!/^\d{1,25}$/.test(r.sku)||!allowed.delete(retry?r:r.sku)))throw Error('清单有变，请重新选择待查商品。');
  const batchId=crypto.randomUUID(),startedAt=new Date().toISOString();
  const entries=rows.map(row=>({row,attempt:{batchId,requestId:crypto.randomUUID(),actionId:ORIGIN,version:REALTIME,itemId:row.sku,
    phase:'prepared',previousStatus:row.status,previousNote:row.note,startedAt,estimatedCredits:unit,uncertain:false,retry}}));
  batchPayload(entries,capacity);
  for(const {row,attempt} of entries){row.attempts.push(attempt);row.status='prepared';row.note='等待整批授权';}
  return {task,entries,preparedAt:Date.now(),unit,retry,capacity:{...capacity}};
}

export function discardBatch(plan){
  for(const {row,attempt} of plan.entries){
    if(row.attempts.at(-1)!==attempt||attempt.phase!=='prepared')continue;
    row.attempts.pop();row.status=attempt.previousStatus;row.note=attempt.previousNote;
  }
}

// 在独立的新点击内完成校验与调用，前面没有异步等待。
export function dispatchBatch(connectors,plan){
  const {task,entries}=plan;
  if(Date.now()-plan.preparedAt>120000)throw Error('清单已超过两分钟，请关闭后重新准备。');
  const scope=new Set(plannedRows(task.rows,task.updateRule));
  if(!queryable(task)||!entries.length||entries.length>plan.capacity.maxItems||entries.some(({row,attempt:a})=>
    !scope.has(row)||row.status!=='prepared'||row.attempts.at(-1)!==a||a.phase!=='prepared'||a.itemId!==row.sku||a.actionId!==ORIGIN||a.version!==REALTIME))throw Error('清单状态已改变，不能提交。');
  const payload=batchPayload(entries,plan.capacity);
  for(const {row,attempt:a} of entries){row.status='running';row.note='等待整批确认或响应';a.phase='inflight';a.uncertain=true;}
  try{return Promise.resolve(connectors.runBatch(payload)).catch(()=>null);}catch{return Promise.resolve(null);}
}

const reasons={cancelled:'已取消整批授权',insufficient_balance:'余额不足',rate_limited:'请求过于频繁，请稍后再试',context_changed:'登录或连接状态变化',permission_denied:'连接器权限异常',login_required:'请登录原账号',busy:'连接器正在使用中',action_unavailable:'目录价格或接口发生变化，请刷新',response_too_large:'整批回执超过大小限制',duplicate_request:'请求号重复，请核对原记录',invalid_request:'清单参数不符合要求'};
export function settleBatch(plan,reply){
  const {entries,task}=plan,at=new Date().toISOString();
  const results=Array.isArray(reply?.results)?reply.results:[];
  const counts=new Map();
  for(const result of results)counts.set(result?.requestId,(counts.get(result?.requestId)||0)+1);
  // 宿主只返回按提交顺序排列的成功前缀。仅明确的中断位置可证明后续未发出。
  const valid=(result,i)=>result&&Object.hasOwn(result,'data')&&result.requestId===entries[i]?.attempt.requestId&&counts.get(result.requestId)===1;
  const stopped=reply?.ok===false&&reply.submitted===true&&!!reply.failedRequestId&&reply.failedRequestId===entries[results.length]?.attempt.requestId&&results.every(valid);
  const none=reply?.ok===false&&reply.submitted===false&&!results.length&&reply.code!=='duplicate_request';
  let received=0,unknown=0,skipped=0;
  for(const [i,{row,attempt:a}] of entries.entries()){
    a.completedAt=at;a.uncertain=false;
    const result=results[i];
    if(valid(result,i)){
      a.reply=redact({...result,ok:true});a.submitted=true;
      if(Number.isFinite(result.credits)&&result.credits>=0)a.credits=result.credits;
      try{row.result=normalizeAction(result.data,row.sku,a.actionId,a.version);}catch{row.result={status:'failed',note:'无法解析回执，请核对原记录'};}
      row.status=row.result.status;row.note=row.result.note;row.dataUpdatedAt=at;
      if(row.status==='collecting'){a.phase='collecting';a.runId=row.result.runId;}
      else a.phase=row.result.canReuse?'received':'unverified';
      received++;continue;
    }
    a.code=reply?.code||'invalid_response';
    if(none||(stopped&&i>results.length)){
      a.phase='not_run';a.submitted=false;row.status=a.previousStatus;row.note=a.retry?a.previousNote:'本批未提交此行';skipped++;
    }else{
      a.phase='unknown';a.uncertain=true;row.status='unknown';row.note='结果及费用未知，核对原请求号，禁止重发';unknown++;
    }
  }
  task.updatedAt=at;task.state='paused';
  const reason=reply?.ok===true&&!unknown?'本批已返回':reasons[reply?.code]||'批量查询中断';
  return {received,unknown,skipped,message:`${reason}：收到 ${received} 条回执，未执行 ${skipped} 条，结果未知 ${unknown} 条。${unknown?'请核对原请求和费用，不要重发。':''}`};
}

export async function lookupReceipt(connectors,a){
  if(!a?.uncertain||typeof connectors?.getRunReceipt!=='function')return;
  try{
    const info=await connectors.getRunReceipt({requestId:a.requestId}),r=info?.receipt;
    if(info?.ok&&r?.requestId===a.requestId&&r.actionId===a.actionId&&typeof r.run_id==='string'&&r.run_id)a.runId=r.run_id;
  }catch{/* 缺少本机记录不能据此推断未收费。 */}
}
