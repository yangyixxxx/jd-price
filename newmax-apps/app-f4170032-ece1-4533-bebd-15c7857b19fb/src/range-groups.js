// 行号以工作表原始行号为准，不按列表位置或筛选后的序号计算。
export function selectBatch(task, planned, groups, count){
  const min=task.headerRow+1,max=task.rows.at(-1)?.rowNumber??min;
  const fail=error=>({rows:[],error});
  if(groups){
    if(!groups.length)return fail('请至少添加一组行号范围');
    for(const [i,[a,b]] of groups.entries()){
      if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b))return fail(`第 ${i+1} 组：请填写两个整数行号`);
      if(a<min||b>max||a>max||b<min)return fail(`第 ${i+1} 组：行号须在 ${min}–${max} 之间`);
      if(a>b)return fail(`第 ${i+1} 组：起始行不能大于结束行`);
    }
  }
  const seen=new Set(task.rows.filter(r=>r.status!=='todo'&&r.status!=='invalid').map(r=>r.sku));
  const rows=planned.filter(r=>{
    if(!r.sku||r.status!=='todo'||seen.has(r.sku))return false;
    if(groups&&!groups.some(([a,b])=>r.rowNumber>=a&&r.rowNumber<=b))return false;
    seen.add(r.sku);return true;
  });
  if(!rows.length)return fail('所选范围内没有可新查的商品');
  if(!groups&&count!==undefined&&(!Number.isSafeInteger(count)||count<1||count>rows.length))return fail(`请输入 1 至 ${rows.length} 的整数`);
  return {rows:groups||count===undefined?rows:rows.slice(0,count),error:''};
}

export function mountRangeGroups(panel,initial,refresh){
  const list=panel.querySelector('[data-group-list]');
  function add(values=[]){
    const row=document.createElement('div');row.dataset.group='';row.className='actions';row.style.cssText='display:flex;flex-wrap:wrap;align-items:end;gap:10px;margin:8px 0';
    row.innerHTML='<strong data-counter></strong><label class="field">起始行<input type="number" step="1" style="width:100px"></label><label class="field">结束行<input type="number" step="1" style="width:100px"></label><button type="button" class="small" data-remove>删除</button>';
    list.append(row);const inputs=row.querySelectorAll('input');inputs.forEach((el,i)=>el.value=values[i]??'');return inputs[0];
  }
  function label(){[...list.children].forEach((row,i)=>{row.querySelector('strong').textContent=`第 ${i+1} 组`;row.querySelector('button').setAttribute('aria-label',`删除第 ${i+1} 组`);});}
  initial.forEach(add);label();
  panel.querySelector('[data-add]').onclick=()=>{const input=add();label();refresh();input.focus();};
  list.onclick=e=>{const btn=e.target.closest('[data-remove]');if(btn){btn.parentElement.remove();label();refresh();panel.querySelector('[data-add]').focus();}};
  list.oninput=refresh;
}
