export const ORIGIN = 'tools.jd.item_origin_price';
export const POLL = 'tools.jd.get_run_result';

export const REALTIME='jd-price-realtime';
export function priceParams(sku){
  if(typeof sku!=='string'||!/^\d{1,25}$/.test(sku)||/^0+$/.test(sku))throw Error('商品编号无效');
  return {sku,max_records:1};
}
export function classifyShop(shopName){
  return {shopName,shopTypeRaw:shopName?(shopName.includes('旗舰店')?'旗舰店':'非旗舰'):'待核实',
    shop:shopName?(shopName.includes('自营')?'自营':'非自营'):'待核实'};
}
const pending = new Set(['queued','accepted','submitted','pending','waiting','running','processing','in_progress','collecting']);
const complete = new Set(['ok','success','succeeded','done','completed','finished']);
const failed = new Set(['error','failure','failed','cancelled','canceled','timeout','timed_out','aborted']);
const shops = new Map([
  ...['京东自营店','京东自营','自营店','自营'].map(s=>[s,'自营']),
  ...['非自营','非自营店','第三方','第三方店铺','第三方店','京东第三方店铺'].map(s=>[s,'非自营'])
]);
const idKeys = ['sku','skuId','sku_id','itemId','item_id','good_id','num_iid','product_id'];
const urlKeys = ['url','item_url','itemUrl','product_url','productUrl','商品链接'];
const containers = ['data','result','results','items','rows','records','output','list'];
const isObject = x => x!==null && typeof x==='object' && !Array.isArray(x);
const textId = v => typeof v==='string' ? v.trim() : Number.isSafeInteger(v) ? String(v) : '';
function skuFromURL(v) {
  try {
    const u=new URL(v);
    if(!['https:','http:'].includes(u.protocol)||!['item.jd.com','item.jingdonghealth.cn'].includes(u.hostname)||u.port||u.username||u.password)return '';
    return /^\/(\d{1,25})\.html$/.exec(u.pathname)?.[1]||'';
  } catch { return ''; }
}
function ids(record) {
  return [...idKeys.filter(k=>Object.hasOwn(record,k)).map(k=>textId(record[k])),
    ...urlKeys.filter(k=>Object.hasOwn(record,k)).map(k=>skuFromURL(record[k]))];
}
function prices(v) {
  if(typeof v==='string')try {v=JSON.parse(v);} catch {return null;}
  return isObject(v)?v:null;
}
function amount(v) {
  if(typeof v!=='string'&&typeof v!=='number')return null;
  const s=String(v).trim();
  return /^\d{1,12}(\.\d{1,6})?$/.test(s)&&/[1-9]/.test(s)?s:null;
}

// sku 是调用方发起单商品请求时绑定的 SKU，而不是从候选商品中挑出的默认值。
export function normalizeOrigin(raw,sku,version) {
  const base={price:null,shop:'待核实',shopName:'',current:null,source:'待核实',status:'review',canReuse:false};
  const review=note=>({...base,note});
  if(typeof sku!=='string'||!/^\d{1,25}$/.test(sku)||/^0+$/.test(sku))return review('缺少可靠的单条请求 SKU，禁止回填');
  let node=raw, records=null, runId='', queued=false, ended=false, bound=false, noData=false;
  // 只展开一条已知结果路径。不遍历任意键，也不把不同商品或不同分支拼成一个结果。
  for(let depth=0;depth<8;depth++) {
    if(Array.isArray(node)){records=node;break;}
    if(!isObject(node))return review('未识别八爪鱼响应结构');
    const states=[node.status,node.state,node.run_status,node.runStatus].filter(v=>v!=null).map(v=>String(v).trim().toLowerCase());
    const badCode=Object.hasOwn(node,'code')&&/^-?\d+$/.test(String(node.code))&&!['0','200'].includes(String(node.code));
    if(node.success===false||node.ok===false||badCode||states.some(s=>failed.has(s)))return {...base,status:'failed',note:'八爪鱼接口明确返回失败，不回填或复用'};
    if(states.some(s=>!pending.has(s)&&!complete.has(s)))return review('八爪鱼返回了未知状态，须核实');
    queued ||= states.some(s=>pending.has(s)); ended ||= states.some(s=>complete.has(s));
    for(const k of ['runId','run_id'])if(Object.hasOwn(node,k)){
      const id=textId(node[k]);
      if(!id||(runId&&id!==runId))return review('采集运行标识无效或冲突');
      runId=id;
    }
    noData ||= node.no_data===true;
    const keys=ids(node);
    if(keys.some(id=>id!==sku))return review('响应 SKU/链接与请求不一致或标识类型不可靠');
    bound ||= keys.length>0;
    const children=containers.filter(k=>node[k]!=null);
    if(children.length>1)return review('响应含多个候选结果路径，不能安全匹配商品');
    if(!children.length){
      if(['price','price_info','shop_type','shop_name'].some(k=>Object.hasOwn(node,k))) records=[node];
      break;
    }
    node=node[children[0]];
  }
  if(queued||(!ended&&runId&&!records&&!noData)){
    if(!runId||queued&&ended)return review('采集状态冲突或缺少运行标识');
    return {...base,status:'collecting',runId,note:'采集中；按运行标识取结果，不重复提交'};
  }
  if(noData||records?.length===0)return {...base,status:'failed',runId,note:'未取得该商品的划线价'};
  if(!records?.length||!records.every(isObject))return review('未识别商品记录，须核实');
  const matches=records.filter(r=>{const keys=ids(r);return keys.length&&keys.every(id=>id===sku);});
  const anonymous=records.filter(r=>!ids(r).length);
  const inferred=!matches.length&&records.length===1&&anonymous.length===1;
  if(!inferred&&(matches.length!==1||anonymous.length||records.some(r=>ids(r).includes(sku)&&ids(r).some(id=>id!==sku))))return review('无唯一匹配 SKU 或商品标识冲突，禁止回填');
  const r=matches[0]||anonymous[0];
  // 行级失败也不能因带有残留的价格字段而被当成成功。
  if(r!==node&&(r.success===false||r.ok===false||failed.has(String(r.status??r.state).toLowerCase())))return {...base,status:'failed',note:'匹配商品明确返回失败'};
  if(version===REALTIME||Object.hasOwn(r,'price')||Object.hasOwn(r,'no_data')){
    if(r.no_data===true)return {...base,status:'failed',runId,note:'未取得该商品的划线价'};
    if(r.sku!==sku||records.length!==1)return review('商品编号缺失、重复或不匹配，未写入价格');
    if(r.currency!==undefined&&r.currency!=='CNY')return review('币种不匹配，未写入价格');
    const price=amount(r.price);
    const name=r.shopName??r.shop_name,title=r.title??r.product_title;
    const shopName=typeof name==='string'?name.trim():'';
    return {...base,...classifyShop(shopName),price,runId,rawPrices:{price:r.price??null},
      responseTitle:typeof title==='string'?title:'',source:price?'京东实时划线价':base.source,
      mappingVersion:REALTIME,canReuse:!!price,status:price?'success':'failed',
      note:!price?'未取得有效划线价':shopName?'已取得划线价，旗舰店和自营按店名判断':'已取得划线价，未返回店名'};
  }
  const price=amount(prices(r.price_info)?.originPrice);
  const shopTypeRaw=typeof r.shop_type==='string'&&r.shop_type.trim()?r.shop_type:null;
  const shop=shops.get(shopTypeRaw?.trim())||base.shop;
  const shopName=typeof r.shop_name==='string'?r.shop_name.trim():'';
  const reasons=[];
  if(inferred&&!bound)reasons.push('记录未回显 SKU，仅按本次单 SKU 请求与唯一返回记录绑定');
  if(!price)reasons.push('未取得有效的 price_info.originPrice，不以其他价格代替');
  if(shop===base.shop)reasons.push('shop_type 未明确，不按店名推断');
  const useful=!!price||shop!==base.shop;
  return {...base,price,shop,shopName,shopTypeRaw,source:price?'八爪鱼 price_info.originPrice':base.source,
    status:price&&shop!==base.shop?'success':useful?'partial':'review',canReuse:useful,
    ...(runId?{runId}:{}),mappingVersion:'jd-origin-v1',note:reasons.join('；')||'已匹配 SKU 并取得划线价和店铺类型'};
}
