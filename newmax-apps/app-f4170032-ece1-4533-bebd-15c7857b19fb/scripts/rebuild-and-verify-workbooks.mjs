import {readFile,writeFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import {makeTemplate,exportWorkbook,readWorkbook} from '../src/workbook.js';
import {normalizeRaw} from '../src/core.js';

// 仅读取本应用已存任务及API回执；不调用网络或收费连接器，不修改持久任务。
const dataDir=process.argv[2];
if(!dataDir)throw Error('需要应用专属数据目录参数');
const out=new URL('../artifacts/',import.meta.url);
const task=JSON.parse(await readFile(path.join(dataDir,'verification/recovery-task-20261116.json'),'utf8'));
assert.equal(task.id,'JD-20261116073644-3813');
assert.equal(task.rows.length,6);
const specimen=JSON.parse(await readFile(new URL('京东最新连接器_20261116_真实脱敏响应.json',out),'utf8'));
const raw=specimen.attempts[0].reply;
assert.equal(raw.ok,true);assert.equal(raw.data.code,0);
assert.equal(raw.data.data.num_iid,'2919299');
assert.equal(raw.data.data.orginal_price,'22');
assert.equal(Object.hasOwn(raw.data.data,'is_self'),false);
for(const row of task.rows){
  const attempt=[...row.attempts].reverse().find(a=>a.reply?.ok&&!a.uncertain);
  if(!attempt)continue;
  assert.deepEqual(attempt.reply.data,raw.data);
  row.result=normalizeRaw(attempt.reply.data,row.sku);
  row.status=row.result.status;
  row.note=(attempt.reused?'同任务同链接复用原响应；':'')+row.result.note;
}
const sourcePath=path.resolve(dataDir,task.sourcePath);
assert.ok(sourcePath.startsWith(path.resolve(dataDir)+path.sep));
const source=Buffer.from(await readFile(sourcePath,'utf8'),'base64');
assert.equal(readWorkbook(source).matrices[task.sheet].length-1,6);
const targets=[
  {name:'京东查价输入模板.xlsx',bytes:Buffer.from(makeTemplate()),expectedRows:1,expectedSheets:1},
  {name:'京东最新连接器_20261116_真实UI结果.xlsx',bytes:Buffer.from(await exportWorkbook(task,source)),expectedRows:6,expectedSheets:2}
];
const report={checkedAt:new Date().toISOString(),reader:'fs.readFile -> XLSX.read(buffer, {type:buffer}); ExcelJS.xlsx.load(buffer)',runtime:{namespaceRead:typeof XLSX.read,namespaceReadFile:typeof XLSX.readFile},taskId:task.id,files:[]};
for(const target of targets){
  const url=new URL(target.name,out);
  await writeFile(url,target.bytes);
  // 必须从最终落盘路径重新读取，不以生成器内存中的字节替代。
  const disk=await readFile(url);
  const parsed=XLSX.read(disk,{type:'buffer',cellFormula:false});
  const matrix=XLSX.utils.sheet_to_json(parsed.Sheets[task.sheet],{header:1,raw:true,defval:'',blankrows:false});
  const excel=new ExcelJS.Workbook();await excel.xlsx.load(disk);
  const ws=excel.getWorksheet(task.sheet);
  assert.equal(matrix.length-1,target.expectedRows);
  assert.equal(ws.rowCount-1,target.expectedRows);
  assert.equal(parsed.SheetNames.length,target.expectedSheets);
  const head=matrix[0];
  if(target.expectedRows===1){
    assert.equal(head.length,7);assert.equal(head.includes('截图'),false);
    assert.equal(matrix[1][0],'000001');assert.match(matrix[1][1],/非查询结果/);
  }else{
    const cols=Object.fromEntries(head.map((h,i)=>[h,i]));
    assert.equal(cols['截图状态'],undefined);
    for(const i of [1,2]){
      assert.equal(matrix[i][cols['接口原价候选']],22);
      assert.equal(matrix[i][cols['划线价']],'');
      assert.equal(matrix[i][cols['店铺类型']],'待核实');
      assert.equal(matrix[i][0],'000001');
    }
    assert.equal(matrix[3][cols['京东商品ID']],'2919299');
    assert.equal(matrix[6][cols['京东商品ID']],'100123456789012345');
    const csv='﻿'+XLSX.utils.sheet_to_csv(parsed.Sheets[task.sheet]);
    const csvUrl=new URL('京东最新连接器_20261116_结果核验.csv',out);
    await writeFile(csvUrl,csv,'utf8');
    const csvDisk=await readFile(csvUrl,'utf8');
    const csvBook=XLSX.read(csvDisk,{type:'string',raw:true});
    const csvRows=XLSX.utils.sheet_to_json(csvBook.Sheets[csvBook.SheetNames[0]],{header:1,raw:true,blankrows:false});
    assert.equal(csvRows.length-1,6);assert.equal(csvRows[1][cols['接口原价候选']],'22');
    report.csv={name:'京东最新连接器_20261116_结果核验.csv',dataRows:csvRows.length-1,bytes:(await stat(csvUrl)).size};
  }
  report.files.push({name:target.name,bytes:disk.length,sha256:createHash('sha256').update(disk).digest('hex'),worksheets:parsed.SheetNames,dataRows:matrix.length-1,excelJSDataRows:ws.rowCount-1,sampleCode:matrix[1][0],passed:true});
}
report.api={recovered:true,itemId:raw.data.data.num_iid,originalCandidate:raw.data.data.orginal_price,isSelfPresent:false,requestId:raw.requestId,actualCredits:raw.credits,newCalls:0};
await writeFile(new URL('工作簿重建核验_20261116.json',out),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
