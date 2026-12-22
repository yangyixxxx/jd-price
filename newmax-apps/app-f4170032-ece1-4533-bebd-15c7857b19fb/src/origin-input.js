import {precheck,decimal} from './core.js';
export function checkOriginInput(d){
  const matrix=d.parsed.matrices[d.sheet],headers=matrix[d.headerRow-1]||[];
  const chk=precheck(matrix,d.headerRow,d.mapping,'overwrite');
  if(d.policy!=='skip'||d.mapping.existing<0)return chk;
  const shop=headers.findIndex(x=>String(x).trim()==='店铺类型');
  const self=headers.findIndex(x=>String(x).trim()==='是否自营');
  for(const r of chk.rows){
    const cells=matrix[r.rowNumber-1],type=String(cells[shop]).trim();
    const classified=['旗舰店','非旗舰'].includes(type)&&['自营','非自营'].includes(String(cells[self]).trim());
    if(r.status==='todo'&&decimal(cells[d.mapping.existing])!==null&&(classified||['自营','非自营','京东自营店'].includes(type))){r.status='skipped';r.note='已有划线价及明确店铺类型，保留原表记录';chk.skipped++;}
  }
  chk.queryCount=new Set(chk.rows.filter(r=>r.status==='todo').map(r=>r.normalizedUrl)).size;return chk;
}
