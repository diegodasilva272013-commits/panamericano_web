// Vista exclusiva, sin catálogo ni reportes, para el diagramador desde el celular.
import { h, put } from "./kit.js";
import { sb } from "./api.js";
import { todayJ, addDays } from "./model.js";
import { dailyDiagram } from "./daily-diagram.js";
import { confirmBox, toast, plainErr } from "../admin/ui.js";
import { pageHead } from "./views-ops.js";
export function diagramador(ctx){
 const root=h("div",{class:"page diagramador-mobile"}),body=h("div",{class:"vstack"});
 let day=addDays(todayJ(),1),daily=null,sequence=0,disposed=false;
 const date=h("input",{type:"date",value:day,"aria-label":"Fecha del diagrama",onchange:e=>change(e.target.value)});
 async function rpc(fn,args={}){const {data,error}=await sb.rpc(fn,args);if(error)throw Error(error.message);return data;}
 async function change(value){if(!value||value===day){date.value=day;return;}if(daily?.isWorking()){date.value=day;toast("Esperá que termine la publicación.","err");return;}if(daily?.hasDraft()&&!(await confirmBox("Hay cambios sin publicar. ¿Cambiar fecha y descartar el borrador?","Cambiar fecha","Volver",{focusCancel:true}))){date.value=day;return;}day=value;date.value=day;await load();}
 async function load(){
  const id=++sequence;put(body,h("p",{class:"hint"},"Cargando salidas e internos…"));daily=null;
  try{
   const [coaches,current]=await Promise.all([rpc("coach_list"),rpc("trip_assignments_list",{p_from:day,p_to:day,p_all:false})]);
   if(disposed||id!==sequence)return;
   const data=ctx.data().content;
   const why=e=>{const m=String(e?.message||e||"");return /^[A-Z_]+:/.test(m)?m.replace(/^[A-Z_]+:/,"").trim():plainErr(e);};
   daily=dailyDiagram({routes:data.routes||[],day,coaches,current,rpc,can:ctx.can("servicios.diagrama"),why,directOnly:!!data.booking?.directOnly,onSaved:all=>{if(all&&!disposed)load();}});
   put(body,daily.el);
  }catch(e){if(!disposed&&id===sequence)put(body,h("p",{role:"alert"},plainErr(e)),h("button",{class:"btn",type:"button",onclick:load},"Reintentar"));}
 }
 ctx.viewUpdate=()=>{};ctx.cleanup(()=>{disposed=true;sequence++;});
 root.append(pageHead("Diagramador","Completá los coches y el personal del día desde el celular."),h("div",{class:"diagram-toolbar diagramador-date"},h("button",{class:"btn btn--ghost",type:"button",onclick:()=>change(todayJ())},"Hoy"),h("button",{class:"btn btn--ghost",type:"button",onclick:()=>change(addDays(todayJ(),1))},"Mañana"),date),body);
 load();return root;
}
