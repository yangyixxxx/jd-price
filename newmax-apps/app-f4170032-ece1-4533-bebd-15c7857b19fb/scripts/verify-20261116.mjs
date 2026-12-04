import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import ExcelJS from 'exceljs';
const dataDir=process.argv[2];
if(!dataDir)throw Error('需要应用专属数据目录参数');
const artifacts=new URL('../artifacts/',import.meta.url);
const bytes=Buffer.from(await readFile(path.join(dataDir,'verification/20261116-ui-export.base64'),'utf8'),'base64');
const wb=new ExcelJS.Workbook();await wb.xlsx.load(bytes);
const ws=wb.getWorksheet('商品表');const cols={};ws.getRow(1).eachCell((c,i)=>cols[c.text]=i);
assert.equal(ws.rowCount,7);assert.equal(wb.worksheets.length,2);
for(const row of [2,3]){
  assert.equal(ws.getRow(row).getCell(cols['接口原价候选']).value,22);
  assert.equal(ws.getRow(row).getCell(cols['划线价']).value,null);
  assert.equal(ws.getRow(row).getCell(cols['店铺类型']).value,'待核实');
  assert.equal(ws.getRow(row).getCell(1).value,'000001');
}
assert.equal(cols['截图状态'],undefined);
// 本轮任务建立于旧模板，新版导出必须保留源表的旧截图列而不是破坏用户原表。
assert.ok(cols['截图']);
const report=JSON.parse(await readFile(path.join(dataDir,'verification/20261116-ui-report.json'),'utf8'));
assert.equal(report.attempts.filter(x=>!x.reused).length,1);
assert.equal(report.attempts.reduce((n,x)=>n+(x.credits||0),0),110.7);
const response=JSON.parse(await readFile(path.join(dataDir,'verification/20261116-live-response.json'),'utf8'));
const fields=[];function walk(o,p=''){if(!o||typeof o!=='object')return;for(const [k,v]of Object.entries(o)){if(k==='is_self')fields.push(p+k);walk(v,p+k+'.');}}
walk(response.attempts[0].reply.data);
assert.deepEqual(fields,[]);
await writeFile(new URL('京东最新连接器_20261116_真实UI结果.xlsx',artifacts),bytes);
await writeFile(new URL('京东最新连接器_20261116_执行报告.json',artifacts),JSON.stringify(report,null,2));
await writeFile(new URL('京东最新连接器_20261116_真实脱敏响应.json',artifacts),JSON.stringify(response,null,2));
console.log(JSON.stringify({verified:true,bytes:bytes.length,worksheets:wb.worksheets.length,businessRows:ws.rowCount-1,originalCandidates:[22,22],formalPrice:null,shop:'待核实',isSelfPaths:fields,nonReusedCalls:1,actualCredits:110.7,retainedLegacyScreenshotColumn:true,newScreenshotStatus:false},null,2));
