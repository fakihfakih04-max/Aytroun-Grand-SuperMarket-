/* Storefront cache only. Never persist API responses, auth data or third-party photos. */
const CACHE='sff-store-v21-owner-integration';
const STATIC=['./','./index.html','./config.js','./brand-filter.js?v=20','./manifest.webmanifest?v=9','./assets/aytroun-white-icon-192.png','./assets/aytroun-white-icon-512.png','./assets/aytroun-white-apple-180.png','./assets/aytroun-white-maskable-512.png','./assets/aytroun-grocery-hero.webp','./assets/categories/all.webp','./assets/categories/baby.webp','./assets/categories/bakery.webp','./assets/categories/dairy.webp','./assets/categories/drinks.webp','./assets/categories/frozen.webp','./assets/categories/fruit-veg.webp','./assets/categories/home-kitchen.webp','./assets/categories/meat-fish.webp','./assets/categories/other.webp','./assets/categories/pantry.webp','./assets/categories/personal-care.webp','./assets/categories/pets.webp','./assets/categories/sweets.webp'];
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await Promise.allSettled(STATIC.map(path=>cache.add(path)));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys()) if(key.startsWith('sff-store-')&&key!==CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request,url=new URL(req.url);
  if(req.method!=='GET'||url.origin!==self.location.origin||url.pathname.includes('/api/')||url.pathname.endsWith('products.json')||url.pathname.endsWith('tawfeer-catalog.json')||req.headers.has('authorization'))return;
  if(!['document','script','style','manifest','image'].includes(req.destination))return;
  if(url.pathname.endsWith('admin.html')||url.pathname.endsWith('catalog-admin.js'))return;
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    if(req.destination==='image'){
      const cached=await cache.match(req);
      if(cached)return cached;
      const live=await fetch(req);
      if(live.ok)await cache.put(req,live.clone());
      return live;
    }
    try{
      const live=await fetch(req);
      if(live.ok)await cache.put(req,live.clone());
      return live;
    }catch(e){
      return (await cache.match(req))||(req.mode==='navigate'&&await cache.match('./index.html'))||Response.error();
    }
  })());
});
