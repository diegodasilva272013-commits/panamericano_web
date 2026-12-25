import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
import * as webPush from "web-push";
import {validPushEndpoint,dispatchDiscounts,pushResult} from "../api/_lib/discount-push.js";
import {createDiscountPush,vapidBytes} from "../src/shared/discount-push.js";
const wait=()=>new Promise(r=>setTimeout(r,0));
const id=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const body={ts:Math.floor(Date.now()/1000),nonce:id(9),signature:"a".repeat(64)};
const vapid=webPush.generateVAPIDKeys();
const endpoint="https://fcm.googleapis.com/fcm/send/qa-fake";
const ec=crypto.createECDH("prime256v1");ec.generateKeys();
const keys={p256dh:ec.getPublicKey().toString("base64url"),auth:crypto.randomBytes(16).toString("base64url")};

test("strict allowlist and no arbitrary URLs",()=>{
 for(const v of [endpoint,"https://web.push.apple.com/qa","https://updates.push.services.mozilla.com/wpush/v2/qa","https://wns2-par02p.notify.windows.com/w/?token=qa"])assert(validPushEndpoint(v),v);
 for(const v of ["http://fcm.googleapis.com/qa","https://fcm.googleapis.com.evil.test/qa","https://fcm.googleapis.com@evil.test/qa","https://evil.test/qa","https://127.0.0.1/qa","https://fcm.googleapis.com:443/qa","https://fcm.googleapis.com/qa#frag","https://fcm.googleapis.com/qa\\evil"])assert(!validPushEndpoint(v),v);
});
test("signature and stale body never invoke job RPC",async()=>{
 let calls=0;
 for(const b of [{...body,ts:body.ts-121},{...body,nonce:"not-uuid"},{...body,signature:"x"}]){
  const out=await dispatchDiscounts({body:b,rpc:async()=>{calls++},send:async()=>assert.fail()});
  assert.equal(out.status,403);
 }
 assert.equal(calls,0);
 const denied=await dispatchDiscounts({body,rpc:async()=>{throw Error("secret")},send:async()=>assert.fail()});
 assert.deepEqual(denied,{status:403,json:{error:"no_autorizado"}});
});
test("worker checks each job, sends only encrypted generic data, records result",async()=>{
 const jobs=[1,2,3,4].map(n=>({id:id(n),request_id:id(n+10),lease:id(99)}));
 const finished=[],sent=[];
 const out=await dispatchDiscounts({body,rpc:async(fn,args)=>{
  if(fn==="bol_push_claim")return {jobs,public_key:vapid.publicKey,private_key:vapid.privateKey};
  const job=jobs.find(j=>j.id===args.p_delivery);
  if(fn==="bol_push_authorize"){
   if(job.id===id(2))return null;
   return {endpoint:job.id===id(3)?"https://evil.test/qa":endpoint,keys,request_id:job.request_id};
  }
  if(fn==="bol_push_finish"){finished.push([job.id,args.p_result]);return true;}
 },send:async(sub,payload,opts)=>{
  sent.push(JSON.parse(payload));assert.equal(sub.endpoint,endpoint);
  assert.equal(opts.TTL,60);assert.equal(opts.timeout,5000);
  const details=webPush.generateRequestDetails(sub,payload,opts);
  assert.equal(details.endpoint,endpoint);assert.equal(details.headers.TTL,60);
  assert.notEqual(details.body.toString(),payload);assert(!details.body.includes(Buffer.from("discount-pending")));
  if(JSON.parse(payload).id===id(14))throw {statusCode:410};
 }});
 assert.equal(sent.length,2);assert(sent.every(x=>Object.keys(x).sort().join(",")==="id,type"&&x.type==="discount-pending"));
 assert.deepEqual(out,{status:200,json:{sent:1,skipped:2,retry:0,failed:1}});
 assert.deepEqual(finished.sort(),[[id(1),"sent"],[id(3),"failed"],[id(4),"gone"]]);
 assert.equal(pushResult({statusCode:429}),"retry");assert.equal(pushResult({statusCode:503}),"retry");assert.equal(pushResult({statusCode:403}),"failed");
});
test("service worker generic push and fixed authenticated route",async()=>{
 const handlers={},shown=[],opened=[];
 const self={addEventListener:(n,f)=>handlers[n]=f,location:{origin:"https://panamericanoweb.vercel.app"},
  registration:{showNotification:async(...a)=>shown.push(a)},clients:{matchAll:async()=>[],openWindow:async u=>opened.push(u)}};
 vm.runInNewContext(readFileSync(new URL("../public/sw-gestion-notificaciones.js",import.meta.url),"utf8"),{self,URL});
 let tasks=[];const waitUntil=v=>tasks.push(v);
 handlers.push({data:{json:()=>({type:"discount-pending",id:id(1),name:"Private",branch:"QA",price:100})},waitUntil});
 await Promise.all(tasks);assert.equal(shown[0][1].body,"Hay una solicitud para revisar en Gestión.");assert.equal(shown[0][1].tag,"pan-discount-"+id(1));assert(!JSON.stringify(shown).includes("Private"));
 handlers.push({data:{json:()=>({type:"other",id:id(1)})},waitUntil});assert.equal(shown.length,1);
 tasks=[];handlers.notificationclick({notification:{close(){},data:{url:"https://evil.test"}},waitUntil});await Promise.all(tasks);
 assert.deepEqual(opened,["https://panamericanoweb.vercel.app/erp#/descuentos"]);
});
function env({enabled=true,deny=false,failRegister=false}={}){
 let permission="default",existing=null,registered=false,prompts=0,unsubs=0,states=[],calls=[];
 const notification={get permission(){return permission;},requestPermission:()=>{prompts++;permission=deny?"denied":"granted";return Promise.resolve(permission);}};
 const pushManager={getSubscription:async()=>existing,subscribe:async({applicationServerKey})=>{
  existing={endpoint,options:{applicationServerKey:applicationServerKey.buffer},toJSON:()=>({endpoint,keys}),unsubscribe:async()=>{unsubs++;existing=null;return true;}};return existing;
 }};
 const reg={scope:"https://panamericanoweb.vercel.app/erp",active:{},pushManager};
 const sw={getRegistration:async()=>reg,register:async()=>reg,ready:Promise.resolve(reg)};
 const rpc=async(fn)=>{calls.push(fn);if(fn==="bol_push_config")return {enabled,public_key:vapid.publicKey};
  if(fn==="bol_push_register"){if(failRegister)throw Error();registered=true;return {active:true};}
  if(fn==="bol_push_status")return registered;
  if(fn==="bol_push_unregister"){registered=false;return true;}}
 const create=()=>createDiscountPush({rpc,onState:s=>states.push(s.kind),notification,sw,pushSupported:true,baseURL:"https://panamericanoweb.vercel.app",standalone:true});
 return {create,states,calls,get prompts(){return prompts},get unsubs(){return unsubs},get registered(){return registered}};
}
test("explicit opt-in, persistence, logout unregister and unsubscribe",async()=>{
 const e=env(),p=e.create();await wait();assert.equal(e.prompts,0);assert.equal(e.states.at(-1),"ready");
 await p.activate();assert.equal(e.prompts,1);assert(p.isActive());assert(e.registered);p.stop();
 const reopened=e.create();await wait();assert(reopened.isActive());assert.equal(e.prompts,1);
 assert.equal(await reopened.revoke(),true);assert(!e.registered);assert.equal(e.unsubs,1);
 reopened.stop();assert.equal(vapidBytes(vapid.publicKey).length,65);
});
test("disabled, permission denied and failed registration never claim success",async()=>{
 const d=env({enabled:false}),p=d.create();await wait();await p.activate();assert.equal(d.prompts,0);assert.equal(d.states.at(-1),"disabled");p.stop();
 const e=env({deny:true}),q=e.create();await wait();await q.activate();assert.equal(e.states.at(-1),"denied");assert(!q.isActive());q.stop();
 const f=env({failRegister:true}),r=f.create();await wait();await r.activate();assert.equal(f.states.at(-1),"unavailable");assert(!r.isActive());assert.equal(f.unsubs,1);r.stop();
});
