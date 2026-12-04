import {UPDATE_MODES,UPDATE_FREQUENCIES,plannedRows,validatePlan} from './core.js';
const options=(labels,value)=>Object.entries(labels).map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`).join('');
export function planFields(rule,rows){
  const number=(key,label,max)=>`<label class="field">${label}<input type="number" min="1" max="${max}" step="1" data-plan="${key}" value="${rule[key]===''?'':Number(rule[key])}"></label>`;
  const last=rows.at(-1)?.rowNumber||1;
  return `<section aria-label="更新规则"><h3>更新规则</h3><div class="form-row"><label class="field">更新范围<select data-plan="mode">${options(UPDATE_MODES,rule.mode)}</select></label><label class="field">更新频率<select data-plan="frequency">${options(UPDATE_FREQUENCIES,rule.frequency)}</select></label></div>${rule.mode==='range'?`<div class="form-row">${number('startRow','Excel 起始行（含）',last)}${number('endRow','Excel 结束行（含）',last)}</div>`:rule.mode==='batch'?`<div class="form-row">${number('batchSize','每批可查询行数',5000)}</div>`:''}<p id="scopeSummary" aria-live="polite"></p><small class="muted">行号以原工作表为准，不是 RZ 码或 SKU。频率仅用于应用内到期提醒，不会自动提交查询。</small></section>`;
}
export function draftScope(rows,rule,credits){
  const error=validatePlan(rows,rule);if(error)return {error,text:'',estimate:'—'};
  const current=plannedRows(rows,rule),all=plannedRows(rows,rule,true);
  const count=new Set(current.map(r=>r.normalizedUrl)).size;
  const text=`${rule.mode==='batch'?`共 ${Math.ceil(all.length/rule.batchSize)} 批 · 首批`:'本轮'} ${current.length} 行可查${current.length?`（原表第 ${current[0].rowNumber}–${current.at(-1).rowNumber} 行）`:''} · ${count} 个不同商品链接`;
  return {error:'',text,estimate:typeof credits==='number'?`${(count*credits).toFixed(2)} N币`:'未取得目录价'};
}
