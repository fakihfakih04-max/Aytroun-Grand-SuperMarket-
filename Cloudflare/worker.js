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

// SFF Mobile Owner V3.9 — authenticated, narrow store operations.
// No ERP credentials, stock writes, new tables or R2 binding are required.
const OWNER_AVAIL_GENERATION='aytroun_availability_generation_v1';
const OWNER_AVAIL_PREFIX='aytroun_availability_v1:';
const OWNER_PHOTO='aytroun_photo_v1:',OWNER_HD='aytroun_photo_hd_v1:',OWNER_PART='aytroun_photo_part_v1:';
const OWNER_OFFER='sff_owner_offer_v1:';
const OWNER_PRICE_FIELDS=['pc','pac','box'];
const ownerSetting=async(db,key)=>(await db.prepare('SELECT value FROM settings WHERE key=?').bind(key).first())?.value??'';
const ownerWriteSetting=(db,key,value)=>db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,String(value));
const ownerGeneration=async(db)=>(await ownerSetting(db,OWNER_AVAIL_GENERATION))||'initial';
const ownerAvailKey=(generation,id)=>OWNER_AVAIL_PREFIX+generation+':'+id;
const ownerDay=()=>{const d=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Beirut',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return d.year+'-'+d.month+'-'+d.day};
function ownerOfferParse(raw){
 try{const o=JSON.parse(raw||'null');if(o&&typeof o.title==='string'&&Number.isFinite(o.price)&&o.price>=0&&/^\d{4}-\d{2}-\d{2}$/.test(o.start)&&/^\d{4}-\d{2}-\d{2}$/.test(o.end)&&o.end>=o.start&&['USD','LBP'].includes(o.currency))return o}catch{}
 return null;
}
function ownerOfferActive(row,raw,day=ownerDay()){
 const o=ownerOfferParse(raw);
 return o&&o.start<=day&&o.end>=day&&o.currency===String(row.currency||'USD').toUpperCase()&&row.pc!=null&&Number(row.pc)>o.price?o:null;
}
async function ownerProduct(env,id){
 const generation=await ownerGeneration(env.DB);
 const row=await env.DB.prepare('SELECT id,name,category,code,barcode,currency,pc,pac,box,pac_qty,box_qty,updated_at FROM products WHERE id=?').bind(id).first();
 if(!row)return null;
 const key=ownerAvailKey(generation,id),values=await rows(env.DB,'SELECT key,value FROM settings WHERE key IN (?,?,?,?)',key,OWNER_OFFER+id,OWNER_HD+id,OWNER_PHOTO+id);
 const map=Object.fromEntries(values.map(x=>[x.key,x.value]));
 return {...row,available:String(map[key]??'')==='1',generation,offer:ownerOfferParse(map[OWNER_OFFER+id]),has_photo:!!(map[OWNER_HD+id]||map[OWNER_PHOTO+id])};
}
function ownerId(v){return requireText(v,200)}
function ownerPrice(v){const n=decimal(v);if(n!==null&&n>100000000000)throw Error('Price too large');return n}
function ownerValidStatus(from,to){
 const allowed={new:['approved','rejected'],approved:['preparing','rejected'],preparing:['out_for_delivery','delivered','rejected'],out_for_delivery:['delivered'],delivered:['customer_confirmed'],customer_confirmed:[],rejected:[]};
 return Object.hasOwn(allowed,from)&&(from===to||allowed[from].includes(to));
}
async function ownerOperation(req,env,p,u){
 const db=env.DB,m=req.method;
 if(p==='/api/owner/session'&&m==='GET')return json({ok:true,version:1,capabilities:['orders','catalog','price','availability','photo','offer']});
 if(p==='/api/owner/alerts'&&m==='GET'){
  const a=await db.prepare("SELECT COUNT(*) AS count,MAX(created_at) AS latest FROM orders WHERE status='new'").first();
  return json({new_orders:Number(a?.count||0),latest:a?.latest||''});
 }
 if(p==='/api/owner/orders'&&m==='GET'){
  const status=u.searchParams.get('status')||'',q=(u.searchParams.get('q')||'').trim().slice(0,100);
  const allowed=['new','approved','preparing','out_for_delivery','delivered','customer_confirmed','rejected'];
  if(status&&!allowed.includes(status))return json({error:'Invalid status'},400);
  const where=[],args=[];if(status){where.push('status=?');args.push(status)}
  if(q){where.push('(instr(lower(id),lower(?))>0 OR instr(lower(customer_name),lower(?))>0 OR instr(phone,?)>0)');args.push(q,q,q)}
  const filter=where.length?' WHERE '+where.join(' AND '):'',page=Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0)),limit=25;
  const total=Number((await db.prepare('SELECT COUNT(*) AS n FROM orders'+filter).bind(...args).first())?.n||0);
  const found=await rows(db,'SELECT * FROM orders'+filter+' ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?',...args,limit,page*limit);
  return json({orders:found,total,page,limit});
 }
 if(p==='/api/owner/order-status'&&m==='PUT'){
  const b=await req.json(),id=ownerId(b.id),expected=str(b.expected,40),status=str(b.status,40);
  if(!ownerValidStatus(expected,status))return json({error:'Invalid status transition'},400);
  const row=await db.prepare('SELECT status FROM orders WHERE id=?').bind(id).first();
  if(!row)return json({error:'Order not found'},404);
  if(row.status!==expected)return json({error:'Order status changed. Refresh.'},409);
  if(expected===status)return json({ok:true});
  const r=await db.prepare('UPDATE orders SET status=? WHERE id=? AND status=?').bind(status,id,expected).run();
  return Number(r.meta?.changes||0)===1?json({ok:true}):json({error:'Order changed. Refresh.'},409);
 }
 if(p==='/api/owner/catalog'&&m==='GET'){
  const q=(u.searchParams.get('q')||'').trim().slice(0,150),page=Math.max(0,Math.min(10000,parseInt(u.searchParams.get('page')||'0',10)||0)),limit=40,generation=await ownerGeneration(db);
  const filter=q?' WHERE (instr(lower(p.name),lower(?))>0 OR instr(lower(COALESCE(p.code,\'\')),lower(?))>0 OR instr(COALESCE(p.barcode,\'\'),?)>0 OR p.id=?)':'',args=q?[q,q,q,q]:[];
  const total=Number((await db.prepare('SELECT COUNT(*) AS n FROM products p'+filter).bind(...args).first())?.n||0);
  const products=await rows(db,"SELECT p.id,p.name,p.category,p.code,p.barcode,p.currency,p.pc,p.pac,p.box,p.pac_qty,p.box_qty,CASE WHEN av.value='1' THEN 1 ELSE 0 END AS available FROM products p LEFT JOIN settings av ON av.key=?||p.id"+filter+' ORDER BY p.name,p.id LIMIT ? OFFSET ?',OWNER_AVAIL_PREFIX+generation+':',...args,limit,page*limit);
  return json({products,total,page,limit});
 }
 if(p==='/api/owner/product'&&m==='GET'){
  const row=await ownerProduct(env,ownerId(u.searchParams.get('id')));
  return row?json(row):json({error:'Product not found'},404);
 }
 if(p==='/api/owner/price'&&m==='PUT'){
  const b=await req.json(),id=ownerId(b.id),e=b.expected,v=b.values;
  if(!e||!v||!OWNER_PRICE_FIELDS.every(k=>Object.hasOwn(e,k)&&Object.hasOwn(v,k)))return json({error:'Incomplete prices'},400);
  let old,values;try{old=OWNER_PRICE_FIELDS.map(k=>ownerPrice(e[k]));values=OWNER_PRICE_FIELDS.map(k=>ownerPrice(v[k]))}catch(e){return json({error:e.message},400)}
  const cur=currency(e.currency);
  // Atomic compare-and-update: no product images, units, names or barcodes are overwritten.
  const r=await db.prepare("UPDATE products SET pc=?,pac=?,box=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND COALESCE(currency,'USD')=? AND pc IS ? AND pac IS ? AND box IS ?").bind(...values,id,cur,...old).run();
  return Number(r.meta?.changes||0)===1?json({ok:true}):json({error:'Product prices changed. Refresh.'},409);
 }
 if(p==='/api/owner/availability'&&m==='PUT'){
  const b=await req.json(),id=ownerId(b.id),generation=str(b.generation,200);
  if(typeof b.available!=='boolean'||typeof b.expected!=='boolean')return json({error:'Invalid availability'},400);
  if(!await db.prepare('SELECT id FROM products WHERE id=?').bind(id).first())return json({error:'Product not found'},404);
  const key=ownerAvailKey(generation,id);
  const r=await db.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE COALESCE(NULLIF((SELECT value FROM settings WHERE key=?),''),'initial')=? AND CASE WHEN (SELECT value FROM settings WHERE key=?)='1' THEN '1' ELSE '0' END=? ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key,b.available?'1':'0',OWNER_AVAIL_GENERATION,generation,key,b.expected?'1':'0').run();
  return Number(r.meta?.changes||0)===1?json({ok:true}):json({error:'Availability changed. Refresh.'},409);
 }
 if(p==='/api/owner/offer'&&m==='PUT'){
  const b=await req.json(),id=ownerId(b.id),row=await ownerProduct(env,id);
  if(!row)return json({error:'Product not found'},404);
  const key=OWNER_OFFER+id;
  if(b.remove===true){await ownerWriteSetting(db,key,'').run();return json({ok:true})}
  let price;try{price=ownerPrice(b.price)}catch(e){return json({error:e.message},400)}
  const start=str(b.start,10),end=str(b.end,10),title=requireText(b.title,150);
  if(price===null||row.pc==null||price>=Number(row.pc)||!/^\d{4}-\d{2}-\d{2}$/.test(start)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||Number.isNaN(Date.parse(start))||Number.isNaN(Date.parse(end))||end<start)return json({error:'Choose a discount below the normal PC price and valid dates.'},400);
  await ownerWriteSetting(db,key,JSON.stringify({title,price,start,end,currency:currency(row.currency)})).run();
  return json({ok:true});
 }
 if(p==='/api/owner/photo'&&m==='PUT'){
  const b=await req.json(),id=ownerId(b.id),value=str(b.data,168000);
  if(!await db.prepare('SELECT id FROM products WHERE id=?').bind(id).first())return json({error:'Product not found'},404);
  const match=/^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match)return json({error:'Invalid photo'},400);
  let raw;try{raw=atob(match[2])}catch{return json({error:'Invalid photo'},400)}
  const magic=match[1]==='webp'?raw.slice(0,4)==='RIFF'&&raw.slice(8,12)==='WEBP':match[1]==='jpeg'?raw.charCodeAt(0)===255&&raw.charCodeAt(1)===216&&raw.charCodeAt(2)===255:raw.slice(0,8)==='\x89PNG\r\n\x1a\n';
  if(!magic)return json({error:'Photo file type mismatch'},400);
  const mk=OWNER_HD+id,k=OWNER_PHOTO+id,old=await ownerSetting(db,mk);
  const token=crypto.randomUUID(),chunks=value.match(/[\s\S]{1,7000}/g)||[];
  if(!chunks.length||chunks.length>24)return json({error:'Photo too large'},413);
  const prefix=OWNER_PART+encodeURIComponent(id)+':';
  // Publish all chunks & manifest in a single D1 transaction; keep the previous photo if it fails.
  const stmts=chunks.map((v,i)=>ownerWriteSetting(db,prefix+token+':'+i,v));
  stmts.push(ownerWriteSetting(db,mk,JSON.stringify({token,count:chunks.length,length:value.length})));
  // Preserve existing inline override while the HD manifest is authoritative.
  await db.batch(stmts);
  try{const prev=JSON.parse(old||'null');if(prev&&/^[a-z0-9-]{8,64}$/i.test(prev.token)&&prev.token!==token&&Number.isInteger(prev.count)&&prev.count>0&&prev.count<=32){await db.batch(Array.from({length:prev.count},(_,i)=>db.prepare('DELETE FROM settings WHERE key=?').bind(prefix+prev.token+':'+i)))}}catch{}
  return json({ok:true});
 }
 return null;
}


// V4.0: a read-only storefront snapshot, using the SAME opt-in generation as the admin.
// Keep unavailable products in D1 and admin APIs; only omit their rows from the public shop payload.
async function storefrontSnapshot(env,revision){
 const statements=[
  env.DB.prepare("SELECT p.* FROM products p JOIN settings a ON a.key=?||COALESCE(NULLIF((SELECT value FROM settings WHERE key=?),''),'initial')||':'||p.id AND a.value='1' ORDER BY p.name,p.id").bind(OWNER_AVAIL_PREFIX,OWNER_AVAIL_GENERATION),
  env.DB.prepare("SELECT key,value FROM settings ORDER BY key"),
  env.DB.prepare("SELECT DISTINCT category FROM products ORDER BY category"),
  env.DB.prepare("SELECT * FROM delivery_areas ORDER BY name,id")
 ];
 const result=await env.DB.batch(statements);
 const available=result[0].results||[],allSettings=Object.fromEntries((result[1].results||[]).map(x=>[x.key,x.value]));
 const ids=new Set(available.map(x=>String(x.id))),gen=allSettings[OWNER_AVAIL_GENERATION]||'initial';
 const availabilityKeys=new Set(available.map(x=>ownerAvailKey(gen,x.id)));
 const settings=Object.fromEntries(Object.entries(allSettings).filter(([k])=>{
  // Admin-only category editor state is not used by the storefront.
  if(k==='category_config')return false;
  if(k.startsWith(OWNER_AVAIL_PREFIX))return availabilityKeys.has(k);
  for(const prefix of [OWNER_PHOTO,OWNER_HD,'aytroun_brand_v1:','sale_unit:',OWNER_OFFER]){
   if(k.startsWith(prefix))return ids.has(k.slice(prefix.length));
  }
  if(k.startsWith(OWNER_PART)){
   try{return ids.has(decodeURIComponent(k.slice(OWNER_PART.length).split(':')[0]))}catch{return false}
  }
  return true;
 }));
 const day=ownerDay();
 const products=available.map(x=>{
  const offer=ownerOfferActive(x,allSettings[OWNER_OFFER+x.id],day);
  return {...x,prices:{pc:offer?offer.price:x.pc,pac:x.pac,box:x.box},pack_sizes:{pac:x.pac_qty,box:x.box_qty},...(offer?{active_offer:{...offer,base_price:x.pc}}:{})};
 });
 const snapshot={products,settings,categories:(result[2].results||[]).map(x=>x.category),areas:result[3].results||[]};
 const current=await digest(JSON.stringify(snapshot));
 if(revision===current)return json({unchanged:true,revision:current});
 return json({...snapshot,revision:current});
}

export default {async fetch(req,env){if(req.method==='OPTIONS')return new Response(null,{headers:{'access-control-allow-origin':'*','access-control-allow-headers':'content-type,authorization','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}});const u=new URL(req.url),p=u.pathname;try{
 if(p==='/api/health')return json({ok:true,service:'Aytroun Store API',version:ADMIN_API_VERSION});
 if(p==='/api/login'&&req.method==='POST'){const b=await req.json();if(!env.ADMIN_PASSWORD||!env.JWT_SECRET)return json({error:'Set ADMIN_PASSWORD and JWT_SECRET in Worker secrets'},503);if(b.password!==env.ADMIN_PASSWORD)return json({error:'Invalid password'},401);return json({token:await token(env.JWT_SECRET)})}
 if(p==='/api/storefront/bootstrap'&&req.method==='GET')return await storefrontSnapshot(env,u.searchParams.get('revision'));
 if(p==='/api/products'&&req.method==='GET'){const raw=await rows(env.DB,'SELECT * FROM products ORDER BY name');const offerRows=await rows(env.DB,"SELECT key,value FROM settings WHERE key LIKE 'sff_owner_offer_v1:%'");const offers=Object.fromEntries(offerRows.map(x=>[x.key.slice(OWNER_OFFER.length),x.value]));const day=ownerDay();const products=raw.map(x=>{const offer=ownerOfferActive(x,offers[x.id],day);return {...x,prices:{pc:offer?offer.price:x.pc,pac:x.pac,box:x.box},pack_sizes:{pac:x.pac_qty,box:x.box_qty},...(offer?{active_offer:{...offer,base_price:x.pc}}:{})}});return json({products})}
 if(p==='/api/order-prices'&&req.method==='POST'){
  const b=await req.json();if(!Array.isArray(b.ids)||b.ids.length<1||b.ids.length>100)return json({error:'Send 1–100 product IDs'},400);
  const ids=[...new Set(b.ids.map(ownerId))],arg=JSON.stringify(ids);
  const data=await rows(env.DB,"SELECT p.id,p.currency,p.pc,p.pac,p.box,p.pac_qty,p.box_qty,s.value AS offer FROM products p LEFT JOIN settings s ON s.key=?||p.id WHERE p.id IN (SELECT value FROM json_each(?))",OWNER_OFFER,arg);
  const day=ownerDay();return json({products:data.map(({offer,...p})=>{const active=ownerOfferActive(p,offer,day);return {...p,prices:{pc:active?active.price:p.pc,pac:p.pac,box:p.box},active_offer:active?{...active,base_price:p.pc}:null}})});
 }
 if(p==='/api/settings'&&req.method==='GET'){const r=await rows(env.DB,'SELECT key,value FROM settings');return json(Object.fromEntries(r.map(x=>[x.key,x.value])))}
 if(p==='/api/areas'&&req.method==='GET')return json({areas:await rows(env.DB,'SELECT * FROM delivery_areas ORDER BY name')});
 if(p==='/api/orders'&&req.method==='POST'){const b=await req.json();if(!b.customer_name||!b.phone||!Array.isArray(b.items)||!b.items.length)return json({error:'Missing order details'},400);const id='AYT-'+Date.now().toString(36).toUpperCase();await env.DB.prepare('INSERT INTO orders(id,customer_name,phone,method,area,address,notes,items_json,subtotal_json,delivery_fee,delivery_currency,total_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,b.customer_name,b.phone,b.method||'Delivery',b.area||'',b.address||'',b.notes||'',JSON.stringify(b.items),JSON.stringify(b.subtotals||{}),Number(b.delivery_fee||0),b.delivery_currency||'USD',JSON.stringify(b.totals||{})).run();return json({ok:true,id})}
 if(p.startsWith('/media/')&&req.method==='GET'){const obj=await env.IMAGES.get(decodeURIComponent(p.slice(7)));if(!obj)return new Response('Not found',{status:404});return new Response(obj.body,{headers:{'content-type':obj.httpMetadata?.contentType||'application/octet-stream','cache-control':'public,max-age=31536000','access-control-allow-origin':'*'}})}
 if(p.startsWith('/api/')&&!await authorized(req,env))return json({error:'Unauthorized'},401);
 if(p.startsWith('/api/owner/')){const result=await ownerOperation(req,env,p,u);if(result)return result;}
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
