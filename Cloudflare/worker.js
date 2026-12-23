const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'content-type,authorization,x-hub-signature-256','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}});
const enc=s=>new TextEncoder().encode(s);
async function sign(payload,secret){const key=await crypto.subtle.importKey('raw',enc(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const sig=await crypto.subtle.sign('HMAC',key,enc(payload));return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
async function token(secret){const p=btoa(JSON.stringify({exp:Date.now()+12*60*60*1000}));return p+'.'+await sign(p,secret)}
async function authorized(req,env){if(!env.JWT_SECRET)return false;const t=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');const [p,s]=t.split('.');if(!p||!s||s!==await sign(p,env.JWT_SECRET||''))return false;try{return JSON.parse(atob(p)).exp>Date.now()}catch{return false}}
async function rows(db,sql,...args){return (await db.prepare(sql).bind(...args).all()).results||[]}
// V3 administrative operations use the existing D1 and IMAGES bindings.
const ADMIN_API_VERSION=3;
const DEFAULT_SETTINGS={store_name:'Aytroun Grand SuperMarket',phone:'96171905974',language:'en',address:'',logo:'assets/store-logo.png'};
const PRODUCT_FIELDS=['id','name','category','code','barcode','currency','image','pc','pac','box','pac_qty','box_qty','updated_at'];
const ORDER_FIELDS=['id','customer_name','phone','method','area','address','notes','items_json','subtotal_json','delivery_fee','delivery_currency','total_json','status','created_at','delivered_confirmed_at'];
const AREA_FIELDS=['id','name','fee','currency'];
const MAX_BATCH=60;
const str=(v,max=16000)=>{const s=String(v??'');if(s.length>max)throw Error('Input too long');return s};
const decimal=(v,{integer=false}={})=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);if(!Number.isFinite(n)||n<0||(integer&&!Number.isInteger(n)))throw Error('Invalid non-negative number');return n};
function currency(v){const s=str(v||'USD',3).toUpperCase();if(s!=='USD'&&s!=='LBP')throw Error('Invalid currency');return s}
function requireText(v,max=500){const s=str(v,max).trim();if(!s)throw Error('Required text is missing');return s}
function productRow(b,restore=false){
 if(!b||typeof b!=='object')throw Error('Invalid product');
 const row={id:requireText(b.id,200),name:requireText(b.name,1200),category:str(b.category,300),code:str(b.code,250),barcode:str(b.barcode,250),currency:currency(b.currency),image:str(b.image,8192),pc:decimal(b.pc),pac:decimal(b.pac),box:decimal(b.box),pac_qty:decimal(b.pac_qty,{integer:true}),box_qty:decimal(b.box_qty,{integer:true}),updated_at:restore&&b.updated_at?str(b.updated_at,100):new Date().toISOString()};
 return row;
}
function upsert(db,table,fields,record,key='id'){
 // Table/column names are fixed exclusively by server-side code.
 const placeholders=fields.map(()=>'?').join(',');
 return db.prepare('INSERT INTO '+table+'('+fields.join(',')+') VALUES('+placeholders+') ON CONFLICT('+key+') DO UPDATE SET '+fields.filter(c=>c!==key).map(c=>c+'=excluded.'+c).join(',')).bind(...fields.map(c=>record[c]??null));
}
async function digest(text){const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',enc(text)));return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')}
async function readSnapshot(env,scope){
 // D1 batch provides one database transaction for consistent snapshot reads.
 const tables=['SELECT * FROM products ORDER BY id','SELECT key,value FROM settings ORDER BY key','SELECT * FROM delivery_areas ORDER BY id'];
 if(scope==='full')tables.push('SELECT * FROM orders ORDER BY id');
 const res=await env.DB.batch(tables.map(s=>env.DB.prepare(s)));
 const data={products:res[0].results||[],settings:Object.fromEntries((res[1].results||[]).map(x=>[x.key,x.value])),areas:res[2].results||[]};
 if(scope==='full')data.orders=res[3].results||[];
 return {snapshot:data,snapshot_id:await digest(JSON.stringify(data))};
}
function deleteBackedUpIds(db,table,records){
 const stmts=[],ids=records.map(r=>String(r.id));
 for(let i=0;i<ids.length;i+=4000) stmts.push(db.prepare('DELETE FROM '+table+' WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids.slice(i,i+4000))));
 return stmts;
}
async function adminOperation(req,env,path,url){
 if(path==='/api/admin/session'&&req.method==='GET')return json({ok:true,version:ADMIN_API_VERSION,bulk:true,reset:true,mirror:!!env.IMAGES});
 if(path==='/api/admin/catalog/import-batch'&&req.method==='POST'){
   let b=await req.json();if(!Array.isArray(b.products)||!b.products.length||b.products.length>MAX_BATCH)return json({error:'Send 1–60 products per batch'},400);
   let records;try{records=b.products.map(x=>productRow(x));if(new Set(records.map(x=>x.id)).size!==records.length)throw Error('Duplicate ID in batch')}catch(e){return json({error:e.message},400)}
   await env.DB.batch(records.map(x=>upsert(env.DB,'products',PRODUCT_FIELDS,x)));
   return json({ok:true,saved:records.length});
 }
 if(path==='/api/admin/backup'&&req.method==='GET'){
   const scope=url.searchParams.get('scope')==='full'?'full':'catalog',r=await readSnapshot(env,scope);
   return json({ok:true,version:2,scope,snapshot_id:r.snapshot_id,exported_at:new Date().toISOString(),r2_retained:true,...r.snapshot});
 }
 if(path==='/api/admin/reset'&&req.method==='POST'){
   const b=await req.json(),scope=b.scope==='full'?'full':b.scope==='catalog'?'catalog':null;
   if(!scope||b.confirmation!==(scope==='full'?'RESET STORE':'RESET CATALOG'))return json({error:'Explicit confirmation is required'},400);
   if(!env.ADMIN_PASSWORD||b.password!==env.ADMIN_PASSWORD)return json({error:'Invalid password'},401);
   const r=await readSnapshot(env,scope);
   if(typeof b.snapshot_id!=='string'||r.snapshot_id!==b.snapshot_id)return json({error:'Data changed since backup. Download a new backup before reset.'},409);
   const s=r.snapshot;
   const statements=deleteBackedUpIds(env.DB,'products',s.products);
   if(scope==='full'){
     statements.push(...deleteBackedUpIds(env.DB,'orders',s.orders),...deleteBackedUpIds(env.DB,'delivery_areas',s.areas));
     for(const k of Object.keys(s.settings))statements.push(env.DB.prepare('DELETE FROM settings WHERE key=?').bind(k));
     for(const [key,value] of Object.entries(DEFAULT_SETTINGS))statements.push(env.DB.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').bind(key,value));
   }
   if(statements.length)await env.DB.batch(statements);
   const after=await readSnapshot(env,scope);
   return json({ok:true,scope,remaining:{products:after.snapshot.products.length,orders:scope==='full'?after.snapshot.orders.length:null,areas:scope==='full'?after.snapshot.areas.length:null},r2_retained:true});
 }
 if(path==='/api/admin/restore-batch'&&req.method==='POST'){
   const b=await req.json(),type=b.type;
   if(!['products','settings','areas','orders'].includes(type)||!Array.isArray(b.rows)||!b.rows.length||b.rows.length>MAX_BATCH)return json({error:'Invalid restore batch'},400);
   let stmts;
   try{
     if(type==='products')stmts=b.rows.map(x=>upsert(env.DB,'products',PRODUCT_FIELDS,productRow(x,true)));
     else if(type==='settings')stmts=b.rows.map(x=>upsert(env.DB,'settings',['key','value'],{key:requireText(x.key,200),value:str(x.value,16000)},'key'));
     else if(type==='areas')stmts=b.rows.map(x=>upsert(env.DB,'delivery_areas',AREA_FIELDS,{id:requireText(x.id,200),name:requireText(x.name,500),fee:decimal(x.fee)??0,currency:currency(x.currency)}));
     else stmts=b.rows.map(x=>{const items=str(x.items_json||'[]',500000),subtotals=str(x.subtotal_json||'{}',500000),totals=str(x.total_json||'{}',500000);JSON.parse(items);JSON.parse(subtotals);JSON.parse(totals);const r={id:requireText(x.id,200),customer_name:requireText(x.customer_name,2000),phone:requireText(x.phone,200),method:requireText(x.method,100),area:str(x.area,2000),address:str(x.address,4000),notes:str(x.notes,8000),items_json:items,subtotal_json:subtotals,delivery_fee:decimal(x.delivery_fee)??0,delivery_currency:currency(x.delivery_currency),total_json:totals,status:str(x.status||'new',100),created_at:requireText(x.created_at,100),delivered_confirmed_at:x.delivered_confirmed_at==null?null:str(x.delivered_confirmed_at,100)};return upsert(env.DB,'orders',ORDER_FIELDS,r)});
   }catch(e){return json({error:e.message},400)}
   await env.DB.batch(stmts);return json({ok:true,saved:b.rows.length});
 }
 if(path==='/api/admin/catalog/mirror-image'&&req.method==='POST'){
   if(!env.IMAGES)return json({error:'R2 IMAGES binding is missing'},503);
   const b=await req.json();let source;
   try{source=new URL(b.source)}catch{return json({error:'Invalid image URL'},400)}
   // Only the exact published catalog image CDN is permitted. No arbitrary URL proxy.
   if(source.protocol!=='https:'||source.hostname!=='suppystorage.blob.core.windows.net'||source.port||source.username||source.password||!source.pathname.startsWith('/valeur/items/'))return json({error:'Image URL is not from the permitted catalog CDN'},400);
   const hash=await digest(source.href),base='catalog-'+hash;
   const existing=await env.IMAGES.head(base);if(existing)return json({ok:true,url:'/media/'+base,reused:true});
   let response;try{response=await fetch(source.href,{redirect:'error',signal:AbortSignal.timeout(15000)})}catch{return json({error:'Source image unavailable'},502)}
   if(!response.ok)return json({error:'Source image unavailable'},502);
   const type=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
   const max=8*1024*1024;if(!['image/jpeg','image/png','image/webp','image/gif','image/avif'].includes(type)||Number(response.headers.get('content-length')||0)>max)return json({error:'Unsupported or oversized image'},400);
   if(!response.body)return json({error:'Empty image'},502);
   const reader=response.body.getReader(),chunks=[];let size=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();return json({error:'Image exceeds 8 MB'},400)}chunks.push(value)}}finally{reader.releaseLock()}
   if(!size)return json({error:'Empty image'},502);
   const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
   await env.IMAGES.put(base,bytes,{httpMetadata:{contentType:type}});
   return json({ok:true,url:'/media/'+base});
 }
 return null;
}

export default {async fetch(req,env){if(req.method==='OPTIONS')return new Response(null,{headers:{'access-control-allow-origin':'*','access-control-allow-headers':'content-type,authorization','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}});const u=new URL(req.url),p=u.pathname;try{
 if(p==='/api/health')return json({ok:true,service:'Aytroun Store API',version:ADMIN_API_VERSION});
 if(p==='/api/login'&&req.method==='POST'){const b=await req.json();if(!env.ADMIN_PASSWORD||!env.JWT_SECRET)return json({error:'Set ADMIN_PASSWORD and JWT_SECRET in Worker secrets'},503);if(b.password!==env.ADMIN_PASSWORD)return json({error:'Invalid password'},401);return json({token:await token(env.JWT_SECRET)})}
 if(p==='/api/products'&&req.method==='GET'){const raw=await rows(env.DB,'SELECT * FROM products ORDER BY name');const products=raw.map(x=>({...x,prices:{pc:x.pc,pac:x.pac,box:x.box},pack_sizes:{pac:x.pac_qty,box:x.box_qty}}));return json({products})}
 if(p==='/api/settings'&&req.method==='GET'){const r=await rows(env.DB,'SELECT key,value FROM settings');return json(Object.fromEntries(r.map(x=>[x.key,x.value])))}
 if(p==='/api/areas'&&req.method==='GET')return json({areas:await rows(env.DB,'SELECT * FROM delivery_areas ORDER BY name')});
 if(p==='/api/orders'&&req.method==='POST'){const b=await req.json();if(!b.customer_name||!b.phone||!Array.isArray(b.items)||!b.items.length)return json({error:'Missing order details'},400);const id='AYT-'+Date.now().toString(36).toUpperCase();await env.DB.prepare('INSERT INTO orders(id,customer_name,phone,method,area,address,notes,items_json,subtotal_json,delivery_fee,delivery_currency,total_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,b.customer_name,b.phone,b.method||'Delivery',b.area||'',b.address||'',b.notes||'',JSON.stringify(b.items),JSON.stringify(b.subtotals||{}),Number(b.delivery_fee||0),b.delivery_currency||'USD',JSON.stringify(b.totals||{})).run();return json({ok:true,id})}
 if(p.startsWith('/media/')&&req.method==='GET'){const obj=await env.IMAGES.get(decodeURIComponent(p.slice(7)));if(!obj)return new Response('Not found',{status:404});return new Response(obj.body,{headers:{'content-type':obj.httpMetadata?.contentType||'application/octet-stream','cache-control':'public,max-age=31536000','access-control-allow-origin':'*'}})}
 if(p.startsWith('/api/')&&!await authorized(req,env))return json({error:'Unauthorized'},401);
 if(p.startsWith('/api/admin/')){const result=await adminOperation(req,env,p,u);if(result)return result;}
 if(p==='/api/products'&&req.method==='POST'){const b=await req.json();if(!b.id||!b.name)return json({error:'Product ID and name required'},400);await env.DB.prepare(`INSERT INTO products(id,name,category,code,barcode,currency,image,pc,pac,box,pac_qty,box_qty,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,code=excluded.code,barcode=excluded.barcode,currency=excluded.currency,image=excluded.image,pc=excluded.pc,pac=excluded.pac,box=excluded.box,pac_qty=excluded.pac_qty,box_qty=excluded.box_qty,updated_at=CURRENT_TIMESTAMP`).bind(String(b.id),b.name,b.category||'',b.code||'',b.barcode||'',b.currency||'USD',b.image||'',b.pc??null,b.pac??null,b.box??null,b.pac_qty??null,b.box_qty??null).run();return json({ok:true})}
 if(p.startsWith('/api/products/')&&req.method==='DELETE'){await env.DB.prepare('DELETE FROM products WHERE id=?').bind(decodeURIComponent(p.split('/').pop())).run();return json({ok:true})}
 if(p==='/api/settings'&&req.method==='PUT'){const b=await req.json();for(const [k,v] of Object.entries(b))await env.DB.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(k,String(v)).run();return json({ok:true})}
 if(p==='/api/areas'&&req.method==='POST'){const b=await req.json();if(!b.name)return json({error:'Area name required'},400);const id=b.id||crypto.randomUUID();await env.DB.prepare('INSERT INTO delivery_areas(id,name,fee,currency) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,fee=excluded.fee,currency=excluded.currency').bind(id,b.name,Number(b.fee||0),b.currency||'USD').run();return json({ok:true,id})}
 if(p.startsWith('/api/areas/')&&req.method==='DELETE'){await env.DB.prepare('DELETE FROM delivery_areas WHERE id=?').bind(decodeURIComponent(p.split('/').pop())).run();return json({ok:true})}
 if(p==='/api/orders'&&req.method==='GET')return json({orders:await rows(env.DB,'SELECT * FROM orders ORDER BY created_at DESC LIMIT 300')});
 if(p.startsWith('/api/orders/')&&req.method==='PUT'){const id=decodeURIComponent(p.split('/')[3]||'');const b=await req.json();await env.DB.prepare('UPDATE orders SET status=? WHERE id=?').bind(b.status,id).run();return json({ok:true})}
 if(p==='/api/upload'&&req.method==='POST'){const f=await req.formData(),file=f.get('file');if(!file)return json({error:'No file'},400);const key=crypto.randomUUID()+'-'+file.name.replace(/[^a-zA-Z0-9._-]/g,'_');await env.IMAGES.put(key,file.stream(),{httpMetadata:{contentType:file.type||'application/octet-stream'}});return json({key,url:'/media/'+key})}
 if(p.startsWith('/media/')&&req.method==='GET'){const obj=await env.IMAGES.get(decodeURIComponent(p.slice(7)));if(!obj)return new Response('Not found',{status:404});return new Response(obj.body,{headers:{'content-type':obj.httpMetadata?.contentType||'application/octet-stream','cache-control':'public,max-age=31536000'}})}
 return json({error:'Not found'},404);
 }catch(e){return json({error:String(e?.message||e)},500)}}};
