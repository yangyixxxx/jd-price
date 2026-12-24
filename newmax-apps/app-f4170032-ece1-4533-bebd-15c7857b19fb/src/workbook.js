import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import {ACTION,DETAIL,OUTPUTS,PRICE_OUTPUTS,PRICE_COLUMN,STATUS,formatTime} from './core.js';
import {rowTime,queryOutcome} from './manual-review.js';
import {ORIGIN,REALTIME} from './origin.js';

const ORIGIN_OUTPUTS=['划线价','店铺类型','是否自营','数据更新时间','京东商品ID','店铺名称','价格来源','字段映射版本','查询时间','处理状态','异常说明','证据路径','任务编号'];
export function readWorkbook(buffer) {
  if(buffer.byteLength>15*1024*1024) throw Error('文件超过 15 MB；验证版请拆分后导入');
  const wb=XLSX.read(buffer,{type:'array',cellDates:false,cellFormula:false,bookVBA:false,sheetRows:5102});
  if(!wb.SheetNames.length||wb.SheetNames.length>50)throw Error('工作簿为空或超过 50 个工作表');
  return {names:wb.SheetNames,matrices:Object.fromEntries(wb.SheetNames.map(name=>{
    const s=wb.Sheets[name];const range=XLSX.utils.decode_range(s['!ref']||'A1');
    if(range.e.c>199)throw Error('工作表超过 200 列；请缩小表格范围');
    if(s['!fullref']&&XLSX.utils.decode_range(s['!fullref']).e.r>=5100)throw Error('超过验证版读取上限，请拆分工作簿');
    return [name,XLSX.utils.sheet_to_json(s,{header:1,range:0,raw:false,defval:'',blankrows:true})];
  }))};
}
export function autoMap(headers,existingColumn='划线价') {
  const pick=names=>headers.findIndex(x=>names.includes(String(x).trim()));
  return {link:pick(['商品链接','京东链接','链接','商品URL']),code:pick(['睿择编码','RZ码','RZ编码','业务编码','编码']),name:pick(['商品名','商品名称','名称']),spec:pick(['规格','商品规格']),existing:pick([existingColumn])};
}
export function suggestSheet(names,matrices) {
  return names.find(name=>autoMap(matrices[name]?.[0]||[]).link>=0)||names[0]||'';
}
export function makeTemplate() {
  const wb=XLSX.utils.book_new();
  const data=[['睿择编码','商品名','规格','商品链接','过往三方价格','划线价','店铺类型',PRICE_COLUMN],['000001','样例输入（非查询结果）','','https://item.jd.com/2919299.html','','','','']];
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(data),'商品表');return XLSX.write(wb,{type:'array',bookType:'xlsx'});
}
export function makeDemo(type='xlsx') {
  const wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([
    ['睿择编码','商品名','规格','商品链接','过往三方价格','划线价','店铺类型',PRICE_COLUMN],
    ['000001','京东样例 · 待真实查询','','https://item.jd.com/2919299.html','','',''],
    ['000001','重复 SKU · 保留独立业务行','','https://item.jd.com/2919299.html?utm_source=demo','','',''],
    ['000003','京东健康样例 · 覆盖待验证','','https://item.jingdonghealth.cn/2919299.html','','',''],
    ['000004','空链接 · 输入错误','','','','',''],
    ['000005','不支持的站点','','https://example.com/2919299.html','','',''],
    ['000006','大数字 SKU · 仅解析测试','','https://item.jd.com/100123456789012345.html','','','']
  ]),'商品表');
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['说明'],['这是明确标注的演示输入；没有伪造的查询结果。']]),'说明');
  return XLSX.write(wb,{type:'array',bookType:type});
}
export function toBase64(buffer) {
  const bytes=new Uint8Array(buffer);let text='';for(let i=0;i<bytes.length;i+=0x8000)text+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(text);
}
export function fromBase64(text) {return Uint8Array.from(atob(text),c=>c.charCodeAt(0));}
export async function exportWorkbook(task,source) {
  const wb=new ExcelJS.Workbook();
  if(task.extension==='xlsx') await wb.xlsx.load(source);
  else {
    if(!task.xlsConsent)throw Error('必须明确同意 .xls 转换为 .xlsx');
    const parsed=readWorkbook(source);
    for(const n of parsed.names) {const s=wb.addWorksheet(n);for(const row of parsed.matrices[n])s.addRow(row.map(v=>String(v??'')));}
  }
  const ws=wb.getWorksheet(task.sheet);if(!ws)throw Error('找不到原工作表');
  const priceOnly=task.actionId===ACTION, origin=task.actionId===ORIGIN;
  const detail=task.actionId===DETAIL;
  const outputs=detail?[...new Set([...ORIGIN_OUTPUTS,...OUTPUTS])]:origin?ORIGIN_OUTPUTS:priceOnly?PRICE_OUTPUTS:OUTPUTS;
  const head=ws.getRow(task.headerRow);const locations={};
  const usedNames=new Map();head.eachCell((c,i)=>{const v=typeof c.value==='string'?c.value:c.text;if(outputs.includes(v)){if(usedNames.has(v))throw Error(`结果列“${v}”重复，无法安全另存`);usedNames.set(v,i);}});
  let last=head.cellCount;
  for(const name of outputs) {locations[name]=usedNames.get(name)||++last;head.getCell(locations[name]).value=name;}
  for(const r of task.rows) {
    if(r.status==='skipped'||(task.updateRule?.mode==='range'&&(r.rowNumber<task.updateRule.startRow||r.rowNumber>task.updateRule.endRow))||(task.updateRule?.mode==='batch'&&r.status==='todo'&&!r.attempts.length)) continue;
    const a=r.attempts.at(-1);const x=r.manualReview||['success','partial','review'].includes(r.status)?(r.result||{}):{};
    const values={'划线价':x.price?Number(x.price):null,'店铺类型':x.shop||null,'京东商品ID':r.sku||null,'店铺名称':x.shopName||null,'当前价格':x.current?Number(x.current):null,'价格来源':x.source||'无可用价格','接口原价候选':x.originalCandidate?Number(x.originalCandidate):null,'接口价格原值':x.rawPrices?JSON.stringify(x.rawPrices):null,'自营字段原值':x.selfFields?JSON.stringify(x.selfFields):null,'字段映射版本':x.mappingVersion||null,'查询时间':a?.completedAt?formatTime(a.completedAt):null,'处理状态':STATUS[queryOutcome(r)]||STATUS[r.status]||r.status,'异常说明':r.note||null,'证据路径':a?.evidencePath||null,'任务编号':task.id};
    if(origin){values['是否自营']=x.shop||null;values['数据更新时间']=rowTime(r)?formatTime(rowTime(r)):null;if(r.manualReview||x.mappingVersion===REALTIME)values['店铺类型']=x.shopTypeRaw||null;}
    if(detail){
      values['店铺类型']=x.shopTypeRaw||null;
      values['是否自营']=x.shop||null;
      values['数据更新时间']=rowTime(r)?formatTime(rowTime(r)):null;
      if(!x.price)values['价格来源']=x.originalCandidate?'商品原价，待复核':null;
    }
    if(priceOnly&&x.currentRaw)values[PRICE_COLUMN]=x.currentRaw;
    if(priceOnly&&!x.currentRaw)values['价格来源']=undefined;
    for(const k of outputs) {
      if(detail&&(values[k]==null||(!r.manualReview&&values[k]==='待核实'&&usedNames.has(k)&&ws.getRow(r.rowNumber).getCell(locations[k]).value!=null)))continue;
      if(origin){
        // 仅写确实取得的字段，不用 null / 待核实覆盖原表（包括原公式）。
        if(!r.manualReview&&k==='划线价'&&(!x.price||!['success','partial'].includes(r.status)))continue;
        if(!r.manualReview&&values[k]==='待核实'&&usedNames.has(k)&&ws.getRow(r.rowNumber).getCell(locations[k]).value!=null)continue;
        if(!r.manualReview&&k==='店铺类型'&&x.mappingVersion!==REALTIME&&(!['自营','非自营'].includes(x.shop)||!['success','partial'].includes(r.status)))continue;
        if(!r.manualReview&&k==='价格来源'&&(!x.price||!['success','partial'].includes(r.status)))continue;
        if(values[k]==null)continue;
        // Excel 数字只保证 15 位有效数字，超出时保存原十进制文本。
        if(k==='划线价'&&String(x.price).replace('.','').replace(/^0+|0+$/g,'').length>15)values[k]=String(x.price);
      }
      if(values[k]===undefined)continue;
      const cell=ws.getRow(r.rowNumber).getCell(locations[k]);cell.value=values[k];
      if(k===PRICE_COLUMN)cell.numFmt='@';else if(['划线价','当前价格'].includes(k))cell.numFmt='0.00####';
    }
  }
  for(const n of outputs)if(!usedNames.has(n))ws.getColumn(locations[n]).width=['异常说明','证据路径'].includes(n)?48:20;
  return wb.xlsx.writeBuffer();
}
export function safeFilename(name) {return name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,120);}
