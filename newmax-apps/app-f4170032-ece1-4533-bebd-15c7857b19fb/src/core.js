import {ORIGIN,POLL,normalizeOrigin,classifyShop,REALTIME} from './origin.js';

export const DETAIL = 'tools.jd.justoneapi.x.jd-get-item-detail-v3';
export const LEGACY_ACTION = DETAIL;
export const queryable=t=>[ORIGIN,DETAIL].includes(t?.actionId);
export const ACTION = 'tools.jd.justoneapi.x.jd-get-item-price-v1';
export const PRICE_COLUMN = '京东现价原值';
export const PRICE_OUTPUTS = [PRICE_COLUMN,'京东商品ID','价格来源','接口价格原值','字段映射版本','查询时间','处理状态','异常说明','证据路径','任务编号'];
export const STATUS = {todo:'未处理',prepared:'待授权',running:'查询中',collecting:'采集中',unknown:'结果未知',review:'待复核',partial:'部分成功',success:'成功',failed:'失败',skipped:'已跳过',cancelled:'已取消'};
export const OUTPUTS = ['划线价','店铺类型','京东商品ID','店铺名称','当前价格','价格来源','接口原价候选','接口价格原值','自营字段原值','字段映射版本','查询时间','处理状态','异常说明','证据路径','任务编号'];
export const UPDATE_MODES = {full:'全量更新',batch:'分批更新',range:'指定行范围'};
export const UPDATE_FREQUENCIES = {manual:'手动执行',daily:'每日提醒',weekly:'每周提醒',monthly:'每月提醒'};
export function normalizeUpdateRule(rule={},maxRow=5100) {
  const mode=Object.hasOwn(UPDATE_MODES,rule.mode)?rule.mode:'full';
  const frequency=Object.hasOwn(UPDATE_FREQUENCIES,rule.frequency)?rule.frequency:'manual';
  const int=(value,fallback)=>Number.isInteger(Number(value))?Number(value):fallback;
  const batchSize=Math.min(maxRow,Math.max(1,int(rule.batchSize,20)));
  const startRow=Math.min(maxRow,Math.max(1,int(rule.startRow,2)));
  const endRow=Math.min(maxRow,Math.max(startRow,int(rule.endRow,maxRow)));
  const batchIndex=Math.max(0,int(rule.batchIndex,0));
  return {mode,batchSize,batchIndex,startRow,endRow,frequency,nextDueAt:typeof rule.nextDueAt==='string'&&rule.nextDueAt?rule.nextDueAt:null};
}
export function scheduleNext(from,frequency) {
  if(frequency==='manual') return null;
  const d=new Date(from||Date.now());
  if(Number.isNaN(d.getTime())) return null;
  if(frequency==='daily') d.setDate(d.getDate()+1);
  else if(frequency==='weekly') d.setDate(d.getDate()+7);
  else if(frequency==='monthly'){const day=d.getDate();d.setDate(1);d.setMonth(d.getMonth()+1);const last=new Date(d.getFullYear(),d.getMonth()+1,0).getDate();d.setDate(Math.min(day,last));}
  else return null;
  return d.toISOString();
}
export function isUpdateDue(rule,now=Date.now()) {
  return !!rule?.nextDueAt&&new Date(rule.nextDueAt).getTime()<=new Date(now).getTime();
}
export function plannedRows(rows,rule={},wholePlan=false) {
  const candidates=rows.filter(r=>r.sku&&r.status!=='skipped');
  if(rule.mode==='range')return candidates.filter(r=>r.rowNumber>=rule.startRow&&r.rowNumber<=rule.endRow);
  if(rule.mode==='batch'&&!wholePlan){const start=rule.batchIndex*rule.batchSize;return candidates.slice(start,start+Number(rule.batchSize));}
  return candidates;
}
export function validatePlan(rows,rule){
  const first=rows[0]?.rowNumber,last=rows.at(-1)?.rowNumber;
  const integer=v=>v!==''&&Number.isSafeInteger(Number(v));
  if(rule.mode==='batch'&&(!integer(rule.batchSize)||rule.batchSize<1||rule.batchSize>5000))return '每批行数须为 1～5,000 的整数。';
  if(rule.mode==='range'&&(!integer(rule.startRow)||!integer(rule.endRow)||rule.startRow<first||rule.endRow>last||Number(rule.startRow)>Number(rule.endRow)))return `请输入 ${first??'—'}～${last??'—'} 内的 Excel 原始行号，起始行不能大于结束行。`;
  if(rule.mode!=='full'&&!plannedRows(rows,rule).length)return '所选范围没有可查询商品，请调整范围或已有结果处理方式。';
  return '';
}
export function parseLink(value) {
  const text=String(value??'').trim();
  if (!text) return {valid:false,error:'商品链接为空'};
  try {
    const u=new URL(text);
    if (!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port||!['item.jd.com','item.jingdonghealth.cn'].includes(u.hostname)) throw Error();
    const m=/^\/([0-9]{1,25})\.html$/.exec(u.pathname);
    if (!m||/^0+$/.test(m[1])) throw Error();
    return {valid:true,sku:m[1],url:`https://${u.hostname}/${m[1]}.html`,health:u.hostname==='item.jingdonghealth.cn'};
  } catch { return {valid:false,error:'不支持的商品链接；仅接受京东/京东健康完整商品 URL'}; }
}
// 金额始终以十进制文本保留，不在规则计算中使用浮点数。
export function decimal(value) {
  if (typeof value!=='string'&&typeof value!=='number') return null;
  const s=String(value).trim();
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(s)||!/[1-9]/.test(s)) return null;
  const [a,b]=s.split('.'); return a.replace(/^0+(?=\d)/,'')+(b?'.'+b:'');
}
// 此结构是应用内部证据模型，不代表连接器存在同名字段。
export function normalizeEvidence(e,sku) {
  let issues=[]; let price=null,source='待核实',shop='待核实',current=null;
  if (!e?.verified) return {shop,price,current,source,status:'review',note:'接口字段语义尚未核验；价格留空，店铺待核实'};
  if (e.sku!==sku) return {shop,price,current,source,status:'review',note:'响应 SKU 与请求不一致，禁止写入价格'};
  if (e.selfOperated===true) shop='自营'; else if(e.selfOperated===false) shop='非自营'; else issues.push('自营字段缺失或语义不明');
  if(e.currency!=='CNY') issues.push('币种/计价单位未确认为人民币元');
  else {
    current=decimal(e.currentPrice);
    if (e.strikeState==='present'&&decimal(e.strikePrice)) {price=decimal(e.strikePrice);source='原始划线价';}
    else if(e.strikeState==='absent'&&e.ordinaryPrices?.length===1&&decimal(e.ordinaryPrices[0])&&!e.conditional) {price=decimal(e.ordinaryPrices[0]);source='单一售价回填';}
    else issues.push('划线价缺失、无效或仅有条件价格；禁止推测');
  }
  if(e.specMismatch) {issues.push('商品规格不一致');price=null;source='待核实';}
  if(e.stale) issues.push('接口数据可能过期');
  if(e.conflict) {issues.push('接口字段冲突');price=null;source='待核实';}
  return {shop,price,current,source,status:issues.length?'review':'success',shopName:e.shopName||'',note:issues.join('；')||'自营与价格证据已核实'};
}
export function normalizeRaw(raw,sku) {
  const base=normalizeEvidence(null,sku);
  if(!raw||raw.code!==0||!raw.data||typeof raw.data!=='object') {
    return {...base,canReuse:false,status:raw&&typeof raw.code==='number'&&raw.code!==0?'failed':'review',note:raw&&typeof raw.code==='number'&&raw.code!==0?'接口业务失败（code '+raw.code+'），不缓存失败结果':'响应结构未核实，未提取商品字段'};
  }
  const d=raw.data;
  if(typeof d.num_iid!=='string'||d.num_iid!==sku) return {...base,canReuse:false,note:'响应 SKU 与请求不一致或标识类型不可靠，禁止写入价格'};
  // 用户确认 is_self 布尔语义；仅读取明确路径，不把字段缺失、字符串或名称当布尔值。
  const selfFields={};
  if(Object.hasOwn(d,'is_self'))selfFields['data.is_self']=d.is_self;
  if(d.seller_info&&Object.hasOwn(d.seller_info,'is_self'))selfFields['data.seller_info.is_self']=d.seller_info.is_self;
  const values=Object.values(selfFields);
  const confirmed=values.length>0&&values.every(v=>typeof v==='boolean')&&values.every(v=>v===values[0]);
  const shop=confirmed?(values[0]?'自营':'非自营'):'待核实';
  const originalCandidate=decimal(d.orginal_price);
  const matchingSkus=Array.isArray(d.skus?.sku)?d.skus.sku.filter(x=>x.sku_id===sku):[];
  const selectedSku=matchingSkus.length===1?matchingSkus[0]:null;
  const skuOriginal=selectedSku?decimal(selectedSku.orginal_price):null;
  const conflict=originalCandidate&&skuOriginal&&Number(originalCandidate)!==Number(skuOriginal);
  return {...base,shop,canReuse:true,mappingVersion:'jd-v3-candidates-20261116',shopName:typeof d.seller_info?.shop_name==='string'?d.seller_info.shop_name:'',responseTitle:typeof d.title==='string'?d.title:'',providerRecordTime:typeof raw.recordTime==='string'?raw.recordTime:null,rawPrices:{price:d.price??null,orginal_price:d.orginal_price??null,promotion_price:d.promotion_price??null},selfFields,originalCandidate,selectedSku: selectedSku?{sku_id:selectedSku.sku_id,properties_name:selectedSku.properties_name,orginal_price:selectedSku.orginal_price,price:selectedSku.price}:null,priceConflict:!!conflict,note:[confirmed?'已按 is_self 布尔值识别店铺':values.length?'is_self 类型异常或字段冲突，店铺待核实':'响应未提供 is_self，店铺待核实',originalCandidate?'已保留 orginal_price 原价候选；尚未确认其页面划线价口径与人民币元单位，不写正式划线价':'接口原价为空或无效，不以当前价或过往三方价猜测',conflict?'商品层与匹配规格原价不一致，须复核':null].filter(Boolean).join('；')};
}
// 保留旧解析器用于历史证据。新查询、复用和手动重解析统一按店名判断。
export function normalizeDetail(raw,sku){
  const result=normalizeRaw(raw,sku);
  if(!result.canReuse)return result;
  const shopName=result.shopName.trim();
  const {shopTypeRaw,shop}=classifyShop(shopName);
  const originalCandidate=decimal(result.selectedSku?.orginal_price)??result.originalCandidate;
  const note=[shopName?'店铺类型和是否自营按店名判断':'未返回店名，店铺类型和是否自营待核实',
    result.priceConflict?'规格与商品原价不一致，展示对应规格原价，请核对':originalCandidate?'原价是否为页面划线价需复核':'未取得原价'].join('；');
  return {...result,shopName,shopTypeRaw,shop,originalCandidate,note,mappingVersion:'jd-v3-shop-name-20261222',
    status:shopName&&!result.priceConflict?'partial':'review'};
}
export function normalizeAction(raw,sku,actionId,version) {
  if(actionId===ORIGIN||actionId===POLL) return normalizeOrigin(raw,sku,version);
  if(actionId===DETAIL) return normalizeDetail(raw,sku);
  const base={shop:'待核实',price:null,current:null,source:'待核实',status:'review',canReuse:false};
  if(actionId!==ACTION) return {...base,note:'未识别的历史动作，不回填价格'};
  if(Number.isInteger(raw?.code)&&raw.code!==0) return {...base,status:'failed',note:`京东现价 V1 业务失败（code ${raw.code}）`};
  if(raw?.code!==0||!Array.isArray(raw.data?.data)) return {...base,note:'未识别京东现价 V1 响应结构，已保留原始响应'};
  const recordTime=typeof raw.recordTime==='string'?raw.recordTime:null;
  const matches=raw.data.data.filter(r=>r&&typeof sku==='string'&&/^\d{1,25}$/.test(sku)&&(r.good_id===sku||(Number.isSafeInteger(r.good_id)&&String(r.good_id)===sku)));
  if(matches.length!==1) return {...base,providerRecordTime:recordTime,note:matches.length?'响应包含多条同 SKU 价格，无法确定唯一现价':'未找到与请求 SKU 一致的记录'};
  const entry=matches[0];
  const currentRaw=decimal(entry.price)===null||(typeof entry.price==='number'&&Math.abs(entry.price)>Number.MAX_SAFE_INTEGER)?null:String(entry.price).trim();
  const evidence={...base,providerRecordTime:recordTime,rawPrices:{price:entry.price??null},mappingVersion:'jd-price-v1-raw-20261120'};
  if(currentRaw===null) return {...evidence,note:'匹配到 SKU，但现价不是有效正金额；仅保存原始响应'};
  return {...evidence,currentRaw,source:'京东现价 V1（单位未核实）',status:'partial',canReuse:true,note:'已取得匹配 SKU 的现价原值；单位未核实，不回填划线价或店铺类型'};
}
export function findReusable(rows,row,actionId,version) {
  for(const source of rows){
    if(source.id===row.id||source.normalizedUrl!==row.normalizedUrl)continue;
    for(let i=source.attempts.length-1;i>=0;i--){
      const attempt=source.attempts[i];
      if(attempt.phase!=='received'||attempt.uncertain||attempt.actionId!==actionId||attempt.itemId!==row.sku||!attempt.reply?.ok)continue;
      if(version===REALTIME&&attempt.version!==REALTIME)continue;
      const reply=actionId===ORIGIN&&Object.hasOwn(attempt,'resultReply')?attempt.resultReply:attempt.reply;
      if(!reply?.ok)continue;
      const result=normalizeAction(reply.data,row.sku,actionId,attempt.version);
      if(actionId===ORIGIN&&reply!==attempt.reply){
        const submission=normalizeOrigin(attempt.reply.data,row.sku);
        if(submission.status!=='collecting'||(result.runId&&result.runId!==submission.runId))continue;
      }
      if(result.canReuse)return {source,attempt,result};
    }
  }
  return null;
}
export function redact(value,depth=0) {
  if(depth>24) return '[超出记录深度]';
  if(Array.isArray(value)) return value.map(v=>redact(v,depth+1));
  if(value&&typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/token|cookie|authorization|password|secret|api[_-]?key|credential/i.test(k)?'[已脱敏]':redact(v,depth+1)]));
  if(typeof value==='string') return value.replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi,'$1[已脱敏]').replace(/([?&](?:token|key|sign|signature|secret|access_token)=)[^&\s]+/gi,'$1[已脱敏]');
  return value;
}
export function precheck(matrix,headerRow,mapping,policy='skip',resultLabel='划线价') {
  let last=matrix.length-1;
  while(last>=headerRow&&!(matrix[last]||[]).some(v=>String(v??'').trim())) last--;
  const rows=[];const seen=new Set();let valid=0,duplicates=0,skipped=0;
  for(let i=headerRow;i<=last;i++) {
    const cells=matrix[i]||[]; const original=String(cells[mapping.link]??''); const link=parseLink(original);
    let status=link.valid?'todo':'failed';let note=link.error||'';
    if(link.valid) {valid++;if(seen.has(link.sku)) duplicates++;seen.add(link.sku);}
    if(link.valid&&policy==='skip'&&mapping.existing>=0&&String(cells[mapping.existing]??'').trim()) {status='skipped';note=`按配置跳过已有${resultLabel}；另存时保留原结果`;skipped++;}
    rows.push({id:`r${i+1}`,rowNumber:i+1,code:String(cells[mapping.code]??''),name:String(cells[mapping.name]??''),spec:String(cells[mapping.spec]??''),original,sku:link.sku||'',normalizedUrl:link.url||'',health:!!link.health,status,note,attempts:[],result:null});
  }
  return {rows,total:rows.length,valid,invalid:rows.length-valid,duplicates,unique:seen.size,skipped,queryCount:new Set(rows.filter(r=>r.status==='todo').map(r=>r.normalizedUrl)).size};
}
export function counts(rows) {return rows.reduce((a,r)=>(a[r.status]=(a[r.status]||0)+1,a),{});}
export function canRetry(row) {return ['failed','cancelled'].includes(row.status)&&!!row.sku&&!row.attempts.some(a=>a.uncertain);}
export function recoverTask(task) {
  let changed=false;
  for(const r of task.rows) if(['running','prepared'].includes(r.status)) {r.status='unknown';r.note='上次授权意图可能已提交，结果与计费待人工核查；不会自动重发';const a=r.attempts.at(-1);if(a)a.uncertain=true;changed=true;}
  if(task.state==='active'||changed)task.state='paused';return task;
}
export function formatTime(iso) {return iso?new Date(iso).toLocaleString('zh-CN',{hour12:false})+' UTC'+(-new Date(iso).getTimezoneOffset()/60>=0?'+':'')+(-new Date(iso).getTimezoneOffset()/60):'—';}
