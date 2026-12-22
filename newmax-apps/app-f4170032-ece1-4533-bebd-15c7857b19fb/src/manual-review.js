import {decimal,parseLink} from './core.js';
export function productUrl(row){const p=parseLink(row.normalizedUrl||row.original);return p.valid&&p.sku===row.sku?p.url:'';}
export function rowTime(row){return row.dataUpdatedAt||(row.result&&row.attempts?.at(-1)?.completedAt)||null;}
// 只归并业务显示，原状态仍控制授权、恢复与重试。
export function queryOutcome({status,result}){
 if(status==='failed')return 'failed';
 if(!['success','partial','review'].includes(status))return null;
 return result?.price||result?.originalCandidate||result?.currentRaw?'success':'failed';
}
export function summary(row){
 if(row.status==='unknown')return '采集回执未知，请核对原查询记录';
 if(!row.manualReview&&row.result?.mappingVersion==='jd-v3-shop-name-20261222')return [!row.result.shopName?'店名缺失':'',row.result.priceConflict?'原价不一致':row.result.originalCandidate?'划线价待核实':'缺少原价'].filter(Boolean).join('；');
 if(row.status==='partial')return [!row.result?.price?'缺少划线价':'',!['自营','非自营'].includes(row.result?.shop)?'是否自营待核实':''].filter(Boolean).join('；')||'部分信息待核实';
 return row.manualReview?'已人工核对':row.attempts?.at(-1)?.reused?'同任务结果复用':'';
}
export function correctedRow(row,fields,at){
 const raw=String(fields.price??'').trim(),price=decimal(raw),shopTypeRaw=String(fields.type??'').trim(),shop=fields.shop;
 if(raw&&!price)throw Error('划线价须为大于零的金额，最多 12 位整数、6 位小数。');
 if(shopTypeRaw.length>100||!['待核实','自营','非自营'].includes(shop))throw Error('店铺类型最多 100 字；请选择有效的自营判断。');
 if(!price&&!shopTypeRaw&&shop==='待核实')throw Error('请至少填写一项核实结果。');
 const status=price&&shopTypeRaw&&shop!=='待核实'?'success':'partial';
 const result={...row.result,price,shopTypeRaw,shop,status,canReuse:false,source:'人工核对',note:'已人工核对'};
 return {...row,manualReview:true,originalReview:row.originalReview||{status:row.status,result:row.result??null,note:row.note??''},result,status:row.status==='unknown'?'unknown':status,note:row.status==='unknown'?row.note:'已人工核对',dataUpdatedAt:at};
}
