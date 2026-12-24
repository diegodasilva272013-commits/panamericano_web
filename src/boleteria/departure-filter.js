import {samePlace,freeInMap} from "./model.js";
export const defaultDepartureFilters=()=>({destination:"",time:"",status:"all"});
export const boardTime=d=>d.board?.time||d.time;
export const destinationFor=(d,f)=>f?.destination?d.dests.find(x=>samePlace(x.name,f.destination)):d.dests.at(-1);
export function departureFree(d,info,f){
 const dest=destinationFor(d,f);
 return info?.map&&dest?freeInMap(info.map,info.taken||[],d.idx,dest.idx).length:null;
}
export function filterDepartures(deps,info,filter,past){
 const f=filter||defaultDepartureFilters();
 return deps.filter(d=>{
   if(f.destination&&!destinationFor(d,f))return false;
   if(f.time&&boardTime(d)!==f.time)return false;
   const passed=past(d),i=info.get(d.key),free=departureFree(d,i,f),closed=!!i?.closed||i?.map?.status==="pendiente";
   if(f.status==="past")return passed;
   if(f.status==="future")return !passed;
   if(f.status==="available")return !passed&&!closed&&free>0;
   if(f.status==="unavailable")return !passed&&(closed||free===0);
   return true;
 });
}
