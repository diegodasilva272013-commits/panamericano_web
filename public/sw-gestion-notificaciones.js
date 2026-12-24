// Solo habilita notificaciones del dispositivo; no intercepta red ni almacena datos.
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("notificationclick",e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(async list=>{
    const target=new URL("/gestion#/descuentos",self.location.origin).href;
    const client=list.find(c=>new URL(c.url).pathname==="/gestion");
    if(client){await client.navigate(target);return client.focus();}
    return self.clients.openWindow(target);
  }));
});
