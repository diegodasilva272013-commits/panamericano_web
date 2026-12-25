// No intercepta red ni guarda datos. El sistema necesita sesión para abrir una solicitud.
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("push",e=>{
  let data;try{data=e.data?.json();}catch{return;}
  if(data?.type!=="discount-pending"||typeof data.id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.id))return;
  // Nada de nombres, DNI, sucursal, importe o motivos en la pantalla bloqueada.
  e.waitUntil(self.registration.showNotification("Panamericano · Descuento pendiente",{
    body:"Hay una solicitud para revisar en Gestión.",
    tag:"pan-discount-"+data.id,icon:"/icon-192.png",badge:"/icon-192.png",data:{url:"/erp#/descuentos"},renotify:false
  }));
});
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(async list=>{
    const target=new URL("/erp#/descuentos",self.location.origin).href;
    const client=list.find(c=>new URL(c.url).origin===self.location.origin&&new URL(c.url).pathname==="/erp");
    if(client){try{const next=await client.navigate(target);if(next)return next.focus();}catch{}}
    return self.clients.openWindow(target);
  }));
});
