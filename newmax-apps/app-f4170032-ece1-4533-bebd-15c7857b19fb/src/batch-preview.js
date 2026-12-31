// 分页只影响显示，勾选使用行对象，按原表顺序生成完整清单。
const pageSize=50;
export function batchList(retries,limit){
  const defaults=retries.slice(0,limit);
  const selected=new Set(defaults);
  return {
    toggle(row,on){if(on)selected.add(row);else selected.delete(row);},
    selectAll(on){selected.clear();if(on)defaults.forEach(row=>selected.add(row));},
    checked:row=>selected.has(row),
    rows:()=>retries.filter(row=>selected.has(row)),
    page(rows,index){
      const pages=Math.max(1,Math.ceil(rows.length/pageSize));
      const current=Math.max(0,Math.min(index,pages-1)),start=current*pageSize;
      return {current,pages,start,visible:rows.slice(start,start+pageSize)};
    }
  };
}

export function mountBatchList(panel,retries,limit,esc,onChange){
  const list=batchList(retries,limit);
  const boxStyle='width:16px;height:16px;accent-color:#176a53';
  panel.innerHTML=`<div class="table-scroll" style="max-height:clamp(145px,calc(85vh - 455px),36vh)"></div>
    <div class="pagination" hidden><span aria-live="polite"></span><div class="actions"><button type="button" class="small" data-back>上一页</button><button type="button" class="small" data-more>下一页</button></div></div>`;
  const table=panel.firstElementChild,bar=panel.lastElementChild;
  const prev=bar.querySelector('[data-back]'),next=bar.querySelector('[data-more]');
  let rows=[],page=0,editable=false;
  function sync(){
    const all=table.querySelector('#retryAll');if(!all)return;
    const n=list.rows().length;
    all.checked=n>0&&n===rows.length;
    all.indeterminate=n>0&&!all.checked;
  }
  function render(index){
    const {current,pages,start,visible}=list.page(rows,index);page=current;
    const label=rows.length<=limit?'全选所有页或清空':`选择前 ${limit} 条或清空`;
    table.id=editable?'retryItems':'batchItems';
    table.innerHTML=rows.length?`<table class="preview-table"><thead><tr>${editable?`<th><input type="checkbox" id="retryAll" aria-label="${label}" title="${label}" style="${boxStyle}"></th>`:''}<th>原始行</th><th>商品</th><th>SKU</th></tr></thead><tbody>${visible.map((r,i)=>`<tr>${editable?`<td><input type="checkbox" data-retry="${esc(r.id)}" data-index="${start+i}" aria-label="重采第 ${r.rowNumber} 行" ${list.checked(r)?'checked':''} style="${boxStyle}"></td>`:''}<td>${r.rowNumber}</td><td>${esc(r.name)}</td><td>${esc(r.sku)}</td></tr>`).join('')}</tbody></table>`:'';
    sync();table.scrollTop=0;
    bar.hidden=pages===1;bar.style.display=pages===1?'none':'flex';
    bar.firstElementChild.textContent=`第 ${start+1}–${start+visible.length} 条 / 共 ${rows.length} 条`;
    prev.disabled=!page;next.disabled=page===pages-1;
  }
  prev.onclick=()=>render(page-1);next.onclick=()=>render(page+1);
  table.onchange=({target})=>{
    if(!editable||target.disabled)return;
    if(target.id==='retryAll'){
      list.selectAll(target.checked);
      for(const box of table.querySelectorAll('[data-retry]'))box.checked=list.checked(rows[box.dataset.index]);
    }else if(target.hasAttribute('data-retry'))list.toggle(rows[target.dataset.index],target.checked);
    sync();onChange();
  };
  return {selected:list.rows,show(items,retry=false){editable=retry;rows=retry?retries:items;render(0);}};
}
