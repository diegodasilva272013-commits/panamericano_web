import * as webPush from "web-push";
import { serviceClient } from "../_lib/access.js";
import { dispatchDiscounts } from "../_lib/discount-push.js";

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("X-Content-Type-Options","nosniff");
  if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({error:"metodo"});}
  let body=req.body;
  if(typeof body==="string"){if(body.length>1024)return res.status(400).json({error:"datos"});try{body=JSON.parse(body);}catch{return res.status(400).json({error:"datos"});}}
  const sb=serviceClient();
  if(!sb)return res.status(503).json({error:"no_disponible"});
  try {
    const result=await dispatchDiscounts({body,rpc:async(fn,args)=>{const {data,error}=await sb.rpc(fn,args);if(error)throw new Error("rpc");return data;},send:(...args)=>webPush.sendNotification(...args)});
    return res.status(result.status).json(result.json);
  }catch{return res.status(503).json({error:"no_disponible"});}
}
