import {readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {readWorkbook} from '../src/workbook.js';
const dataDir=process.argv[2];
if(!dataDir)throw Error('用法：node scripts/verify-ui-export.mjs <应用数据目录>');
const bytes=Buffer.from(await readFile(join(dataDir,'verification/ui-result.base64'),'utf8'),'base64');
const target=resolve('artifacts/真实UI样例任务_结果待核实.xlsx');
await writeFile(target,bytes);
// 必须从最终实际文件重开，不仅检查生成缓冲区。
const disk=await readFile(target);const parsed=readWorkbook(disk);
assert.deepEqual(parsed.names,['商品表','说明']);assert.equal(parsed.matrices['商品表'].length,7);
const wb=new ExcelJS.Workbook();await wb.xlsx.load(disk);const ws=wb.getWorksheet('商品表');
const cols={};ws.getRow(1).eachCell((c,i)=>cols[c.text]=i);
const cell=(r,name)=>ws.getRow(r).getCell(cols[name]);
assert.equal(cell(2,'睿择编码').value,'000001');assert.equal(cell(3,'睿择编码').value,'000001');
assert.equal(cell(2,'京东商品ID').value,'2919299');assert.equal(cell(7,'京东商品ID').value,'100123456789012345');
assert.equal(cell(2,'店铺名称').value,'京东大药房');assert.equal(cell(3,'店铺名称').value,'京东大药房');
assert.equal(cell(2,'店铺类型').value,'待核实');assert.equal(cell(2,'划线价').value,null);
for(let r=2;r<=7;r++){assert.equal(cell(r,'划线价').value,null);assert.equal(cell(r,'当前价格').value,null);assert.equal(cell(r,'截图状态').value,'未提供');}
assert.equal(cell(2,'处理状态').value,'待复核');assert.equal(cell(3,'处理状态').value,'待复核');
assert.equal(cell(5,'处理状态').value,'失败');assert.equal(cell(6,'处理状态').value,'失败');
const report=JSON.parse(await readFile(join(dataDir,'verification/ui-report.json'),'utf8'));
assert.equal(report.totalRows,6);assert.equal(report.attempts.length,2);assert.equal(report.attempts.filter(a=>!a.reused).length,1);
assert.equal(report.attempts[0].credits,110.7);assert.equal(report.attempts[1].credits,undefined);
await writeFile(resolve('artifacts/真实UI样例任务_执行报告.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({passed:true,file:target,bytes:disk.length,sheets:parsed.names,businessRows:6,queryAttempts:1,reusedRows:1,confirmedCredits:110.7,priceCells:'全部留空：未确认语义，不能冒充划线价'},null,2));
