import test from 'node:test';
import assert from 'node:assert/strict';
import {batchList} from '../src/batch-preview.js';
import {selectBatch} from '../src/range-groups.js';
const make=n=>Array.from({length:n},(_,i)=>({rowNumber:i+2,sku:String(i+1),status:'todo'}));

test('五千条按五十条核对，跨页选择仍按整单原序返回',()=>{
  const rows=make(5000),list=batchList(rows,5000);
  assert.equal(list.page(rows,0).visible.length,50);
  const last=list.page(rows,99);assert.equal(last.pages,100);assert.equal(last.visible.at(-1),rows.at(-1));
  list.toggle(rows[0],false);list.toggle(rows[4999],false);
  assert.deepEqual(list.rows(),rows.slice(1,-1));
  list.selectAll(false);assert.equal(list.rows().length,0);
  list.toggle(rows[100],true);list.toggle(rows[1],true);assert.deepEqual(list.rows(),[rows[1],rows[100]]);
  list.selectAll(true);assert.deepEqual(list.rows(),rows);
});
test('较低的宿主上限限制默认勾选，不限制翻页查看或替换选择',()=>{
  const rows=make(105),list=batchList(rows,80);assert.equal(list.rows().length,80);
  list.toggle(rows[0],false);list.toggle(rows[104],true);assert.equal(list.rows().at(-1),rows[104]);
  assert.equal(list.page(list.rows(),1).visible.length,30);
  list.selectAll(true);assert.deepEqual(list.rows(),rows.slice(0,80));
});
test('全部待查仅包含计划内去重商品，排除失败和未知提交的同款',()=>{
  const rows=make(106);rows[1].status='failed';rows[2].status='unknown';rows[3].sku='2';rows[4].sku='3';rows[5].sku='7';
  const result=selectBatch({rows,headerRow:1},rows.slice(1),null);
  assert.deepEqual(result.rows,[rows[5],...rows.slice(7)]);
});
