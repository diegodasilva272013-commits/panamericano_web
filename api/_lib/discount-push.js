// La función nunca devuelve secretos, nombres, motivos, importes ni endpoints a quien la invoca.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNATURE = /^[0-9a-f]{64}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/;
const PRIVATE_KEY = /^[A-Za-z0-9_-]{43}$/;
const allowedHost = host => ["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(host) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(host);
export function validPushEndpoint(value) {
  if(typeof value!=="string"||value.length<25||value.length>2048||/[\s\u0000-\u001f\u007f#]/.test(value))return false;
  try {
    const u=new URL(value);
    return u.protocol==="https:"&&allowedHost(u.hostname)&&!u.username&&!u.password&&!u.port&&u.pathname!=="/"
      && /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\//.test(value)&&!value.includes("\\");
  }catch{return false;}
}
export function validDispatchBody(body,now=Date.now()) {
  return !!body&&Number.isSafeInteger(body.ts)&&Math.abs(Math.floor(now/1000)-body.ts)<=120
    &&typeof body.nonce==="string"&&UUID.test(body.nonce)&&typeof body.signature==="string"&&SIGNATURE.test(body.signature);
}
export function pushResult(e) {
  const status=Number(e?.statusCode);
  if(status===404||status===410)return "gone";
  if(status===429||status===408||status>=500||!status)return "retry";
  return "failed";
}
export async function dispatchDiscounts({body,rpc,send,now=Date.now()}) {
  if(!validDispatchBody(body,now))return {status:403,json:{error:"no_autorizado"}};
  let claim;
  try{claim=await rpc("bol_push_claim",{p_ts:body.ts,p_nonce:body.nonce,p_sig:body.signature});}
  catch{return {status:403,json:{error:"no_autorizado"}};}
  if(!Array.isArray(claim?.jobs))return {status:503,json:{error:"no_disponible"}};
  if(!claim.jobs.length)return {status:200,json:{sent:0,skipped:0,retry:0,failed:0}};
  if(!PUBLIC_KEY.test(claim.public_key||"")||!PRIVATE_KEY.test(claim.private_key||""))return {status:503,json:{error:"no_disponible"}};
  const results={sent:0,skipped:0,retry:0,failed:0};
  async function one(job) {
    if(!UUID.test(job?.id||"")||!UUID.test(job?.lease||"")||!UUID.test(job?.request_id||"")){results.failed++;return;}
    let s;
    try{s=await rpc("bol_push_authorize",{p_delivery:job.id,p_lease:job.lease});}
    catch{results.retry++;return;}
    if(!s){results.skipped++;return;}
    let result;
    if(!validPushEndpoint(s.endpoint)||!PUBLIC_KEY.test(s.keys?.p256dh||"")||!(/^[A-Za-z0-9_-]{22}$/).test(s.keys?.auth||"")||s.request_id!==job.request_id)result="failed";
    else {
      try {
        await send({endpoint:s.endpoint,keys:{p256dh:s.keys.p256dh,auth:s.keys.auth}},
          JSON.stringify({type:"discount-pending",id:job.request_id}),
          {vapidDetails:{subject:"https://panamericanoweb.vercel.app/",publicKey:claim.public_key,privateKey:claim.private_key},
            TTL:60,urgency:"high",topic:job.request_id.replace(/-/g,""),timeout:5000});
        result="sent";
      }catch(e){result=pushResult(e);}
    }
    try{if(await rpc("bol_push_finish",{p_delivery:job.id,p_lease:job.lease,p_result:result})!==true){results.retry++;return;}}
    catch{results.retry++;return;}
    results[result==="gone"?"skipped":result]++;
  }
  for(let i=0;i<Math.min(claim.jobs.length,20);i+=4)await Promise.all(claim.jobs.slice(i,i+4).map(one));
  return {status:200,json:results};
}
