import { runsOn, passAt, passMin, lastIdx, preOf } from "../boleteria/model.js";
const norm=s=>String(s??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase().replace(/\s+/g," ");
export const diagramService=r=>`${r.from} → ${r.to}`;
export const diagramKey=(r,t)=>String(r.id)+"|"+String(t);
export const DIAGRAM_HEADERS=["fecha","servicio","hora","interno","chofer","guarda","observacion"];
export const diagramRows=(routes,day,current=[])=>routes.flatMap(r=>(r.times||[]).filter(t=>!(r.retired||[]).includes(t)&&runsOn(r.days?.[t],day)).map(t=>({r,t,key:diagramKey(r,t),direct:(r.direct||[]).includes(t),existing:current.find(x=>x.route===r.id&&x.time===t)||null}))).sort((a,b)=>a.t.localeCompare(b.t)||diagramService(a.r).localeCompare(diagramService(b.r)));
const normalizeDay=s=>{const x=String(s??"").trim(),iso=/^(\d{4})-(\d{2})-(\d{2})$/.exec(x),local=/^(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})$/.exec(x);if(iso)return x;if(!local)return null;const year=local[3].length===2?"20"+local[3]:local[3];return year+"-"+local[2].padStart(2,"0")+"-"+local[1].padStart(2,"0");};
const normalizeHour=s=>{const m=/^(\d{1,2})[:.,](\d{2})(?::00)?(?:\s*([AP]M))?$/i.exec(String(s??"").trim());if(!m||+m[2]>=60)return null;let h=+m[1];if(m[3]){if(h<1||h>12)return null;h=h%12+(m[3].toUpperCase()==="PM"?12:0);}if(h>=24)return null;return String(h).padStart(2,"0")+":"+m[2];};
export function parseDelimited(raw){
 const s=String(raw).replace(/^\uFEFF/,"");const delim=s.split(/\r?\n/)[0].includes("\t")?"\t":s.split(/\r?\n/)[0].includes(";")?";":",";
 let out=[],row=[],cell="",quoted=false;
 for(let i=0;i<s.length;i++){const c=s[i];if(quoted){if(c==='"'&&s[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}
 else if(c==='"'&&!cell)quoted=true;else if(c===delim){row.push(cell);cell="";}else if(c==="\n"){row.push(cell.replace(/\r$/,""));out.push(row);row=[];cell="";}else cell+=c;}
 if(quoted)throw Error("Hay una comilla sin cerrar en la planilla.");
 if(cell||row.length){row.push(cell.replace(/\r$/,""));out.push(row);} return out.filter(r=>r.some(x=>String(x).trim()));
}
export function importDiagram(matrix,day,rows,coaches){
 const head=(matrix[0]||[]).map(norm),idx=Object.fromEntries(DIAGRAM_HEADERS.map(h=>[h,head.indexOf(h)]));
 if(DIAGRAM_HEADERS.slice(0,4).some(h=>idx[h]<0))throw Error("Faltan columnas: fecha, servicio, hora, interno. Descargá la plantilla.");
 const found=[],issues=[],seen=new Set();
 for(let i=1;i<matrix.length;i++){
  const cell=h=>String(matrix[i][idx[h]]??"").trim(),rawCoach=cell("interno");if(!rawCoach)continue;
  const issue=m=>issues.push(`Fila ${i+1}: ${m}`);
  if(normalizeDay(cell("fecha"))!==day){issue("la fecha no corresponde a "+day);continue;}
  const t=normalizeHour(cell("hora"));const service=norm(cell("servicio"));
  const matches=rows.filter(x=>x.t===t&&(norm(x.r.id)===service||norm(diagramService(x.r))===service));
  if(matches.length!==1){issue("servicio / hora sin coincidencia única: "+cell("servicio")+" "+cell("hora"));continue;}
  const x=matches[0],coach=coaches.find(c=>String(c.number)===rawCoach&&c.validated&&c.active!==false);
  if(!coach){issue("interno no confirmado o mapa sin validar: "+rawCoach);continue;}
  if(seen.has(x.key)){issue("servicio repetido: "+cell("servicio")+" "+t);const old=found.findIndex(f=>f.key===x.key);if(old>=0)found.splice(old,1);continue;}
  seen.add(x.key);
  found.push({key:x.key,coach:rawCoach,driver:cell("chofer"),guard:cell("guarda"),message:cell("observacion")});
 }
 return {found,issues};
}
export function templateDiagram(day,rows){
 const esc=x=>'"'+String(x??"").replaceAll('"','""')+'"';
 return [DIAGRAM_HEADERS,...rows.map(x=>[day,diagramService(x.r),x.t,"","","",""])].map(row=>row.map(esc).join(";")).join("\r\n");
}
const stamp=(date,time)=>Date.parse(date+"T"+time+":00Z");
export function diagramOverlap(rows,day,entries){
 const intervals=[];
 for(const e of entries){
  const x=rows.find(r=>r.key===e.key);if(!x||!e.coach)continue;
  // Fecha real del último punto efectivamente servido; una parada "no entra" no es una llegada faltante.
  let end=null;
  for(let i=lastIdx(x.r);i>0;i--){const off=passMin(x.r,x.t,i);if(off==="no")continue;if(off==null||off<=0)break;end=passAt(x.r,day,x.t,i);break;}
  if(!end)continue;
  let pre=0;for(let i=1;i<=preOf(x.r).length;i++){const off=passMin(x.r,x.t,-i);if(typeof off==="number")pre=Math.min(pre,off);}
  intervals.push({...e,start:stamp(day,x.t)+pre*60000,end:stamp(end.date,end.time)});
 }
 const out=[];
 for(let i=0;i<intervals.length;i++)for(let j=i+1;j<intervals.length;j++){
  const a=intervals[i],b=intervals[j];if(a.coach===b.coach&&a.start<b.end&&b.start<a.end)out.push([a.key,b.key,a.coach]);
 }
 return out;
}
