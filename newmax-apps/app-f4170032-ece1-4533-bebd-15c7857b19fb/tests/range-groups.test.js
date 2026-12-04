import test from 'node:test';
import assert from 'node:assert/strict';
import {selectBatch} from '../src/range-groups.js';
const make=()=>({headerRow:1,rows:Array.from({length:90},(_,i)=>({rowNumber:i+2,sku:String(i+100),status:'todo'}))});
test('三段闭区间保留间隙，重叠不重复',()=>{const t=make();const rows=selectBatch(t,t.rows,[[10,30],[32,45],[46,80],[11,19]]).rows;assert.equal(rows.length,70);assert.equal(rows[0].rowNumber,10);assert.equal(rows.at(-1).rowNumber,80);assert.ok(!rows.some(r=>r.rowNumber===31));});
test('先选范围再去重，剔除已查和结果未知 SKU，遵守原任务范围',()=>{const t=make();t.rows[8].sku=t.rows[0].sku;t.rows[2].status='unknown';t.rows[9].sku=t.rows[2].sku;t.rows[10].status='success';t.rows[12].sku=t.rows[8].sku;assert.deepEqual(selectBatch(t,t.rows.slice(0,13),[[10,20]]).rows.map(r=>r.rowNumber),[10,13]);});
test('拒绝空组、非整数、倒序、表头和超界；保留数量选择',()=>{const t=make();for(const bad of [[],[[2,1]],[[8,7]],[[2,92]],[[NaN,10]],[[2.5,8]]])assert.ok(selectBatch(t,t.rows,bad).error);assert.equal(selectBatch(t,t.rows,null,3).rows.length,3);});
