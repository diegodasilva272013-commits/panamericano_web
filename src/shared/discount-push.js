const VAPID=/^[A-Za-z0-9_-]{87}$/;
export function vapidBytes(s){
  if(typeof s!=="string"||!VAPID.test(s))throw new Error("invalid public key");
  const raw=atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=");
  const out=Uint8Array.from(raw,c=>c.charCodeAt(0));
  if(out.length!==65||out[0]!==4)throw new Error("invalid public key");
  return out;
}
const bounded=(p,ms=8000)=>new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error("timeout")),ms);Promise.resolve(p).then(v=>{clearTimeout(t);resolve(v);},e=>{clearTimeout(t);reject(e);});});
const equal=(a,b)=>a&&a.byteLength===b.byteLength&&new Uint8Array(a).every((x,i)=>x===b[i]);
export function createDiscountPush({rpc,onState=()=>{},sw=globalThis.navigator?.serviceWorker,notification=globalThis.Notification,pushSupported=!!globalThis.PushManager,baseURL=globalThis.location?.origin,standalone=globalThis.navigator?.standalone||globalThis.matchMedia?.("(display-mode: standalone)")?.matches}) {
  let cfg=null,active=false,stopped=false,busy=false,epoch=0;
  const supported=!!sw&&!!notification&&pushSupported;
  const state=(kind)=>{if(!stopped)onState({kind,active,busy});};
  async function existing(){return (await sw.getRegistration("/erp"))?.pushManager?.getSubscription();}
  async function refresh(){
    if(stopped||busy)return;
    const ticket=++epoch;
    if(!supported){active=false;state(standalone?"unsupported":"install");return;}
    try{
      const c=await bounded(rpc("bol_push_config",{}));
      if(stopped||ticket!==epoch)return;
      cfg=c?.enabled&&VAPID.test(c.public_key||"")?c:null;
      if(!cfg){active=false;state("disabled");return;}
      const sub=await bounded(existing());
      const ok=sub?await bounded(rpc("bol_push_status",{p_endpoint:sub.endpoint})):false;
      if(stopped||ticket!==epoch)return;
      active=notification.permission==="granted"&&ok===true;
      state(notification.permission==="denied"?"denied":active?"active":"ready");
    }catch{if(!stopped&&ticket===epoch){cfg=null;active=false;state("unavailable");}}
  }
  async function activate(){
    if(stopped||busy||!supported||!cfg)return;
    busy=true;const ticket=++epoch;state("working");let sub,newSub=false,finalKind="ready";
    try{
      // Debe iniciarse directamente en el toque del usuario, especialmente en iPhone.
      if(await notification.requestPermission()!=="granted"){active=false;finalKind="denied";return;}
      if(stopped||ticket!==epoch)return;
      const reg=await bounded(sw.register("/sw-gestion-notificaciones.js",{scope:"/erp"}));
      const ready=reg.active?reg:await bounded(sw.ready);
      if(ready.scope!==new URL("/erp",baseURL).href||!ready.pushManager)throw new Error("scope");
      if(stopped||ticket!==epoch)return;
      const key=vapidBytes(cfg.public_key);
      sub=await bounded(ready.pushManager.getSubscription());
      if(sub&&!equal(sub.options?.applicationServerKey,key)){
        if(!await bounded(sub.unsubscribe()))throw new Error("old subscription");
        sub=null;
      }
      if(!sub){sub=await bounded(ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key}));newSub=true;}
      if(stopped||ticket!==epoch){if(newSub)await bounded(sub.unsubscribe()).catch(()=>{});return;}
      const j=sub.toJSON();
      const result=await bounded(rpc("bol_push_register",{p_endpoint:j.endpoint,p_p256dh:j.keys?.p256dh,p_auth_key:j.keys?.auth}));
      if(result?.active!==true)throw new Error("registration");
      if(stopped||ticket!==epoch)return;active=true;finalKind="active";
    }catch{
      if(newSub&&sub)await bounded(sub.unsubscribe(),3000).catch(()=>{});
      active=false;finalKind="unavailable";
    }finally{if(ticket===epoch){busy=false;if(!stopped)state(finalKind);}}
  }
  async function revoke(){
    if(!supported)return true;
    ++epoch;busy=true;state("working");
    let remote=false,local=false;
    try{
      const sub=await bounded(existing(),3000);
      if(!sub){active=false;return true;}
      try{remote=await bounded(rpc("bol_push_unregister",{p_endpoint:sub.endpoint}),3000)===true;}catch{}
      try{local=await bounded(sub.unsubscribe(),3000)===true;}catch{}
      if(remote||local){active=false;return true;}
      return false;
    }catch{return false;}
    finally{busy=false;state(active?"active":cfg?"ready":"disabled");}
  }
  refresh();
  return {refresh,activate,revoke,isActive:()=>active,stop(){stopped=true;++epoch;}};
}
