import { h, download, put } from "./kit.js";
import { toast, confirmBox } from "../admin/ui.js";
import { diagramRows, diagramService, diagramKey, importDiagram, parseDelimited, templateDiagram, diagramOverlap } from "./diagram-model.js";
export function dailyDiagram({routes,day,coaches,current,rpc,can,why,onSaved,directOnly}) {
 const rows=diagramRows(routes,day,current),draft=new Map(),result=new Map(),stale=new Set();
 let showAll=!directOnly,working=false,issues=[],serviceFilter="",originFilter="",destFilter="",query="",pendingOnly=false;
 const norm=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
 const actual=()=>rows.filter(x=>(showAll||x.direct||draft.has(x.key))&&(!serviceFilter||x.r.id===serviceFilter)&&(!originFilter||x.r.from===originFilter)&&(!destFilter||x.r.to===destFilter)&&(!pendingOnly||!x.existing?.coach_ok||draft.has(x.key))&&norm(diagramService(x.r)+" "+x.t+" "+(draft.get(x.key)?.coach||x.existing?.coach||"")).includes(norm(query)));
 const coachOf=n=>coaches.find(c=>String(c.number)===String(n)&&c.validated&&c.active!==false);
 const pendingReason=a=>a&&!a.coach&&String(a.message||"").startsWith("Sin coche · ")?String(a.message).slice("Sin coche · ".length):"";
 const state=x=>draft.get(x.key)||{key:x.key,coach:x.existing?.coach||"",driver:x.existing?.driver||"",guard:x.existing?.guard||"",message:pendingReason(x.existing)?"":x.existing?.message||""};
 const edit=(x,k,v)=>{if(working)return;const a={...state(x),[k]:v};draft.set(x.key,a);if(!stale.has(x.key))result.delete(x.key);summary();};
 const title=h("h2",{},"Diagrama diario");
 const status=h("p",{class:"hint",role:"status"});
 const grid=h("div",{class:"diagram-grid"});
 const errors=h("div",{class:"diagram-issues",role:"status"});
 const upload=h("input",{type:"file",accept:".csv,.tsv,.xlsx,.xls","aria-label":"Cargar planilla diaria",disabled:!can});
 const paste=h("textarea",{rows:3,placeholder:"Pegá las columnas de la plantilla desde Excel (fecha, servicio, hora, interno, chofer, guarda, observación).","aria-label":"Pegar planilla diaria"});
 const preview=h("button",{class:"btn btn--ghost",type:"button",disabled:!can,onclick:()=>{try{applyImport(parseDelimited(paste.value));}catch(e){toast(e.message,"err",8000);}}},"Revisar datos pegados");
 const all=h("input",{type:"checkbox",checked:showAll,onchange:e=>{showAll=e.target.checked;draw();}});
 const routeOptions=[...new Map(rows.map(x=>[x.r.id,diagramService(x.r)])).entries()];
 const localities=(key)=>[...new Set(rows.map(x=>x.r[key]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"es"));
 const placeSelect=(key,label,change)=>h("select",{"aria-label":label,onchange:e=>{change(e.target.value);draw();}},h("option",{value:""},"Todas"),...localities(key).map(x=>h("option",{value:x},x)));
 const orig=placeSelect("from","Localidad de salida",v=>originFilter=v),dest=placeSelect("to","Destino",v=>destFilter=v);
 const services=h("select",{"aria-label":"Filtrar recorrido",onchange:e=>{serviceFilter=e.target.value;draw();}},h("option",{value:""},"Todos los recorridos"),...routeOptions.map(([id,name])=>h("option",{value:id},name)));
 const search=h("input",{type:"search",placeholder:"Buscar horario, localidad o interno","aria-label":"Buscar salida",oninput:e=>{query=e.target.value;draw();}});
 const pending=h("input",{type:"checkbox",onchange:e=>{pendingOnly=e.target.checked;draw();}});
 const publish=h("button",{class:"btn btn--primary",type:"button",onclick:save,disabled:true},"Confirmar y publicar asignaciones");
 const discard=h("button",{class:"btn btn--ghost",type:"button",onclick:discardDraft,disabled:true},"Descartar borradores");
 const selected=()=>[...draft.values()].filter(x=>x.coach);
 function summary(){
  const n=selected().length,eligible=selected().filter(x=>!stale.has(x.key)),valid=eligible.filter(x=>coachOf(x.coach)).length;
  status.textContent=`${rows.filter(x=>x.existing?.coach_ok).length} salidas asignadas · ${n} filas nuevas o modificadas para revisar.`;
  publish.disabled=!can||working||eligible.length===0||valid!==eligible.length;
  upload.disabled=!can||working;preview.disabled=!can||working;paste.disabled=!can||working;discard.disabled=!can||working||draft.size===0;
  put(errors,...issues.map(t=>h("p",{class:"warn"},t)));
 }
 function draw(){
  const items=actual().map(x=>{
   const d=state(x),old=x.existing,valid=coachOf(d.coach);
   const lab=`${diagramService(x.r)} · ${x.t}`;
   const statusText=h("span",{},result.get(x.key)|| (draft.has(x.key)?"Pendiente de publicar":old?.coach_ok?"Asignado":old?"Pendiente · sin venta de plazas":"Sin asignar"));
   const rowStatus=h("div",{class:"diagram-row-state"},statusText,pendingReason(old)?h("small",{class:"hint"},"Motivo: "+pendingReason(old)):null,
    stale.has(x.key)?h("button",{class:"btn btn--ghost btn--sm",type:"button",disabled:working,onclick:()=>refreshRow(x)},"Actualizar esta fila"):null,
    can&&old?.id&&(old.coach||old.driver||old.guard)&&!stale.has(x.key)?h("button",{class:"btn btn--ghost btn--sm",type:"button",disabled:working||draft.has(x.key),onclick:()=>unassignRow(x)},"Dejar pendiente"):null);
   const mark=(key,v)=>{edit(x,key,v);if(!stale.has(x.key))statusText.textContent="Pendiente de publicar";rowStatus.querySelectorAll("button").forEach(b=>{if(b.textContent==="Dejar pendiente")b.disabled=true;});};
   const select=h("select",{"aria-label":"Interno "+lab,disabled:!can||working},h("option",{value:""},"Elegí interno"),...coaches.filter(c=>c.validated&&c.active!==false).map(c=>h("option",{value:c.number,selected:String(c.number)===d.coach},`${c.number} · ${c.capacity} plazas · ${c.floors} piso(s)`)));
   if(d.coach&&!valid)select.append(h("option",{value:d.coach,selected:true,disabled:true},d.coach+" · sin mapa validado"));
   const cap=h("small",{class:"hint"},valid?`${valid.capacity} plazas · ${valid.floors} piso(s)`:d.coach?"Sin mapa confirmado":"Sin coche asignado");
   select.addEventListener("change",()=>{mark("coach",select.value);const c=coachOf(select.value);cap.textContent=c?`${c.capacity} plazas · ${c.floors} piso(s)`:"Sin coche asignado";});
   const inp=(key,label,max)=>h("input",{value:d[key],maxlength:max,placeholder:label,"aria-label":label+" "+lab,disabled:!can||working,oninput:e=>mark(key,e.target.value)});
   return h("article",{class:"diagram-row"},h("div",{class:"diagram-trip"},h("strong",{},x.t),h("span",{},diagramService(x.r)),h("small",{},x.direct?"Venta directa":"Servicio no directo"),old?.conflicts_open?h("small",{class:"warn"},"Conflicto pendiente"):null),h("label",{class:"diagram-field"},h("span",{},"Interno"),select,cap),h("label",{class:"diagram-field"},h("span",{},"Chofer"),inp("driver","Chofer",80)),h("label",{class:"diagram-field"},h("span",{},"Guarda"),inp("guard","Guarda",80)),h("label",{class:"diagram-field"},h("span",{},"Observación"),inp("message","Observación",2000)),rowStatus);
  });
  put(grid,...items);summary();
 }
 function applyImport(matrix){
  if(working){toast("Esperá que termine la publicación.","err");return;}
  const parsed=importDiagram(matrix,day,rows,coaches);issues=parsed.issues;
  for(const x of parsed.found){draft.set(x.key,x);if(!stale.has(x.key))result.delete(x.key);}
  draw();toast(`${parsed.found.length} filas preparadas para revisar. No se guardó nada todavía.`,"ok",6000);
 }
 upload.addEventListener("change",async()=>{
  const file=upload.files?.[0];if(!file)return; if(file.size>5*1024*1024){toast("La planilla supera 5 MB.","err");upload.value="";return;}
  try{let matrix;if(/\.xlsx?$/i.test(file.name)){const XLSX=await import("xlsx");const book=XLSX.read(await file.arrayBuffer(),{type:"array",cellDates:false});matrix=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,raw:false,defval:""});}else matrix=parseDelimited(await file.text());applyImport(matrix);}catch(e){toast(e.message,"err",8000);}finally{upload.value="";}
 });
 const same=(a,d)=>a&&String(a.coach||"")===d.coach&&(a.driver||"")===d.driver&&(a.guard||"")===d.guard&&(a.message||"")===d.message;
 const versionError=e=>/^VERSION:/.test(String(e?.message||e));
 function markStale(x){stale.add(x.key);result.set(x.key,"Cambió en otra sesión · revisá la versión actual.");}
 async function discardDraft(){
  if(working||!can||!draft.size)return;
  working=true;draw();let yes=false;
  try{
   yes=await confirmBox("¿Descartar los borradores que todavía no se publicaron? Las asignaciones guardadas no cambian.","Descartar borradores","Volver",{focusCancel:true});
   if(yes){draft.clear();stale.clear();result.clear();issues=[];}
  }finally{working=false;draw();if(yes)onSaved?.(true);}
 }
 async function unassignRow(x){
  if(working||!can||draft.has(x.key)||stale.has(x.key)||!x.existing?.id)return;
  working=true;draw();let updated=false;
  try{
   const reason=h("textarea",{rows:3,maxlength:300,"aria-label":"Motivo para dejar pendiente",placeholder:"Ej. mantenimiento o cambio de horario"});
   const body=h("div",{},h("h3",{},"Dejar la salida pendiente"),h("p",{},"Se quitará el coche y personal de esta salida. Si hay boletos, reservas o bloqueos vigentes, no se cambiará nada. Mientras quede pendiente no se venderán plazas."),h("label",{class:"field"},h("span",{},"Motivo"),reason));
   if(!(await confirmBox(body,"Dejar pendiente","Volver",{focusCancel:true})))return;
   const motivo=reason.value.trim();
   if(motivo.length<3||motivo.length>300){toast("Indicá un motivo de entre 3 y 300 caracteres.","err");return;}
   const r=await rpc("trip_unassign_checked",{p_route:x.r.id,p_date:day,p_time:x.t,p_expected:x.existing.id,p_reason:motivo});
   if(!r?.assignment?.id||r.assignment.coach||r.assignment.coach_ok||r.map?.status!=="pendiente"||r.map?.seats?.length!==0)throw Error("Verificá la asignación: respuesta incompleta.");
   x.existing=r.assignment;updated=true;result.set(x.key,"Pendiente · sin venta de plazas");toast("Salida pendiente: no se venden plazas hasta asignar coche.","ok",6000);
  }catch(e){if(versionError(e))markStale(x);else toast(why(e),"err",8000);}
  finally{working=false;draw();if(updated&&draft.size===0)onSaved?.(true);}
 }
 async function refreshRow(x){
  if(working||!can||!stale.has(x.key))return;
  working=true;draw();let refreshed=false;
  try{
   const yes=await confirmBox("Esta salida cambió. ¿Descartar sólo tu borrador de esta fila y ver lo que quedó guardado? Las otras filas no se tocarán.","Actualizar esta fila","Volver",{focusCancel:true});
   if(!yes)return;
   const live=await rpc("trip_assignments_list",{p_from:day,p_to:day,p_all:false});
   if(!Array.isArray(live))throw Error("No se pudo verificar la diagramación actual.");
   x.existing=live.find(z=>z.route===x.r.id&&z.time===x.t)||null;
   draft.delete(x.key);stale.delete(x.key);result.set(x.key,x.existing?.coach_ok?"Asignación actualizada · revisá los datos":"Actualizado · sin coche asignado");refreshed=true;
  }catch(e){toast(why(e),"err",8000);}
  finally{working=false;draw();if(refreshed&&draft.size===0)onSaved?.(true);}
 }
 async function save(){
  if(working||!can)return;const batch=selected().filter(d=>!stale.has(d.key));if(!batch.length)return;
  const effective=rows.map(x=>!stale.has(x.key)&&draft.get(x.key)||{key:x.key,coach:x.existing?.coach||""});
  const conflicts=diagramOverlap(rows,day,effective).filter(pair=>batch.some(x=>pair.slice(0,2).includes(x.key)));
  if(conflicts.length){issues=conflicts.map(([a,b,c])=>`Interno ${c}: horarios superpuestos ${a.replace("|"," · ")} y ${b.replace("|"," · ")}. Corregí antes de publicar.`);summary();return;}
  working=true;draw();let ok=0,confirmed=false;
  try{
   confirmed=await confirmBox(`Publicar ${batch.length} asignaciones del ${day} para todas las boleterías. No se cambiarán horarios, ventas ni asientos ocupados. Si el coche no admite un asiento vendido, esa fila se rechazará.`,"Publicar","Volver",{focusCancel:true});if(!confirmed)return;
   const live=await rpc("trip_assignments_list",{p_from:day,p_to:day,p_all:false});
   if(!Array.isArray(live))throw Error("No se pudo verificar la diagramación actual.");
   for(const d of batch){
    const x=rows.find(r=>r.key===d.key),current=live.find(z=>z.route===x.r.id&&z.time===x.t)||null;
    if(same(current,d)&&current.coach_ok&&!current.conflicts_open){x.existing=current;result.set(d.key,"Ya publicado · sin duplicar");draft.delete(d.key);ok++;continue;}
    if((current?.id||null)!==(x.existing?.id||null)){markStale(x);continue;}
    if(current?.conflicts_open){result.set(d.key,"Conflicto abierto · resolver desde el detalle");continue;}
    try{
      const r=await rpc("trip_assign_checked",{p_route:x.r.id,p_date:day,p_time:x.t,p_coach:d.coach,p_driver:d.driver,p_guard:d.guard,p_message:d.message,p_expected:x.existing?.id||null});
      if(!r?.assignment?.id||String(r.assignment.coach)!==d.coach||!r.assignment.coach_ok||r.assignment.conflicts_open){result.set(d.key,"Verificar asignación: respuesta incompleta");continue;}
      x.existing=r.assignment;result.set(d.key,`Publicado · ${r.assignment.capacity||coachOf(d.coach).capacity} plazas`);draft.delete(d.key);ok++;
    }catch(e){if(versionError(e))markStale(x);else result.set(d.key,"No publicado: "+why(e));}
   }
   toast(`${ok}/${batch.length} filas confirmadas. ${batch.length-ok? "Revisá las restantes.":"Todas publicadas."}`,ok===batch.length?"ok":"err",8000);
  }catch(e){toast(why(e),"err",8000);}
  finally{working=false;draw();if(confirmed)onSaved?.(ok===batch.length&&draft.size===0);}
 }
 draw();
 return {el:h("section",{class:"diagram-daily vstack"},title,h("p",{},"Elegí el interno para cada salida. La capacidad sale del catálogo, no de un número fijo. Los horarios de paso se comparten desde el servicio de origen."),h("div",{class:"diagram-toolbar"},h("button",{class:"btn btn--ghost",type:"button",onclick:()=>download("diagrama-"+day+".csv",templateDiagram(day,rows))},"Descargar plantilla"),can?h("label",{class:"diagram-file"},"Importar CSV / Excel",upload):null,h("label",{class:"check"},all,"Mostrar también servicios no directos")),h("div",{class:"diagram-filter"},h("label",{},h("span",{},"Sale desde"),orig),h("label",{},h("span",{},"Hacia"),dest),h("label",{},h("span",{},"Recorrido exacto"),services),h("label",{},h("span",{},"Buscar"),search),h("label",{class:"check"},pending,"Solo sin asignar")),can?h("details",{},h("summary",{},"Pegar planilla desde Excel"),paste,preview):null,status,errors,grid,can?h("div",{class:"diagram-toolbar"},publish,discard):null),hasDraft:()=>draft.size>0||working,isWorking:()=>working};
}
