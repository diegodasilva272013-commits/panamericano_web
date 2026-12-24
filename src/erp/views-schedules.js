// Mismo editor, sesión y documento de site_content que utiliza /admin.
import { SECTIONS, validate, strip, commitPendingEdit, forgetPendingEdit } from "../admin/sections.js";
import { fetchRemote, withDefaults, saveContent, sb, getSession } from "../admin/api.js";
import { h, toast, confirmBox, hooks } from "../admin/ui.js";
import { pageHead } from "./views-ops.js";
import { todayJ } from "./model.js";
import { runsOn, placeOf } from "../boleteria/model.js";

const keys=["routes","destinations"];
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const normal=d=>strip(withDefaults(structuredClone(d||{})));
const changes=(a,b)=>keys.filter(k=>!equal(a[k],b[k]));
const sectionFor=k=>k==="routes"?"horarios":"destinos";

// Guardar exclusivamente las secciones editadas y solo si la versión de lectura
// sigue vigente. Una edición web simultánea en rutas/destinos se revisa, nunca se pisa.
export function mergeEditedSchedule(base,draft,remote) {
 const next=normal(remote), touched=changes(base,draft);
 const conflicts=touched.filter(k=>!equal(next[k],base[k])&&!equal(next[k],draft[k]));
 return {data:{...remote,...Object.fromEntries(touched.map(k=>[k,draft[k]]))},touched,conflicts};
}

export function protectedScheduleConflicts(before,after,reservations) {
 const old=new Map((before.routes||[]).map(r=>[r.id,r])), rows=new Map((after.routes||[]).map(r=>[r.id,r])), found=new Set();
 for(const x of reservations||[]){
  if(x.status==="cancelada")continue;
  const a=old.get(x.route_id),b=rows.get(x.route_id),day=String(x.trip_date).slice(0,10);
  if(!a||equal(a,b))continue;
  if(!b||!(b.times||[]).includes(x.trip_time)||(b.retired||[]).includes(x.trip_time)||!runsOn(b.days?.[x.trip_time],day)
   ||placeOf(a,x.from_idx)!==placeOf(b,x.from_idx)||placeOf(a,x.to_idx)!==placeOf(b,x.to_idx)){
    found.add(`${a.from} → ${a.to} · ${day} ${x.trip_time}`);
  }
 }
 return [...found];
}
async function futureSeats(){
 const out=[];
 for(let from=0;;from+=500){
   const {data,error}=await sb.from("reservations").select("route_id,trip_date,trip_time,from_idx,to_idx,status").gte("trip_date",todayJ()).neq("status","cancelada").order("id").range(from,from+499);
   if(error)throw Error("No pudimos verificar las reservas existentes. No se publicó nada.");
   out.push(...(data||[]));if(!data||data.length<500)break;
 }
 return out;
}

export function schedules(ctx){
 const root=h("div",{class:"page"}),controls=h("div",{class:"schedule-edit-toolbar"}),body=h("div",{class:"stack"}),status=h("p",{role:"status",class:"hint"});
 let draft=null,base=null,stamp=null,userId=null,active="horarios",busy=false,disposed=false,history=[],pos=-1,remoteChanged=false;
 const originalHooks={...hooks};
 const contentKey=()=>userId?"pm-erp-schedule-draft-"+userId:null;
 const stash=()=>{try{const k=contentKey();if(!k)return;if(!draft||!base||!changes(base,strip(draft)).length)sessionStorage.removeItem(k);else sessionStorage.setItem(k,JSON.stringify({base,draft:strip(draft),stamp}));}catch{}};
 function push(){
  if(!draft)return;
  const now=JSON.stringify(strip(draft));if(history[pos]===now)return;history=history.slice(0,pos+1);history.push(now);if(history.length>60)history.shift();pos=history.length-1;stash();
 }
 function dirty(){push();refreshControls();}
 function move(n){const i=pos+n;if(i<0||i>=history.length)return;pos=i;draft=withDefaults(JSON.parse(history[i]));stash();draw();}
 hooks.flush=push;hooks.pos=()=>pos;hooks.undo=()=>move(-1);hooks.repaint=()=>refreshControls();
 const changed=()=>!!(draft&&base&&changes(base,strip(draft)).length);
 const publish=h("button",{class:"btn btn--primary",type:"button",onclick:publishChanges},"Guardar y publicar en web y boleterías");
 const reload=h("button",{class:"btn btn--ghost",type:"button",onclick:async()=>{if(changed()&&!(await confirmBox("¿Descartar tus cambios sin publicar y cargar la última versión?","Descartar y actualizar","Volver",{focusCancel:true})))return;try{sessionStorage.removeItem(contentKey());}catch{}await load(false);}},"Actualizar desde la base");
 const undo=h("button",{class:"btn btn--ghost btn--sm",type:"button",onclick:()=>move(-1)},"Deshacer");
 function refreshControls(){
   publish.disabled=busy||!changed();
   undo.disabled=busy||pos<=0;
   reload.disabled=busy;
   status.textContent=busy?"Publicando…" : remoteChanged?"Hay cambios nuevos en otra pantalla. Revisá antes de publicar.":changed()?"Cambios sin publicar.":"Misma información que la web y las boleterías.";
 }
 async function openTab(k){if(!commitPendingEdit()){toast("Terminá de corregir la hora antes de cambiar de sección.","err");return;}active=k;draw();}
 function draw(){
  if(disposed||!draft)return;forgetPendingEdit();
  controls.replaceChildren(...["horarios","destinos"].map(k=>h("button",{class:"btn "+(active===k?"btn--primary":"btn--ghost"),type:"button",onclick:()=>openTab(k)},k==="horarios"?"Horarios y recorridos":"Destinos")),reload,undo,publish);
  const section=SECTIONS.find(x=>x.id===active);
  body.replaceChildren(section.render({draft,dirty,rerender:draw,goto:openTab,lastPublished:()=>stamp,published:()=>base,replaceDraft:(d)=>{draft=withDefaults(d);dirty();draw();}}));
  refreshControls();
 }
 async function load(restore=true){
  try{
   const [r,s]=await Promise.all([fetchRemote(),getSession()]);if(disposed)return;
   if(!r?.data||!r.updated_at||!s?.user?.id)throw Error("No se pudo leer la versión de horarios. Volvé a intentar.");
   userId=s.user.id;stamp=r.updated_at;remoteChanged=false;base=normal(r.data);draft=withDefaults(structuredClone(r.data));
   let recovered;try{recovered=restore?JSON.parse(sessionStorage.getItem(contentKey())||"null"):null;}catch{}
   if(recovered?.base&&recovered?.draft&&changes(recovered.base,recovered.draft).length){
     const m=mergeEditedSchedule(recovered.base,recovered.draft,r.data);
     if(!m.conflicts.length){draft=withDefaults(m.data);toast("Recuperé los cambios sin publicar de esta sesión.","ok");}
     else{base=recovered.base;draft=withDefaults(recovered.draft);remoteChanged=true;}
   }
   history=[JSON.stringify(base)];pos=0;push();draw();
  }catch(e){if(!disposed)body.replaceChildren(h("p",{role:"alert"},String(e.message||e)),h("button",{class:"btn",type:"button",onclick:()=>load()},"Reintentar"));}
 }
 async function publishChanges(){
  if(busy||!ctx.can("web.editar")||!commitPendingEdit()){toast("Revisá la edición antes de publicar.","err");return;}
  const edited=strip(draft),errors=validate(draft).filter(e=>["horarios","destinos"].includes(e.sec));
  if(errors.length){toast(errors[0].msg,"err",10000);return;}
  const ids=(edited.routes||[]).map(r=>r.id);if(!ids.length||ids.some(id=>!id)||new Set(ids).size!==ids.length){toast("Faltan servicios válidos o hay un identificador duplicado.","err");return;}
  if(!changed())return;
  if(!(await confirmBox("Los cambios se publicarán para todos los clientes y boleterías. ¿Confirmás?","Publicar","Revisar",{focusCancel:true})))return;
  busy=true;body.inert=true;refreshControls();
  try{
   const latest=await fetchRemote();if(!latest?.updated_at||!latest.data)throw Error("No se pudo leer la versión actual.");
   const merged=mergeEditedSchedule(base,edited,latest.data);
   if(merged.conflicts.length){remoteChanged=true;throw Error("Otra persona cambió "+merged.conflicts.join(" y ")+" en la web o el ERP. Tus cambios siguen como borrador; no sobreescribí nada.");}
   if(merged.touched.includes("routes")){
    if(!ctx.can("reservas.ver"))throw Error("Tu cuenta necesita permiso de reservas para proteger los pasajes ya vendidos.");
    const conflicts=protectedScheduleConflicts(normal(latest.data),normal(merged.data),await futureSeats());
    if(conflicts.length)throw Error("Hay boletos o reservas en salidas que ese cambio dejaría sin servicio: "+conflicts.slice(0,4).join("; ")+". Reprogramalas primero; no se publicó nada.");
   }
   await saveContent(merged.data,userId,latest.updated_at);
   try{sessionStorage.removeItem(contentKey());}catch{}
   await load(false);
   toast("Horarios y destinos publicados en la misma base de la web y todas las boleterías.","ok",7000);
  }catch(e){toast(String(e.message||e),"err",12000);}
  finally{busy=false;body.inert=false;refreshControls();}
 }
 ctx.viewUpdate=async()=>{
  if(disposed||busy||!draft)return;
  try{const r=await fetchRemote();if(!r?.updated_at||r.updated_at===stamp||disposed)return;if(changed()){remoteChanged=true;refreshControls();}else await load(false);}catch{}
 };
 ctx.cleanup(()=>{disposed=true;stash();forgetPendingEdit();for(const k of ["flush","pos","undo","repaint"]){if(k in originalHooks)hooks[k]=originalHooks[k];else delete hooks[k];}});
 root.append(pageHead("Horarios y destinos","Edición compartida con la web. Todos los puntos de venta usan la misma información, sin duplicados."),controls,status,body);
 load();return root;
}
