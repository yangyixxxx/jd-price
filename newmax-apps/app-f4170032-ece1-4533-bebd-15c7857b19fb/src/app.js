import {correctedRow,productUrl,rowTime,queryOutcome} from './manual-review.js';
import {batchSupported,prepareBatch,discardBatch,dispatchBatch,settleBatch,lookupReceipt,retryRows} from './managed-batch.js';
import {mountRangeGroups,selectBatch} from './range-groups.js';
import {ORIGIN,POLL,REALTIME,priceParams} from './origin.js';
import {ACTION as OLD_PRICE,queryable,LEGACY_ACTION,PRICE_COLUMN,STATUS,UPDATE_MODES,UPDATE_FREQUENCIES,counts,precheck,redact,normalizeAction,findReusable,canRetry,recoverTask,formatTime,normalizeUpdateRule,scheduleNext,isUpdateDue,plannedRows,validatePlan} from './core.js';
import {checkOriginInput} from './origin-input.js';
import {planFields,draftScope} from './plan-form.js';
import {readWorkbook,autoMap,suggestSheet,makeTemplate,makeDemo,toBase64,fromBase64,exportWorkbook,safeFilename} from './workbook.js';
const sdk=window.newmaxApp;
const ACTION=ORIGIN;
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state={view:'work',tasks:[],task:null,selected:null,filter:'all',search:'',page:0,cap:null,action:null,availability:'正在读取配置',busy:false,preparing:false,prepared:null,draft:null,download:null,storageError:false};
const stateLabel={ready:'待开始',active:'等待手动授权',paused:'已暂停',stopped:'已停止',completed:'已结束'};
const defaultUpdateRule=()=>({mode:'full',batchSize:20,batchIndex:0,startRow:2,endRow:5000,frequency:'manual',nextDueAt:null});
function ruleLabel(rule){const r=normalizeUpdateRule(rule);if(r.mode==='batch')return `${UPDATE_MODES.batch}（每批 ${r.batchSize} 行，第 ${r.batchIndex+1} 批）`;if(r.mode==='range')return `${UPDATE_MODES.range}（第 ${r.startRow}–${r.endRow} 行）`;return UPDATE_MODES.full;}
function ruleDueText(rule){const r=normalizeUpdateRule(rule);if(r.frequency==='manual')return '手动执行，不设置到期提醒';if(!r.nextDueAt)return `${UPDATE_FREQUENCIES[r.frequency]}，尚未生成下次提醒`;return isUpdateDue(r)?`已到期：${formatTime(r.nextDueAt)}`:`下次提醒：${formatTime(r.nextDueAt)}`;}
let persistQueue=Promise.resolve();
function taskTitle(name){return String(name??'').replace(/(?:\s*·\s*八爪鱼)+\s*$/u,'');}
function displayNote(text){return String(text??'').replaceAll('八爪鱼','').replaceAll('price_info.originPrice','划线价').replaceAll('shop_type','店铺类型');}
function notify(text,error=false){const el=$('#notice');el.textContent=displayNote(text);el.className=error?'error':'';}
function pill(s){return `<span class="pill ${esc(s)}">${esc(STATUS[s]||stateLabel[s]||s)}</span>`;}
function resultPill(row){const outcome=queryOutcome(row);return outcome?pill(outcome):'—';}
function taskSummary(t){return {id:t.id,name:t.name,filename:t.filename,sheet:t.sheet,createdAt:t.createdAt,updatedAt:t.updatedAt,state:t.state,updateRule:t.updateRule,total:t.rows.length,done:t.rows.filter(r=>!['todo','prepared','running'].includes(r.status)).length};}
async function checkCapabilities(){
  state.cap=null;state.action=null;state.pollReady=false;state.batchReady=false;
  try {
    if(!sdk?.capabilities?.inspect)throw Error('宿主能力接口缺失，请更新并重启 NewMax');
    const report=await sdk.capabilities.inspect();
    if(report?.version!=='host-capabilities-v1')throw Error('主进程能力版本未知，请更新并重启 NewMax');
    state.cap=report;
    const c=report.capabilities?.find(x=>x.id==='connectors');
    if(c?.status!=='configured') {
      state.availability=c?.status==='permission_denied'?'连接器权限声明不完整：请返回开发对话修复应用集成':c?.status==='not_configured'?'请在扩展 → 连接器 → NewMax Provider 启用京东并登录':'连接器配置无法确认（'+(c?.status||'unknown')+'）';return;
    }
    if(!sdk.connectors?.getActionDetail||!sdk.connectors?.runAction)throw Error('当前宿主缺少正式连接器执行 API');
    const detail=await sdk.connectors.getActionDetail(ACTION);
    if(!detail?.ok||detail.action?.actionId!==ACTION)throw Error('当前目录无法获取实时划线价，请刷新接入状态（'+(detail?.code||'动作不匹配')+'）');
    const a=detail.action;
    const required=(a.params||[]).filter(x=>x.required);
    if(required.length!==1||required[0].name!=='sku'||required[0].type!=='string'||!a.params.some(p=>p.name==='max_records'&&p.type==='integer'))throw Error('接口参数已变更，禁止按旧参数执行');
    if(typeof a.credits!=='number'||!Number.isFinite(a.credits)||a.credits<0)throw Error('未取得有效的目录费用，禁止发起查询');
    state.batchReady=await batchSupported(sdk.connectors);
    state.action=a;state.availability='已获取实时划线价查询配置';
    await checkPoll();
  } catch(e){state.availability=e.message;}
}
async function checkPoll(){
  state.pollReady=false;
  if(!hasCap('connectors'))return;
  try{
    const rd=await sdk.connectors.getActionDetail(POLL),rp=rd?.action?.params?.filter(p=>p.required);
    state.pollReady=rd?.ok&&rd.action?.actionId===POLL&&rd.action.credits===0&&rp?.length===1&&rp[0].name==='run_id'&&rp[0].type==='string';
  }catch{state.pollReady=false;}
}
function hasCap(id){return state.cap?.version==='host-capabilities-v1'&&state.cap.capabilities?.some(c=>c.id===id&&c.status==='configured');}
function setBrand(b){if(b?.name){$('#brandName').textContent=b.name;document.title=b.name;}if(b?.iconUrl){$('#brandIcon').innerHTML='';const img=document.createElement('img');img.src=b.iconUrl;img.alt='';$('#brandIcon').append(img);}}
async function persist(task=state.task){
  if(!task)return;
  const snapshot=JSON.parse(JSON.stringify(task));
  const run=async()=>{
    await sdk.data.set('task:'+snapshot.id,snapshot);
    const summary=taskSummary(snapshot);const i=state.tasks.findIndex(t=>t.id===summary.id);
    if(i<0)state.tasks.unshift(summary);else state.tasks[i]=summary;
    await sdk.data.set('task-index',state.tasks);await sdk.data.set('last-task',snapshot.id);
    $('#taskCount').textContent=state.tasks.length;
  };
  persistQueue=persistQueue.catch(()=>{}).then(run);
  try {await persistQueue;state.storageError=false;} catch(e){state.storageError=true;if(state.task)state.task.state='paused';throw Error('本地保存失败，已暂停新请求。请保留窗口并导出已有记录：'+e.message);}
}
function taskList(list=state.tasks){
  if(!list.length)return '<div class="panel empty-history">还没有查价任务。导入商品表后，任务和查询记录会保存在本机。</div>';
  return '<div class="task-list">'+list.map(t=>`<div class="task-card"><div><strong>${esc(taskTitle(t.name))}</strong><p>${esc(t.filename)} · ${esc(t.sheet)} · ${t.total} 行 · ${esc(formatTime(t.createdAt))}</p><p class="muted">${esc(ruleLabel(t.updateRule))} · <span data-due="${esc(t.updateRule?.nextDueAt||'')}">${esc(ruleDueText(t.updateRule))}</span></p></div><div class="actions">${pill(t.state)}<button data-action="open" data-id="${esc(t.id)}" class="small">打开任务 →</button></div></div>`).join('')+'</div>';
}
function render(){
  const section=state.view==='task'?'work':state.view;
  document.querySelectorAll('.sidebar [data-nav]').forEach(b=>{
    b.classList.toggle('active',b.dataset.nav===section);
    if(b.dataset.nav===state.view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
  });
  $('#breadcrumb').textContent='工作空间 / '+({work:'查价任务',task:'查价任务 / 任务详情',history:'历史记录',settings:'接入与说明'}[state.view]);
  if(state.view==='settings')renderSettings();else if(state.view==='history')renderHistory();else if(state.view==='task'&&state.task)renderTask();else renderHome();
}
function goTo(view){
  state.view=view;render();
  const heading=$('#content h1');
  if(heading){heading.tabIndex=-1;heading.focus();}
  window.scrollTo(0,0);
}
function renderHome(){
  $('#content').innerHTML=`<div class="page-heading"><div><div class="eyebrow">PRODUCT PRICE OPERATIONS</div><h1>让每一次查价，都有据可查</h1><p>导入商品表，校验链接，逐项查询并保留完整记录。</p></div><button data-action="template">↓ 下载 Excel 模板</button></div>
  <div class="banner"><span class="symbol">ⓘ</span><div><strong>当前为本地验证版</strong>　${state.batchReady?'可按数量或原始行号批量采集，整批只确认一次。':'批量确认暂不可用，请检查接入状态并更新 NewMax。'}查询实时划线价，按店名判断旗舰店和自营。结果仅另存，不覆盖源文件。</div></div>
  <section class="panel"><div class="panel-heading"><h2>新建查价任务</h2><span class="muted">01 / 导入与预检</span></div><div class="import-area"><div class="file-symbol">XLSX</div><div><h2>从你的商品表开始</h2><p>支持 .xlsx / .xls，保留业务编码、原始行和工作表。</p><div class="actions"><button class="primary" data-action="new">↑ 导入 Excel 文件</button><button data-action="demo" class="ghost">试用演示输入 →</button></div></div><div class="import-side">源文件只读<br>15 MB 以内 / 最多 5,000 行<br>演示不包含伪造查询结果</div></div>
  <div class="workflow"><div class="step"><span class="step-num">1</span><div><h3>导入与校验</h3><p>选择链接列，检查无效与重复 SKU</p></div></div><div class="step"><span class="step-num">2</span><div><h3>确认费用并查价</h3><p>只提交商品 ID，费用先确认</p></div></div><div class="step"><span class="step-num">3</span><div><h3>复核并另存</h3><p>字段有来源，异常可追溯</p></div></div></div></section>
  <div class="section-head"><h2>最近任务</h2><button data-nav="history" class="link-button">查看全部 →</button></div>${taskList(state.tasks.slice(0,3))}`;
}
function renderHistory(){
  $('#content').innerHTML=`<div class="page-heading"><div><div class="eyebrow">LOCAL TASK ARCHIVE</div><h1>历史记录</h1><p>保留每次查价的原始行、响应与时间，不使用跨任务价格缓存。</p></div></div><div class="panel table-toolbar"><label>任务状态 <select id="historyFilter"><option value="all">全部状态</option><option value="ready">待开始</option><option value="paused">已暂停</option><option value="stopped">已停止</option><option value="completed">已结束</option></select></label><span class="muted">${state.tasks.length} 个本地任务 · 打开不会发起请求</span></div><div id="historyList" style="margin-top:16px">${taskList()}</div>`;
}
function renderSettings(){
  const c=state.cap?.capabilities?.find(c=>c.id==='connectors');
  $('#content').innerHTML=`<div class="page-heading"><div><div class="eyebrow">CONNECTION & SAFETY</div><h1>接入与说明</h1><p>连接器凭据由宿主管理，不保存密钥，不模拟浏览器采集。</p></div><button data-action="check">↻ 刷新接入状态</button></div>
  <div class="settings-grid"><section class="panel"><div class="panel-heading"><h2>京东数据连接器</h2></div><div class="panel-body"><div class="status-line"><i class="dot ${state.action?'ok':''}"></i>${esc(state.availability)}</div><dl class="kv"><dt>查询内容</dt><dd>每次只发送一个商品编号，不上传商品表</dd><dt>目录估算</dt><dd>${state.action?esc(state.action.credits)+' N币 / 次':'尚未取得'}</dd><dt>执行边界</dt><dd>${state.batchReady?'批量采集一次确认，按顺序逐条计费':'批量确认不可用，请更新并重启 NewMax'}。单笔和批量共享每小时 30 条额度，取消也占用；不自动重试</dd><dt>主进程配置</dt><dd>${esc(c?.status||'unknown')}（不代表健康、登录或余额）</dd></dl><p>在扩展 → 连接器 → NewMax Provider 登录并启用京东。若提示权限声明缺失，请返回开发对话修复集成。</p></div></section>
  <section class="panel"><div class="panel-heading"><h2>本地数据与文件安全</h2></div><div class="panel-body"><dl class="kv"><dt>原文件</dt><dd>只读，保存逐字节备份；结果另存 .xlsx</dd><dt>任务记录</dt><dd>意图、响应与费用持久保存，重载后不恢复收费</dd><dt>历史数据</dt><dd>不自动重写或删除；可在详情本地重新解析已存响应</dd><dt>.xls 转换</dt><dd>需明确同意，不保证原样式保真</dd></dl></div></section>
  <section class="panel"><div class="panel-heading"><h2>价格与自营口径</h2></div><div class="panel-body"><ul class="scope-list"><li>只记录商品编号匹配的实时划线价，缺失时不使用现价或促销价替代。</li><li>店名含“旗舰店”记为旗舰店，否则为非旗舰；含“自营”记为自营，否则为非自营。缺少店名时两项均待核实。</li><li>原商品详情任务可继续查价，旧结果仍按原口径展示。</li></ul></div></section>
  <section class="panel"><div class="panel-heading"><h2>仍待补齐</h2></div><div class="panel-body"><ul class="scope-list"><li>如已取得运行号，请取回原采集结果，不要重新提交。</li><li>原文件不直接替换，请另存结果。</li><li>50 条连续稳定性、200 条性能及20条人工抽检尚未验证。</li></ul></div></section></div>`;
}
function scopedRows(t){
  if(!t)return [];
  const rows=plannedRows(t.rows,t.updateRule);
  if(!Array.isArray(t.manualBatch))return rows;
  const ids=new Set(t.manualBatch);return rows.filter(r=>ids.has(r.id));
}
function currentGroups(){return [...document.querySelectorAll('#batchGroups [data-group]')].map(row=>[...row.querySelectorAll('input')].map(el=>el.valueAsNumber));}
function showBatch(mode){
  const retries=retryRows(state.task);
  const t=state.task,all=selectBatch(t,plannedRows(t.rows,t.updateRule),null).rows,available=all.length;
  const initial=t.batchRangeGroups??(available?[[all[0].rowNumber,all[Math.min(9,available-1)].rowNumber]]:[[]]);
  openModal(`<div class="dialog-head"><h2>批量采集</h2><button data-action="close" aria-label="关闭">✕</button></div><div class="dialog-body"><label class="field">选择方式<select id="batchMode"><option value="groups">按行号分组</option><option value="count">按商品数量</option><option value="retry">重采失败项（${retries.length}）</option></select></label><section id="retryPanel" hidden></section><section id="batchGroups"><p class="muted">按 Excel 原始行号填写，包含两端；多组取并集，重复 SKU 只查一次。</p><div data-group-list></div><button type="button" class="small" data-add>＋ 添加范围组</button></section><div id="countPanel" hidden><label class="field">本次商品数<input id="batchCount" type="number" min="1" max="${available}" value="${Math.min(10,available)}"></label></div><p id="batchCost" aria-live="polite"></p><div id="batchItems" class="table-scroll" style="max-height:clamp(135px,calc(85vh - 455px),32vh)"></div><p class="mini-note"><span id="retryCharge" hidden>重采会重新计费，原记录保留。</span>NewMax 一次确认，按顺序逐条计费。每小时最多 30 条，取消授权也占额度。费用为估算，实扣以回执为准。</p></div><div class="dialog-footer" style="position:sticky;bottom:0;z-index:3;background:#f8faf9"><button data-action="close">取消</button><button class="primary" data-action="applyBatch">准备清单</button></div>`);
  mountRangeGroups($('#batchGroups'),initial,refreshBatch);
  const select=$('#batchMode');
  select.value=mode||(!available&&retries.length?'retry':'groups');
  select.onchange=()=>{
    const retry=select.value==='retry';
    $('#batchGroups').hidden=select.value!=='groups';
    $('#countPanel').hidden=select.value!=='count';
    $('#retryPanel').hidden=$('#retryCharge').hidden=!retry;
    $('#batchItems').hidden=retry;
    if(retry){
      if(!$('#retryItems'))mountRetry(retries);
      refreshRetry();
    }else refreshBatch();
  };
  select.onchange();
}
function refreshBatch(){
  const t=state.task,{rows:picked,error}=selectBatch(t,plannedRows(t.rows,t.updateRule),$('#batchMode').value==='groups'?currentGroups():null,$('#batchCount').valueAsNumber);
  const n=picked.length;
  const problem=error||(n>30?'已选 '+n+' 条，每批最多 30 条，请缩小范围。':!state.action?state.availability:!state.batchReady?'当前不支持批量确认，请更新并重启 NewMax。':!hasCap('data.kv')||!hasCap('files.appData')?'保存权限不足，禁止付费查询。':'');
  $('#batchCost').className=problem?'error-text':'costline';
  $('#batchCost').textContent=problem||`${n} 条 × ${state.action.credits.toFixed(2)} N币 / 条 · 预计 ${(n*state.action.credits).toFixed(2)} N币`;
  $('#batchItems').innerHTML=picked.length?`<table class="preview-table"><thead><tr><th>原始行</th><th>商品</th><th>SKU</th></tr></thead><tbody>${picked.map(r=>`<tr><td>${r.rowNumber}</td><td>${esc(r.name)}</td><td>${esc(r.sku)}</td></tr>`).join('')}</tbody></table>`:'';
  $('[data-action="applyBatch"]').disabled=!!problem||state.preparing;return problem?[]:picked;
}
function showRetry(){showBatch('retry');}
function mountRetry(rows){
  $('#retryPanel').innerHTML=`<p class="muted" id="retryHint">${rows.length?`当前计划中有 ${rows.length} 个可重采商品。相同 SKU 只查一次，每批最多 30 条。`:'当前计划没有可重采的失败项。请核对商品链接、人工修正或原查询记录。'}</p>
    <div id="retryItems" class="table-scroll" style="max-height:40vh">${rows.length?`<table class="preview-table"><thead><tr><th><input type="checkbox" id="retryAll" aria-label="选择前 30 条或清空" style="width:16px;height:16px;accent-color:#176a53"></th><th>原始行</th><th>商品</th><th>SKU</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td><input type="checkbox" data-retry="${esc(r.id)}" aria-label="重采第 ${r.rowNumber} 行" ${i<30?'checked':''} style="width:16px;height:16px;accent-color:#176a53"></td><td>${r.rowNumber}</td><td>${esc(r.name)}</td><td>${esc(r.sku)}</td></tr>`).join('')}</tbody></table>`:''}</div>
  `;
  $('#retryItems').onchange=e=>{
    if(e.target.id==='retryAll')document.querySelectorAll('[data-retry]').forEach((box,i)=>box.checked=e.target.checked&&i<30);
    refreshRetry();
  };

}
function refreshRetry(){
  const selected=new Set([...document.querySelectorAll('[data-retry]:checked')].map(x=>x.dataset.retry));
  const rows=retryRows(state.task).filter(r=>selected.has(r.id)),n=rows.length;
  const all=$('#retryAll');
  if(all){all.checked=n===Math.min(30,document.querySelectorAll('[data-retry]').length);all.indeterminate=n>0&&!all.checked;}
  const issue=!n?'请选择要重采的商品。':n>30?'每批最多 30 条，请减少勾选。':!state.action?state.availability:!state.batchReady?'批量确认不可用，请更新并重启 NewMax。':'';
  $('#batchCost').className=issue?'error-text':'costline';
  $('#batchCost').textContent=issue||`${n} 条 × ${state.action.credits.toFixed(2)} N币 / 条 · 预计 ${(n*state.action.credits).toFixed(2)} N币`;
  $('[data-action="applyBatch"]').disabled=!!issue||state.preparing;
  return issue?[]:rows;
}
async function stageBatch(){
  const t=state.task,retry=$('#batchMode')?.value==='retry';
  if(state.busy||state.storageError||state.preparing||state.prepared||state.batchPlan||!$('#batchMode'))return;
  const rows=retry?refreshRetry():refreshBatch();if(!rows.length)return;
  const groups=!retry&&$('#batchMode').value==='groups'?currentGroups():null;
  const body=$('#modalContent'),cost=$('#batchCost');
  state.preparing=true;
  body.querySelectorAll('input,select,button').forEach(b=>b.disabled=true);
  cost.textContent='正在核对目录费用并保存清单…';
  let plan;
  try{
    await checkCapabilities();
    if(state.task!==t||!state.action||!state.batchReady||!hasCap('data.kv')||!hasCap('files.appData'))throw Error(state.action?'批量确认或保存不可用，请检查接入状态并更新 NewMax。':state.availability);
    plan=prepareBatch(t,rows,state.action.credits,retry);
    plan.groups=groups;
    await persist(t);
    state.batchPlan=plan;
    $('#batchMode').parentElement.style.display='none';
    if(retry){
      $('#retryHint').textContent='仅重采以下商品。请核对行号和费用，取消可重新选择。';
      body.querySelectorAll('[data-retry]').forEach(box=>{if(!box.checked)box.closest('tr').remove();});
      $('#retryAll').remove();$('#retryItems').scrollTop=0;
    }else{$('#batchGroups').hidden=true;$('#countPanel').hidden=true;}
    cost.textContent=`${rows.length} 条 × ${plan.unit.toFixed(2)} N币 / 条 · 预计 ${(rows.length*plan.unit).toFixed(2)} N币`;
    body.querySelectorAll('[data-action="close"]').forEach(b=>b.disabled=false);
    const run=$('[data-action="applyBatch"]');run.dataset.action='runBatch';run.textContent=`整批授权 · ${rows.length} 条`;run.disabled=false;run.focus();
  }catch(e){
    if(plan)discardBatch(plan);
    body.querySelectorAll('[data-action="close"]').forEach(b=>b.disabled=false);
    cost.className='error-text';cost.textContent=e.message+' 未提交，请关闭后重新准备。';
  }finally{state.preparing=false;}
}
async function cancelBatch(){
  const plan=state.batchPlan;if(!plan||state.busy||state.preparing)return;
  state.batchPlan=null;discardBatch(plan);state.preparing=true;
  try{await persist(plan.task);notify('已取消清单，未提交查询。');}catch(e){notify(e.message,true);}
  finally{state.preparing=false;$('#modal').close();render();$(plan.retry?'[data-action="retrySetup"]':'[data-action="batchSetup"]')?.focus();}
}
function runBatch(){
  const plan=state.batchPlan,t=state.task;
  if(!plan||plan.task!==t||state.busy||state.preparing||state.prepared||state.storageError||!state.batchReady)return;
  let pending;
  try{pending=dispatchBatch(sdk.connectors,plan);}catch(e){$('#batchCost').textContent=e.message;return;}
  state.batchPlan=null;state.busy=true;state.batchRunning=true;t.state='active';delete t.manualBatch;
  if(plan.groups)t.batchRangeGroups=plan.groups;
  $('#modal').close();render();notify(`正在等待 NewMax 确认或返回 ${plan.entries.length} 条结果。请保留窗口，关窗不会撤销请求。`);
  void persist(t).catch(e=>notify(e.message,true));
  void finishBatch(plan,pending);
}
async function finishBatch(plan,pending){
  const t=plan.task;
  try{
    const reply=await pending,stats=settleBatch(plan,reply);
    if(stats.received===plan.entries.length){t.state='active';advanceRow(t);if(t.state==='active')t.state='paused';}
    state.selected=scopedRows(t).find(r=>r.status==='collecting')?.id||scopedRows(t).find(r=>r.status==='todo')?.id||null;
    let fileErrors=0;
    for(const {row:r,attempt:a} of plan.entries){
      if(a.uncertain)await lookupReceipt(sdk.connectors,a);
      if(!a.reply)continue;
      const path=`tasks/${t.id}/raw_responses/${a.requestId}.json`;
      try{
        await sdk.files.writeText(path,JSON.stringify(redact({taskId:t.id,sheet:t.sheet,rowNumber:r.rowNumber,sku:r.sku,batchId:a.batchId,actionId:a.actionId,requestId:a.requestId,startedAt:a.startedAt,completedAt:a.completedAt,reply:a.reply,normalized:r.result}),null,2));
        a.evidencePath=path;
      }catch(e){fileErrors++;a.evidenceError=redact(e.message);t.state='paused';}
    }
    await persist(t);
    notify(stats.message+(fileErrors?` ${fileErrors} 个回执文件写入失败，内容已保存在任务中。`:''),!!(stats.unknown||fileErrors||(!reply?.ok&&reply?.code!=='cancelled')));
  }catch(e){t.state='paused';notify('批量记录异常，请保留窗口并核对原请求，不要重发。'+e.message,true);}
  finally{state.busy=false;state.batchRunning=false;render();}
}
function advanceRow(t){
  if(t.state!=='active')return;
  const next=scopedRows(t).find(r=>r.status==='todo');
  if(next){state.selected=next.id;return;}
  if(t.manualBatch){delete t.manualBatch;t.state='paused';state.selected=null;return;}
  if(scopedRows(t).some(r=>canRetry(r)||['unknown','collecting'].includes(r.status))||retryRows(t).length){t.state='paused';return;}
  const rule=normalizeUpdateRule(t.updateRule);
  if(rule.mode==='batch'){
    const total=Math.max(1,Math.ceil(t.rows.filter(r=>r?.sku&&r.status!=='skipped').length/rule.batchSize));
    if(rule.batchIndex+1<total){t.updateRule={...rule,batchIndex:rule.batchIndex+1};t.state='paused';state.selected=scopedRows(t).find(r=>r.status==='todo')?.id||null;return;}
  }
  t.state='completed';
}
function eligibleRows(){return scopedRows(state.task).filter(r=>r.status==='todo'||canRetry(r));}
function canPoll(row){
  const a=row?.attempts.at(-1);
  return !!a?.runId&&a.actionId===ORIGIN&&a.itemId===row.sku&&!row.manualReview&&
    (row.status==='collecting'||(row.status==='unknown'&&a.uncertain&&a.version===REALTIME));
}
function currentRow(){const rows=scopedRows(state.task);return rows.find(r=>r.id===state.selected)||rows.find(r=>r.status==='todo')||rows[0];}
function renderTask(){
  const t=state.task;const isPrice=queryable(t);const c=counts(t.rows);const completed=t.rows.filter(r=>!['todo','prepared','running'].includes(r.status)).length;
  const r=currentRow();if(r)state.selected=r.id;
  const totals={success:0,failed:0};
  for(const row of t.rows){const outcome=queryOutcome(row);if(outcome)totals[outcome]++;}
  let rows=t.rows.filter(r=>(state.filter==='all'||queryOutcome(r)===state.filter)&&(!state.search||[r.name,r.sku,r.code,r.note,r.rowNumber].join(' ').toLowerCase().includes(state.search.toLowerCase())));
  const pages=Math.max(1,Math.ceil(rows.length/50));state.page=Math.min(state.page,pages-1);const visible=rows.slice(state.page*50,state.page*50+50);
  const scope=scopedRows(t),scopeIds=new Set(scope.map(r=>r.id));const pending=scope.filter(r=>r.status==='todo');const keys=new Set(pending.map(r=>r.normalizedUrl));
  const cost=isPrice&&state.action?state.action.credits:null;
  const charged=t.rows.flatMap(r=>r.attempts).filter(a=>!a.reused&&typeof a.credits==='number');
  const actualCount=charged.length,totalActual=charged.reduce((sum,a)=>sum+a.credits,0);
  const idle=!state.busy&&!state.preparing&&!state.storageError;
  const canPrepare=isPrice&&idle&&!state.prepared&&!!r&&(r.status==='todo'||canRetry(r))&&t.state==='active';
  const canRun=isPrice&&idle&&!!state.prepared&&state.prepared.rowId===r?.id&&t.state==='active';
  $('#content').innerHTML=`<div class="section-head"><button type="button" class="small" data-nav="work">← 返回首页</button></div><div class="page-heading"><div><div class="eyebrow">TASK / ${esc(t.id)}</div><h1>${esc(taskTitle(t.name))} ${pill(t.state)}</h1><p>${esc(t.filename)} <span class="muted">/</span> ${esc(t.sheet)} · 表头第 ${t.headerRow} 行 · 原始行保留</p></div><div class="heading-actions"><button data-action="report">↓ 执行报告</button><button data-action="export" class="primary" ${state.busy?'disabled':''}>↓ 另存结果 .xlsx</button></div></div>
  ${!isPrice?`<div class="banner"><div><strong>这是旧接口任务</strong>　记录保留，不再提交查询。 <button type="button" data-action="migrate">沿用原表新建查价任务</button></div></div>`:''}
  <div class="stats"><div class="stat"><span>商品行数</span><strong>${t.rows.length}<em> 行</em></strong><em>待处理 ${c.todo||0} · 已跳过 ${c.skipped||0}</em></div><div class="stat"><span>成功</span><strong>${totals.success}</strong><em>已取得价格</em></div><div class="stat"><span>失败</span><strong>${totals.failed}</strong><em>含无效链接</em></div><div class="stat"><span>剩余待查</span><strong>${pending.length}</strong><em>当前范围 ${scope.length} 行</em></div></div>
  ${c.collecting?`<div class="banner" role="status">${c.collecting} 行等待取回结果（第 ${t.rows.filter(x=>x.status==='collecting').map(x=>x.rowNumber).join('、')} 行）。${state.pollReady?'选中对应行，在查询控制中免费取回。':'请在接入与说明刷新状态，不要重新提交。'}</div>`:''}
  ${c.unknown?`<div class="banner" role="alert">${c.unknown} 行提交结果未知，请从详情核对原请求，不要重复提交。</div>`:''}
  ${isPrice?`<div class="panel table-toolbar"><div><strong>${esc(ruleLabel(t.updateRule))}</strong> · 当前范围 ${scope.length} 行 · ${esc(UPDATE_FREQUENCIES[t.updateRule?.frequency||'manual'])}<p class="muted" data-due="${esc(t.updateRule?.nextDueAt||'')}">${esc(ruleDueText(t.updateRule))}</p></div>${t.updateRule?.frequency&&t.updateRule.frequency!=='manual'?`<button data-action="nextRound" ${!['completed','stopped'].includes(t.state)||!idle||t.rows.some(r=>['unknown','collecting'].includes(r.status))?'disabled':''} title="本轮结束或停止且无未知提交后可用">按此规则新建下一轮</button>`:''}</div>`:''}
  <div class="progress-head"><span>${t.updateRule?'当前范围进度 '+scope.filter(r=>!['todo','prepared','running'].includes(r.status)).length+' / '+scope.length:'处理进度 '+completed+' / '+t.rows.length} · ${esc(state.busy?'等待确认或响应':stateLabel[t.state])} · 已处理不等于成功</span><span>${isPrice?'剩余费用预估 '+(cost===null?'未取得':(keys.size*cost).toFixed(2)+' N币')+' · 未扣除可复用项':'历史详情任务 · 不再提交查询'}</span></div><div class="track"><i style="width:${t.updateRule?(scope.length?(scope.length-pending.length-scope.filter(r=>['prepared','running'].includes(r.status)).length)/scope.length*100:0):(t.rows.length?completed/t.rows.length*100:0)}%"></i></div>
  ${state.download?`<div class="download-ready">已生成另存文件：<a id="downloadReady" href="${esc(state.download.url)}" download="${esc(state.download.name)}">${esc(state.download.name)}</a>（${state.download.bytes.toLocaleString()} 字节，源文件未修改）</div>`:''}
  <div class="work-grid"><section class="panel"><div class="table-toolbar"><div class="actions"><strong>商品明细</strong><select id="statusFilter" aria-label="状态筛选"><option value="all">全部状态</option>${Object.keys(totals).map(k=>`<option value="${k}" ${k===state.filter?'selected':''}>${STATUS[k]} (${totals[k]})</option>`).join('')}</select>${isPrice&&totals.failed?`<button class="small" data-action="retrySetup" ${!idle||state.prepared?'disabled':''}>重采失败项（${retryRows(t).length}）</button>`:''}</div><input id="search" aria-label="搜索商品、编码或 SKU" placeholder="搜索商品 / 编码 / SKU" value="${esc(state.search)}"></div><div class="table-scroll"><table class="data-table"><thead><tr><th>原始行</th><th>商品 / 业务编码</th><th>原链接</th><th>${t.actionId===OLD_PRICE?PRICE_COLUMN:'价格'}</th><th>店铺类型</th><th>是否自营</th><th>状态</th><th>数据更新时间</th><th>操作</th></tr></thead><tbody>${visible.length?visible.map(x=>`<tr class="${x.id===r?.id?'selected':''}"><td class="mono">${x.rowNumber}</td><td><span class="product-name" title="${esc(x.name)}">${esc(x.name||'未命名商品')}</span><span class="sub mono">${esc(x.code||'—')} · SKU ${esc(x.sku||'—')}</span></td><td>${productLink(x,true)}</td><td class="money">${t.actionId===OLD_PRICE?`${esc(x.result?.currentRaw||'—')}${x.result?.currentRaw?'<span class="sub candidate">单位未核实</span>':''}`:x.result?.price?'¥ '+esc(x.result.price):x.result?.originalCandidate?'原价'+esc(x.result.originalCandidate):'—'}</td><td>${esc(shopDisplay(x,t.actionId))}</td><td>${esc(x.result?.shop||'—')}</td><td>${resultPill(x)}</td><td>${esc(formatTime(rowTime(x)))}${x.manualReview?'<span class="sub">人工修正</span>':''}</td><td><button class="link-button" data-action="select" data-id="${x.id}" ${scopeIds.has(x.id)?'':'disabled'}>${scopeIds.has(x.id)?'选中':'不在查询范围'}</button><button class="link-button" data-action="detail" data-id="${x.id}">详情</button>${isPrice&&x.sku?`<button class="link-button" data-action="editRow" data-id="${x.id}" ${editable(t,x)?'':'disabled'}>编辑</button>`:''}</td></tr>`).join(''):'<tr><td colspan="9" class="empty-history">没有匹配行。<button data-action="resetFilter" class="link-button">清空筛选</button></td></tr>'}</tbody></table></div><div class="pagination"><span>${rows.length} 行 · 每页 50 行 · ${state.page+1} / ${pages}</span><div class="actions"><button class="small" data-action="prev" ${state.page===0?'disabled':''}>上一页</button><button class="small" data-action="next" ${state.page>=pages-1?'disabled':''}>下一页</button></div></div></section>
  <aside class="panel runner"><div class="panel-heading"><h3>查询控制</h3></div><div class="panel-body"><div class="runner-intro"><span class="pill">${state.busy?'等待确认或接口响应':isPrice?(state.batchReady?'整批只需确认一次':'批量确认暂不可用'):'仅查看、复核与另存'}</span></div><div class="runner-label">当前选中 SKU / 第 ${r?.rowNumber||'—'} 行</div><div class="sku-large mono">${esc(r?.sku||'无有效 SKU')}</div><div class="costline"><span>单次目录估算</span><b>${cost===null?'未取得':cost.toFixed(2)+' N币'}</b></div><div class="costline"><span>回执实扣（已知）</span><b>${actualCount?totalActual.toFixed(2)+' N币':'尚无费用回执'}</b></div><div class="runner-actions">${isPrice?`<button data-action="batchSetup" class="primary full" ${!idle||state.prepared?'disabled':''}>${state.batchRunning?'等待整批回执…':'批量采集'}</button>`:''}${isPrice&&canPoll(r)?`<div class="mini-note">已提交 · 运行号 ${esc(r.attempts.at(-1)?.runId)}</div><button data-action="poll" class="primary full" ${idle&&state.pollReady&&!state.prepared?'':'disabled'}>取回采集结果（免费）</button>`:''}<button class="full" data-action="prepare" ${canPrepare?'':'disabled'}>${state.preparing?'正在预检…':canRetry(r||{})?'准备重试此行':'① 准备此行查询'}</button><button class="full" data-action="run" ${canRun?'':'disabled'}>${state.busy?'等待确认或响应，请勿重复提交':'② 授权并查询此 SKU'}</button><div class="state-controls"><button data-action="start" ${!isPrice||state.busy||state.preparing||t.state==='active'||!scope.some(x=>x.status==='todo'||canRetry(x))?'disabled':''}>${t.state==='ready'?'开始':t.updateRule?.mode==='batch'?'继续本批':'继续'}</button><button data-action="pause" ${!isPrice||state.batchRunning||t.state!=='active'?'disabled':''}>暂停</button><button data-action="stop" ${!isPrice||state.batchRunning||t.state==='stopped'?'disabled':''}>停止</button></div></div><p>${esc(state.prepared?'意图已保存。请在第二步新点击并核对宿主确认框中的 SKU 与费用。':displayNote(r?.note)||'点击「批量采集」选取范围，或点击「开始」单独查询选中行。')}</p><div class="mini-note">${isPrice?'查询实时划线价，旗舰店和自营按店名判断。<br>暂停或关窗不会撤回已提交的采集。':'历史通道不再发出查询。新任务使用原表，不继承旧结果。'}</div></div></aside></div>`;
}
function openModal(html){$('#modalContent').innerHTML=html;if(!$('#modal').open)$('#modal').showModal();}
$('#modal').addEventListener('cancel',e=>{if(state.batchPlan||state.preparing){e.preventDefault();if(state.batchPlan)void cancelBatch();}});
function closeModal(){if(state.batchPlan){void cancelBatch();return;}if(state.preparing&&($('#batchMode')||$('#retryItems')))return;if(state.busy&&$('#modalContent').querySelector('[data-import]'))return;$('#modal').close();}
function openImport(){state.draft=null;renderImport();}
function renderImport(){
  const d=state.draft;const headers=d?(d.parsed.matrices[d.sheet][d.headerRow-1]||[]):[];
  const options=(selected,optional=true)=>`${optional?'<option value="-1">不映射</option>':'<option value="-1">请选择必填列</option>'}`+headers.map((h,i)=>`<option value="${i}" ${selected===i?'selected':''}>${i+1}. ${esc(h||'（无列名）')}</option>`).join('');
  const chk=d?checkOriginInput(d):null;
  if(d){d.updateRule||={...defaultUpdateRule(),startRow:d.headerRow+1,endRow:chk.rows.at(-1)?.rowNumber||d.headerRow+1};d.check=chk;}
  const error=d?.error||'';
  openModal(`<div class="dialog-head"><h2>导入商品表</h2><button class="ghost" data-action="close" aria-label="关闭导入">✕</button></div><div class="dialog-body" data-import><div class="file-picker"><div><strong>${esc(d?.filename||'选择本地 Excel 文件')}</strong><p>.xlsx / .xls · 15 MB 以内 · 原文件不会被修改</p></div><input id="fileInput" type="file" accept=".xlsx,.xls" aria-label="选择 Excel 文件"></div>
  ${d?`<div class="form-row"><label class="field">工作表<select id="sheetSelect">${d.parsed.names.map(n=>`<option ${n===d.sheet?'selected':''}>${esc(n)}</option>`).join('')}</select></label><label class="field">表头行号<input id="headerRow" type="number" min="1" max="100" value="${d.headerRow}"></label></div><h3>输入列映射</h3><div class="form-row four"><label class="field">商品链接（必填）<select data-map="link">${options(d.mapping.link,false)}</select></label><label class="field">睿择编码<select data-map="code">${options(d.mapping.code)}</select></label><label class="field">商品名<select data-map="name">${options(d.mapping.name)}</select></label><label class="field">规格<select data-map="spec">${options(d.mapping.spec)}</select></label></div><div class="form-row"><label class="field">已有划线价列<select data-map="existing">${options(d.mapping.existing)}</select></label><label class="field">已有结果处理<select id="existingPolicy"><option value="skip" ${d.policy==='skip'?'selected':''}>跳过已有划线价且店铺类型明确的行</option><option value="overwrite" ${d.policy==='overwrite'?'selected':''}>重新查询，仅回填有效字段</option></select></label></div><div class="import-summary"><span><b>${chk.total}</b>业务行</span><span><b>${chk.valid}</b>有效链接</span><span><b>${chk.invalid}</b>无效</span><span><b>${chk.duplicates}</b>重复 SKU</span><span><b>${chk.queryCount}</b>全表待查链接</span></div><div class="table-scroll"><table class="preview-table"><thead><tr><th>原始行</th><th>业务编码</th><th>商品</th><th>SKU / 校验</th></tr></thead><tbody>${chk.rows.slice(0,5).map(r=>`<tr><td>${r.rowNumber}</td><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td>${esc(r.sku||r.note)}</td></tr>`).join('')}</tbody></table></div>${planFields(d.updateRule,chk.rows)}${d.extension==='xls'?`<label class="check-label"><input type="checkbox" id="xlsConsent" ${d.xlsConsent?'checked':''}>我同意结果转换并另存为 .xlsx；不会覆盖 .xls，原格式、公式与样式保真未验证。</label>`:''}<label class="field" style="margin-top:16px">任务名称<input id="taskName" maxlength="100" value="${esc(d.name)}"></label><p class="muted" style="font-size:11px;margin-top:14px">本次范围目录预估上限：<span id="planEstimate"></span>；提交前由 NewMax 确认费用，不含重试。证据保存在应用专属数据目录。</p>`:'<p class="muted" style="margin:20px 0">尚无文件？可使用演示输入检查流程，不包含伪造结果，也不会自动收费。</p><button data-action="demo" class="ghost">载入演示输入 →</button>'}
  <div id="importError" class="error-text" role="alert">${esc(error)}</div></div><div class="dialog-footer"><small>原文件只读，结果另存；保存任务不会发起查询。</small><button class="primary" data-action="saveTask" ${!d||d.mapping.link<0||!chk?.total||chk.total>5000||d.extension==='xls'&&!d.xlsConsent?'disabled':''}>保存任务并预检</button></div>`);
  if(d)refreshPlan(d);
}
function refreshPlan(d){const p=draftScope(d.check.rows,d.updateRule,state.action?.credits);$('#scopeSummary').textContent=p.text;$('#planEstimate').textContent=p.estimate;$('#importError').textContent=p.error||d.error||'';$('[data-action="saveTask"]').disabled=!!p.error||d.mapping.link<0||!d.check.total||d.check.total>5000||(d.extension==='xls'&&!d.xlsConsent);}
async function loadFile(file){
  if(!/\.(xlsx|xls)$/i.test(file.name))throw Error('只支持 .xlsx 和 .xls，不支持宏工作簿');
  if(file.size>15*1024*1024)throw Error('文件超过 15 MB，请拆分');
  const buffer=await file.arrayBuffer();const parsed=readWorkbook(buffer);const sheet=suggestSheet(parsed.names,parsed.matrices);
  state.draft={buffer,parsed,filename:file.name,extension:file.name.split('.').at(-1).toLowerCase(),sheet,headerRow:1,mapping:autoMap(parsed.matrices[sheet][0]||[],'划线价'),policy:'skip',xlsConsent:false,name:file.name.replace(/\.(xlsx|xls)$/i,'')+' · '+new Date().toLocaleDateString('zh-CN'),error:''};
  renderImport();
}
async function saveTask(){
  const d=state.draft;if(!d||d.mapping.link<0)throw Error('请选择商品链接列');
  if(d.extension==='xls'&&!d.xlsConsent)throw Error('请先确认 .xls 转换另存方案');
  const chk=checkOriginInput(d);
  if(!chk.total||chk.total>5000)throw Error('任务必须有 1～5,000 行数据');
  const error=validatePlan(chk.rows,d.updateRule);if(error)throw Error(error);
  const updateRule=normalizeUpdateRule({...d.updateRule,batchIndex:0,nextDueAt:scheduleNext(Date.now(),d.updateRule.frequency)});
  await checkCapabilities();if(!hasCap('data.kv')||!hasCap('files.appData'))throw Error('本地数据或文件权限未就绪，不能建立可恢复任务');
  const id='JD-'+new Date().toISOString().replace(/[-:TZ.]/g,'').slice(0,14)+'-'+crypto.randomUUID().slice(0,4);
  const sourcePath=`tasks/${id}/source_backup/original.base64`;
  await sdk.files.writeText(sourcePath,toBase64(d.buffer));
  const task={id,parentTaskId:d.parentTaskId||null,name:d.name.trim()||d.filename,filename:d.filename,extension:d.extension,xlsConsent:d.xlsConsent,sheet:d.sheet,headerRow:d.headerRow,mapping:d.mapping,policy:d.policy,updateRule,sourcePath,state:'ready',rows:chk.rows,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),actionId:ACTION};
  await persist(task);state.task=task;state.selected=task.rows.find(r=>r.status==='todo')?.id||task.rows[0]?.id;state.view='task';state.prepared=null;state.download=null;state.filter='all';state.search='';state.page=0;closeModal();render();notify(`任务已保存：${chk.total} 行，${chk.invalid} 个无效链接，${chk.duplicates} 个重复 SKU。尚未发起查询。`);
}
async function openTask(id){
  if(state.task?.id===id){goTo('task');return;}
  if(state.busy||state.preparing||state.prepared)throw Error('请等待当前步骤结束，或先暂停任务以撤销已准备的意图');
  const task=await sdk.data.get('task:'+id);if(!task?.rows)throw Error('任务记录不可读');
  if(state.busy||state.preparing||state.prepared)throw Error('当前查询状态已变化，不能切换任务');
  state.task=recoverTask(task);state.prepared=null;state.selected=null;state.filter='all';state.search='';state.page=0;state.download=null;
  if(queryable(task)){
    for(const row of task.rows){
      const a=row.attempts.at(-1);
      if(row.status==='unknown'&&a?.uncertain&&a.version===REALTIME&&!a.runId)await lookupReceipt(sdk.connectors,a);
    }
    if(task.rows.some(canPoll))await checkPoll();
  }
  goTo('task');
}
async function changeTaskState(value){
  if(!state.task||state.batchRunning||state.batchPlan)return;
  if(!queryable(state.task))throw Error('历史任务不再查询；请沿用原表新建查价任务');
  if(value==='active'&&(state.busy||state.preparing))throw Error('请等待当前步骤结束后继续');
  if(value==='active'&&!scopedRows(state.task).some(r=>r.status==='todo'||canRetry(r)))throw Error('当前范围没有可处理行，请查看详情或新建一轮。');
  state.task.state=value;state.task.updatedAt=new Date().toISOString();
  if(state.prepared&&!state.busy){const r=state.task.rows.find(r=>r.id===state.prepared.rowId);if(r?.status==='prepared'){const a=r.attempts.at(-1);r.status=a?.previousStatus||'todo';r.note=a?.previousNote||'准备意图已撤销，未提交连接器';if(a)a.phase='abandoned';}state.prepared=null;}
  await persist();render();notify(value==='active'?'可批量采集或准备单行查询，不会自动提交。':'已'+stateLabel[value].replace(/^已/,'')+'；已提交请求仍会等待结果并保存，不代表撤回或退款。');
}
async function prepareRow(){
  if(state.preparing||state.busy)return;
  const t=state.task,r=currentRow();if(!queryable(t)||t.state!=='active'||!r||!scopedRows(t).includes(r)||state.prepared||(r.status!=='todo'&&!canRetry(r)))throw Error('请开始划线价任务并选择待处理或可重试的有效行');
  state.preparing=true;render();
  try {
    await checkCapabilities();
    if(state.task!==t||t.state!=='active')return;
    if(!hasCap('data.kv')||!hasCap('files.appData'))throw Error('本地保存权限不足，禁止付费请求');
    const cached=findReusable(t.rows,r,ACTION,REALTIME);
    if(cached){
      const {source,attempt,result}=cached;
      r.dataUpdatedAt=new Date().toISOString();r.result=result;r.status=result.status;r.note='同任务同链接复用八爪鱼响应；'+result.note;r.attempts.push({...attempt,reused:true,reusedFrom:attempt.reusedFrom||source.id,credits:undefined});t.updatedAt=new Date().toISOString();advanceRow(t);await persist();render();notify('已复用同任务的实时划线价，没有新提交或新增收费。');return;
    }
    if(t.rows.some(x=>x.sku===r.sku&&x.id!==r.id&&['collecting','unknown'].includes(x.status)))throw Error('该 SKU 有未结束或未知的采集，请先核对原任务');
    if(!state.action)throw Error(state.availability);
    const intent={requestId:crypto.randomUUID(),phase:'prepared',actionId:ACTION,version:REALTIME,itemId:r.sku,startedAt:new Date().toISOString(),estimatedCredits:state.action.credits,uncertain:false,previousStatus:r.status,previousNote:r.note};
    state.prepared={rowId:r.id,requestId:intent.requestId,preparedAt:Date.now(),taskId:t.id};
    r.attempts.push(intent);r.status='prepared';r.note='请求意图已保存，等待第二步新点击授权';
    await persist();if(state.prepared?.requestId===intent.requestId)notify('准备完成且意图已保存。第二步将打开宿主确认，可能产生费用。');
  } finally{state.preparing=false;render();}
}
function runPrepared(){
  const p=state.prepared,t=state.task,r=currentRow(),a=r?.attempts.at(-1);
  if(!p||state.busy||state.preparing||state.storageError||!queryable(t)||a?.version!==REALTIME||t.state!=='active'||r?.id!==p.rowId||p.taskId!==t.id||a?.phase!=='prepared'||a.actionId!==ACTION||a.requestId!==p.requestId||a.itemId!==r.sku)return;
  if(Date.now()-p.preparedAt>120000){notify('准备已超过两分钟，请暂停再继续并重新准备，以刷新配置与价格。',true);return;}
  state.busy=true;r.status='running';r.note='等待宿主确认或接口响应；已提交的请求不会因暂停或关窗而取消';a.phase='inflight';a.uncertain=true;
  let pending;
  // 新点击内直接调用，不在 runAction 前等待网络、元数据或异步持久化。
  try{pending=sdk.connectors.runAction({requestId:a.requestId,actionId:a.actionId,params:priceParams(a.itemId)});}catch(e){pending=Promise.reject(e);}
  state.prepared=null;render();
  persist(t).catch(e=>notify(e.message,true));
  void finishRun(pending,t,r,a);
}
async function finishRun(pending,t,r,a){
  try {
    const reply=await pending;a.completedAt=new Date().toISOString();a.reply=redact(reply);a.uncertain=false;
    if(reply?.ok){
      if(reply.requestId!==a.requestId)throw Error('宿主返回 requestId 不一致，提交状态须人工核查');
      if(typeof reply.credits==='number')a.credits=reply.credits;
      a.submitted=true;r.dataUpdatedAt=a.completedAt;r.result=normalizeAction(reply.data,r.sku,a.actionId,a.version);r.status=r.result.status;r.note=r.result.note;
      if(r.result.status==='collecting'){a.runId=r.result.runId;a.phase='collecting';t.state='paused';}else a.phase=r.result.canReuse?'received':'unverified';
    } else {
      a.code=reply?.code||'unknown';a.submitted=reply?.submitted;a.uncertain=reply?.submitted!==false&&!['cancelled','permission_denied','login_required','context_changed','action_unavailable','busy','invalid_request','insufficient_balance','rate_limited'].includes(a.code);
      if(reply?.submitted===true)a.uncertain=true;
      a.phase=a.uncertain?'unknown':'rejected';r.status=a.uncertain?'unknown':a.code==='cancelled'?'cancelled':'failed';
      const messages={cancelled:'已在宿主取消授权，未自动重试',permission_denied:'连接器权限声明不完整，请返回开发对话修复集成',login_required:'需要登录 NewMax',insufficient_balance:'余额不足，已暂停任务；充值后手动继续',rate_limited:'触发限流，已暂停；请遵循服务端要求稍后手动继续',busy:'连接器忙，请稍后手动准备',action_unavailable:'实时查价暂不可用，请刷新接入状态',context_changed:'宿主上下文变化，未继续执行'};
      r.note=a.uncertain?'请求结果与计费未知，禁止重新提交；请用 requestId 核查记录':messages[a.code]||('查询失败：'+a.code);
      t.state='paused';
    }
    const path=`tasks/${t.id}/raw_responses/${a.requestId}.json`;a.evidencePath=path;
    try{await sdk.files.writeText(path,JSON.stringify(redact({taskId:t.id,sheet:t.sheet,rowNumber:r.rowNumber,sku:r.sku,actionId:a.actionId,requestId:a.requestId,startedAt:a.startedAt,completedAt:a.completedAt,reply:a.reply,normalized:r.result}),null,2));}catch(e){a.evidencePath=null;a.evidenceError=redact(e.message);t.state='paused';r.note+='；原始响应文件保存失败（内容仍在任务记录）：'+redact(e.message);}
  } catch(e){a.completedAt=new Date().toISOString();a.phase='unknown';a.uncertain=true;a.error=redact(e.message);r.status='unknown';r.note='请求异常，可能已提交或计费；保留 requestId，不自动重试：'+redact(e.message);t.state='paused';}
  finally{
    if(a.uncertain)await lookupReceipt(sdk.connectors,a);
    t.updatedAt=new Date().toISOString();advanceRow(t);
    let saveError=null;try{await persist(t);}catch(e){saveError=e.message;}state.busy=false;render();
    if(saveError)notify(saveError,true);
    else notify(r.status==='unknown'?'结果未知，任务已暂停。请核查原始 requestId，不要创建新请求重试。':`第 ${r.rowNumber} 行：${STATUS[queryOutcome(r)??r.status]}。${queryOutcome(r)==='success'?'':r.note}`,r.status==='unknown'||r.status==='failed'||!!a.evidenceError);
  }
}
function shopDisplay(row,action){
  if(action!==LEGACY_ACTION&&action!==ORIGIN)return '—';
  if(!row.result)return '—';
  if(Object.hasOwn(row.result,'shopTypeRaw'))return row.result.shopTypeRaw??'未返回';
  const a=row.attempts.at(-1);
  if(!a?.reply?.ok||a.uncertain||a.actionId!==action||a.itemId!==row.sku)return '—';
  if(action===LEGACY_ACTION)return '待复核';
  const result=normalizeAction((a.resultReply||a.reply).data,row.sku,action);
  return Object.hasOwn(result,'shopTypeRaw')?(result.shopTypeRaw??'未返回'):'—';
}
function productLink(r,inTable=false){const url=productUrl(r);return url?`<a class="${inTable?'link-button':'sub'}" href="${esc(url)}" aria-label="打开第 ${esc(r.rowNumber)} 行商品页" target="_blank" rel="noopener noreferrer">${inTable?'打开':'商品链接 ↗'}</a>`:(inTable?'—':'');}
function editable(t,r){return queryable(t)&&!!r?.sku&&!state.busy&&!state.prepared&&!state.preparing&&!['running','prepared','collecting','skipped'].includes(r.status)&&(!t.updateRule||t.updateRule.mode!=='range'||r.rowNumber>=t.updateRule.startRow&&r.rowNumber<=t.updateRule.endRow);}
function editRow(t,r){const value=shopDisplay(r,t.actionId);openModal(`<div class="dialog-head"><h2>编辑第 ${r.rowNumber} 行</h2><button data-action="close" aria-label="关闭编辑">✕</button></div><div class="dialog-body"><h3>${esc(r.name)}</h3><p>SKU ${esc(r.sku)}　${productLink(r)}</p><label class="field">商品地址（可复制）<input readonly value="${esc(productUrl(r))}"></label><div class="form-row"><label class="field">划线价（元）<input id="editPrice" inputmode="decimal" value="${esc(r.result?.price??'')}"></label><label class="field">店铺类型<input id="editType" maxlength="100" value="${esc(['—','未返回'].includes(value)?'':value)}"></label><label class="field">是否自营<select id="editShop">${['待核实','自营','非自营'].map(v=>`<option ${v===r.result?.shop?'selected':''}>${v}</option>`).join('')}</select></label></div><p>保存后更新本行数据时间，不重新查询，也不修改原采集回执。</p><p id="editError" role="alert" class="error-text"></p></div><div class="dialog-footer"><button data-action="close">取消</button><button class="primary" data-action="saveRow" data-id="${esc(r.id)}">保存修正</button></div>`);}
function detailRow(id){
  const t=state.task,r=t.rows.find(x=>x.id===id);if(!r)return;
  openModal(`<div class="dialog-head"><h2>第 ${r.rowNumber} 行 · 查询与证据</h2><button class="ghost" data-action="close" aria-label="关闭详情">✕</button></div><div class="dialog-body"><div class="detail-grid"><dl class="kv"><dt>商品</dt><dd>${esc(r.name||'未命名')}</dd><dt>业务编码</dt><dd>${esc(r.code||'—')}</dd><dt>SKU</dt><dd class="mono">${esc(r.sku||'—')}</dd><dt>状态</dt><dd>${resultPill(r)}</dd><dt>原始链接</dt><dd>${r.normalizedUrl?`<a href="${esc(r.normalizedUrl)}" target="_blank" rel="noopener noreferrer">打开已校验商品链接 ↗</a>`:esc(r.original||'空')}</dd></dl><dl class="kv"><dt>店铺类型</dt><dd>${esc(shopDisplay(r,t.actionId))}</dd>${t.actionId!==OLD_PRICE?`<dt>是否自营</dt><dd>${esc(r.result?.shop||'—')}</dd>`:''}${t.actionId===OLD_PRICE?`<dt>${PRICE_COLUMN}</dt><dd>${r.result?.currentRaw?esc(r.result.currentRaw)+'（单位未核实）':'未取得'}</dd>`:''}<dt>划线价</dt><dd>${esc(r.result?.price||'未核实')}</dd>${r.result?.originalCandidate?`<dt>待核实原价</dt><dd>${esc(r.result.originalCandidate)}（不计入划线价）</dd>`:''}<dt>数据更新时间</dt><dd>${esc(formatTime(rowTime(r)))}${r.manualReview?' · 人工修正':''}</dd><dt>工作表</dt><dd>${esc(t.sheet)} / 第 ${r.rowNumber} 行</dd></dl></div><div class="banner">${esc(displayNote(r.note)||'尚未查询')}</div>${r.result?.rawPrices?`<dl class="kv"><dt>商品名称</dt><dd>${esc(r.result.responseTitle||'未提供')}</dd><dt>店铺名称</dt><dd>${esc(r.result.shopName||'未提供')}</dd>${queryable(t)?`<dt>分类依据</dt><dd>${r.manualReview?'人工修正':!r.result.shopName?'未返回店名':[REALTIME,'jd-v3-shop-name-20261222'].includes(r.result.mappingVersion)?'按店名中的“旗舰店”和“自营”分别判断':'历史记录，可在下方重新解析'}</dd>`:''}</dl>`:''}<div class="actions" style="margin:16px 0"><button data-action="reparse" data-id="${r.id}" ${!r.manualReview&&['received','unverified'].includes(r.attempts.at(-1)?.phase)&&r.attempts.at(-1)?.reply?.ok&&!r.attempts.at(-1)?.uncertain?'':'disabled'}>本地重新解析已存响应（不收费）</button></div><h3>查询尝试（${r.attempts.length}）</h3>${r.attempts.length?r.attempts.map((a,i)=>`<details><summary>第 ${i+1} 次 · ${esc(a.phase)} ${a.reused?'· 同任务复用':''} · ${esc(formatTime(a.completedAt||a.startedAt))}</summary><dl class="kv" style="margin-top:12px"><dt>requestId</dt><dd class="mono">${esc(a.requestId)}</dd><dt>动作版本</dt><dd class="mono">${esc(a.actionId)}</dd><dt>费用</dt><dd>目录估算 ${esc(a.estimatedCredits)} N币；${typeof a.credits==='number'?'实扣 '+esc(a.credits)+' N币':'实扣未返回，不以估算代替'}</dd><dt>证据相对路径</dt><dd>${esc(a.evidencePath||'无响应证据文件')}</dd></dl></details>`).join(''):'<p class="muted" style="margin-top:12px">没有查询尝试。无效输入保留原因，但不调用接口。</p>'}<div class="actions" style="margin-top:18px"><button data-action="evidence" data-id="${r.id}">↓ 导出此行证据 JSON</button></div></div>`);
}
function download(bytes,name,mime){
  const blob=new Blob([bytes],{type:mime});const url=URL.createObjectURL(blob);
  if(state.download)URL.revokeObjectURL(state.download.url);
  state.download={url,name,bytes:blob.size};const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();return state.download;
}
async function exportResult(){
  if(!state.task||state.busy)throw Error('请等待在途请求保存后另存');
  const task=state.task;notify('正在读取备份并生成结果；不修改原文件…');
  const source=fromBase64(await sdk.files.readText(task.sourcePath));const bytes=await exportWorkbook(task,source);
  download(bytes,safeFilename(task.filename.replace(/\.(xlsx|xls)$/i,'')+'_查价结果_'+task.id+'.xlsx'),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');render();notify('结果工作簿已生成并请求另存。原始文件未被修改；可点击文件名再次保存。');
}
function reportTask(){
  const t=state.task;const report={schemaVersion:2,reportType:'脱敏技术执行报告，不含原始业务整表',taskId:t.id,createdAt:t.createdAt,updatedAt:t.updatedAt,generatedAt:new Date().toISOString(),actionId:queryable(t)&&t.rows.some(r=>r.attempts.some(a=>a.version===REALTIME))?ORIGIN:t.actionId||null,originalActionId:t.actionId,updateRule:t.updateRule||null,state:t.state,totalRows:t.rows.length,statusCounts:counts(t.rows),limitations:['按批或单笔原生确认，不自动续跑',queryable(t)?'实时划线价按商品编号匹配，旧原价候选单列，店铺类型和自营按店名判断':'历史任务按原查询规则记录','结果另存，不覆盖源文件'],attempts:t.rows.flatMap(r=>r.attempts.map(a=>({rowNumber:r.rowNumber,sku:r.sku,version:a.version,batchId:a.batchId,submitted:a.submitted,runId:a.runId,requestId:a.requestId,actionId:a.actionId||null,phase:a.phase,startedAt:a.startedAt,completedAt:a.completedAt,estimatedCredits:a.estimatedCredits,credits:a.credits,reused:!!a.reused,uncertain:a.uncertain,code:a.code,businessCode:a.reply?.data?.code,businessMessage:typeof a.reply?.data?.message==='string'?a.reply.data.message.slice(0,180):undefined,evidencePath:a.evidencePath}))) };
  download(JSON.stringify(redact(report),null,2),t.id+'_执行报告.json','application/json');render();notify('执行报告已生成，仅包含任务元数据、行号与脱敏调用追踪，不包含原始整表。');
}
async function onAction(action,id){
  if(action==='close'){closeModal();return;}
  if(action==='new'||action==='demo'){
    if(state.busy||state.preparing||state.prepared)throw Error('请先结束当前步骤，或暂停任务以撤销已准备的意图');
    openImport();if(action==='demo')await loadFile(new File([makeDemo()],'演示输入_非真实查询.xlsx'));return;
  }
  if(action==='template'){download(makeTemplate(),'京东查价输入模板.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');notify('模板已生成，示例行仅为输入；不会自动发起查询。');return;}
  if(action==='check'){notify('正在读取宿主配置与动作元数据，不执行收费查询…');await checkCapabilities();render();notify(state.availability,!state.action);return;}
  if(action==='saveTask'){const b=$('[data-action="saveTask"]');if(b)b.disabled=true;await saveTask();return;}
  if(action==='open'){await openTask(id);return;}
  if(action==='migrate'){
    const t=state.task;if(!t||queryable(t)||state.busy||state.preparing||state.prepared)throw Error('不能在当前状态迁移任务');
    if(t.rows.some(r=>['unknown','running','prepared','collecting'].includes(r.status)))throw Error('原任务有未核实提交，请先核对原始回执，避免重复采集');
    const bytes=fromBase64(await sdk.files.readText(t.sourcePath));if(t!==state.task)return;
    await loadFile(new File([bytes],t.filename));const d=state.draft;Object.assign(d,{sheet:t.sheet,headerRow:t.headerRow,mapping:{...t.mapping,existing:autoMap(d.parsed.matrices[t.sheet][t.headerRow-1]||[],'划线价').existing},policy:t.policy,name:taskTitle(t.name)+' · 新任务',parentTaskId:t.id,updateRule:{...defaultUpdateRule(),...t.updateRule,batchIndex:0,nextDueAt:null}});renderImport();return;
  }
  if(action==='nextRound'){
    const t=state.task;if(!t?.updateRule||!queryable(t)||state.busy||state.preparing||state.prepared||!['completed','stopped'].includes(t.state)||t.rows.some(r=>['unknown','collecting'].includes(r.status)))throw Error('请先结束本轮并核实未知提交。');
    const bytes=fromBase64(await sdk.files.readText(t.sourcePath));if(t!==state.task)return;
    await loadFile(new File([bytes],t.filename));Object.assign(state.draft,{sheet:t.sheet,headerRow:t.headerRow,mapping:{...t.mapping},policy:t.policy,name:t.filename+' · 新一轮',updateRule:{...t.updateRule,batchIndex:0,nextDueAt:null}});renderImport();return;
  }
  if(action==='select'){
    if(!scopedRows(state.task).some(r=>r.id===id))throw Error('该行不在当前查询范围内，可点详情查看。');
    if(state.busy||state.preparing||state.prepared)throw Error('请先完成当前授权意图，或暂停任务安全撤销准备，再切换行');state.selected=id;render();return;
  }
  if(action==='detail'){detailRow(id);return;}
  if(action==='editRow'||action==='saveRow'){
    const t=state.task,i=t?.rows.findIndex(x=>x.id===id),r=t?.rows[i];if(!editable(t,r))return;
    if(action==='editRow'){editRow(t,r);return;}
    let next;const at=new Date().toISOString();try{next=correctedRow(r,{price:$('#editPrice').value,type:$('#editType').value,shop:$('#editShop').value},at);}catch(e){$('#editError').textContent=e.message;return;}
    const button=$('[data-action="saveRow"]');button.disabled=true;const previous=t.updatedAt;t.rows[i]=next;t.updatedAt=at;
    try{await persist(t);}catch(e){t.rows[i]=r;t.updatedAt=previous;$('#editError').textContent=e.message;button.disabled=false;return;}
    closeModal();render();notify(`第 ${r.rowNumber} 行已保存人工修正`);return;
  }
  if(action==='reparse'){
    if(state.busy||state.preparing||state.prepared)throw Error('请先结束当前查询或撤销已准备的意图');
    const r=state.task.rows.find(x=>x.id===id);const a=r?.attempts.at(-1);
    if(r?.manualReview||!a?.reply?.ok||a.uncertain||!['received','unverified'].includes(a.phase))throw Error('最后一次尝试没有可供重新解析的确定响应');
    const next=normalizeAction((a.resultReply||a.reply).data,r.sku,a.actionId||state.task.actionId||LEGACY_ACTION,a.version);a.normalizations||=[];a.normalizations.push({at:new Date().toISOString(),previous:r.result,next});
    r.dataUpdatedAt=new Date().toISOString();r.result=next;r.status=next.status;r.note=next.note;a.phase=next.canReuse?'received':'unverified';await persist();closeModal();render();notify('已使用保存的原始响应本地重新解析；未提交接口，未新增收费。');return;
  }
  if(action==='batchSetup'){if(queryable(state.task)&&!state.busy&&!state.preparing&&!state.prepared&&!state.batchPlan)showBatch();return;}
  if(action==='retrySetup'){if(queryable(state.task)&&!state.busy&&!state.preparing&&!state.prepared&&!state.batchPlan)showRetry();return;}
  if(action==='applyBatch'){await stageBatch();return;}
  if(action==='runBatch'){runBatch();return;}
  if(action==='start'){await changeTaskState('active');return;}
  if(action==='pause'){await changeTaskState('paused');return;}
  if(action==='stop'){await changeTaskState('stopped');return;}
  if(action==='poll'){
    const t=state.task,r=currentRow(),a=r?.attempts.at(-1);if(state.busy||state.preparing||state.prepared||!state.pollReady||!queryable(t)||!canPoll(r))return;
    const requestId=crypto.randomUUID();state.busy=true;
    try{
      const pending=sdk.connectors.runAction({requestId,actionId:POLL,params:{run_id:a.runId}});render();const reply=await pending;
      const log={at:new Date().toISOString(),requestId,runId:a.runId,actionId:POLL,code:reply?.code,credits:reply?.credits};(a.polls||=[]).push(log);
      if(!reply?.ok||reply.requestId!==requestId)throw Error('无法取回结果：'+(reply?.code||'回执不匹配'));
      const result=normalizeAction(reply.data,r.sku,ORIGIN,a.version);
      if(result.runId&&result.runId!==a.runId)throw Error('运行号不匹配');
      if(result.status==='review'||(a.uncertain&&!result.canReuse))throw Error('未能核实原商品和结果');
      log.path=`tasks/${t.id}/raw_responses/${requestId}.json`;await sdk.files.writeText(log.path,JSON.stringify(redact({requestId,actionId:POLL,runId:a.runId,sku:r.sku,reply}),null,2));
      if(result.status==='collecting')r.note='原采集仍在进行，可稍后免费取回。';else {a.resultReply=redact(reply);a.uncertain=false;r.dataUpdatedAt=log.at;a.completedAt=log.at;a.phase=result.canReuse?'received':'unverified';r.result=result;r.status=result.status;r.note=result.note;if(t.state!=='stopped'&&!scopedRows(t).some(x=>['collecting','unknown','todo'].includes(x.status)||canRetry(x))){t.state='active';advanceRow(t);}}
      notify(r.note);
    }catch(e){r.note=e.message+'；保留原运行号，不重新提交。';notify(r.note,true);}finally{t.updatedAt=new Date().toISOString();try{await persist(t);}finally{state.busy=false;render();}}return;
  }
  if(action==='prepare'){await prepareRow();return;}
  if(action==='export'){await exportResult();return;}
  if(action==='report'){reportTask();return;}
  if(action==='evidence'){const r=state.task.rows.find(r=>r.id===id);download(JSON.stringify(redact({taskId:state.task.id,sheet:state.task.sheet,...r}),null,2),state.task.id+'_row'+r.rowNumber+'_证据.json','application/json');notify('此行证据已生成；包含该行业务信息与脱敏响应，请妥善保管。');return;}
  if(action==='resetFilter'){state.filter='all';state.search='';state.page=0;render();return;}
  if(action==='prev'||action==='next'){state.page+=action==='prev'?-1:1;render();}
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-action],[data-nav]');if(!b||b.disabled)return;
  if(b.dataset.nav){goTo(b.dataset.nav);return;}
  if(b.dataset.action==='run'){runPrepared();return;}
  void onAction(b.dataset.action,b.dataset.id).catch(err=>{
    if($('#modal').open&&$('#modalContent').querySelector('[data-import]')){if(state.draft)state.draft.error=err.message;$('#importError').textContent=err.message;const save=$('[data-action="saveTask"]');if(save)save.disabled=false;}else notify(err.message,true);
  });
});
document.addEventListener('change',e=>{
  const el=e.target;
  if(el.id==='fileInput'){if(el.files[0])void loadFile(el.files[0]).catch(err=>{$('#importError').textContent='文件读取失败：'+err.message;});return;}
  const d=state.draft;
  if(el.dataset.plan&&el.tagName==='SELECT'){d.updateRule[el.dataset.plan]=el.value;d.error='';const top=$('.dialog-body').scrollTop;renderImport();$('.dialog-body').scrollTop=top;document.querySelector(`[data-plan="${el.dataset.plan}"]`).focus({preventScroll:true});return;}
  if(el.id==='sheetSelect'){d.updateRule={...d.updateRule,startRow:d.headerRow+1,endRow:d.parsed.matrices[el.value].length};d.sheet=el.value;d.mapping=autoMap(d.parsed.matrices[d.sheet][d.headerRow-1]||[],'划线价');renderImport();}
  if(el.id==='headerRow'){d.headerRow=Math.max(1,Math.min(100,Math.trunc(Number(el.value))||1));d.updateRule.startRow=d.headerRow+1;d.updateRule.endRow=d.parsed.matrices[d.sheet].length;d.mapping=autoMap(d.parsed.matrices[d.sheet][d.headerRow-1]||[],'划线价');renderImport();}
  if(el.dataset.map){d.mapping[el.dataset.map]=Number(el.value);renderImport();}
  if(el.id==='existingPolicy'){d.policy=el.value;renderImport();}
  if(el.id==='xlsConsent'){d.xlsConsent=el.checked;renderImport();}
  if(el.id==='statusFilter'){state.filter=el.value;state.page=0;render();}
  if(el.id==='historyFilter')$('#historyList').innerHTML=taskList(state.tasks.filter(t=>el.value==='all'||t.state===el.value));
});
document.addEventListener('input',e=>{
  if(e.target.dataset.plan&&e.target.type==='number'){state.draft.updateRule[e.target.dataset.plan]=e.target.value;state.draft.error='';refreshPlan(state.draft);return;}
  if(e.target.id==='batchCount'){refreshBatch();return;}
  if(e.target.id==='taskName')state.draft.name=e.target.value;
  if(e.target.id==='search'){const pos=e.target.selectionStart;state.search=e.target.value;state.page=0;renderTask();$('#search').focus();$('#search').setSelectionRange(pos,pos);}
});
window.addEventListener('beforeunload',e=>{if(state.busy||state.batchPlan||state.preparing){e.preventDefault();e.returnValue='请求仍在进行，关窗不等于撤销调用';}});
async function init(){
  try{
    if(!sdk)throw Error('请在 NewMax 本地应用窗口中打开');
    const bootstrap=await sdk.app.getBootstrap();setBrand(bootstrap);sdk.app.onChanged?.(setBrand);
    await checkCapabilities();
    if(!hasCap('data.kv'))throw Error('应用数据权限不可用，无法读取本地任务');
    state.tasks=(await sdk.data.get('task-index'))||[];
    $('#taskCount').textContent=state.tasks.length;render();
  }catch(e){render();notify(e.message,true);}
}
function refreshDue(){for(const el of document.querySelectorAll('[data-due]')){const nextDueAt=el.dataset.due;if(nextDueAt&&isUpdateDue({nextDueAt}))el.textContent='已到期：'+formatTime(nextDueAt);}}
window.addEventListener('focus',refreshDue);setInterval(refreshDue,30000);
void init();
