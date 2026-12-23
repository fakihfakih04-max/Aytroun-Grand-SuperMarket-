/* Aytroun catalog tools. Uses the original Worker login/products/upload/backup APIs.
   No private secrets are stored in the project and no operations run automatically. */
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const setText = (id,t) => { el(id).textContent=t; };
  const MAX_ROWS = 30000;
  const IMPORT_CONCURRENCY = 3;
  const RESET_CONCURRENCY = 3;
  let catalog=[], catalogDate='', catalogSource='', job=null, stop=false, prepared=null;
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const trim=v=>String(v??'').trim();
  function number(v) {
    if(v===null||v===undefined||trim(v)==='')return null;
    const n=Number(trim(v).replace(/[,\$]/g,''));
    if(!Number.isFinite(n)||n<0)throw Error('An invalid or negative price was found.');
    return n;
  }
  function validImage(u){
    if(!u)return '';
    try{let parsed=new URL(u);if(parsed.protocol==='https:'||parsed.protocol==='http:')return parsed.href}catch{}
    return '';
  }
  function parseCSV(text){
    text=text.replace(/^\uFEFF/,'');
    const rows=[];let row=[], field='', quoted=false;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++}else if(c==='"'){quoted=false}else{field+=c}}
      else if(c==='"'&&field===''){quoted=true}
      else if(c===','){row.push(field);field=''}
      else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(v=>trim(v)))rows.push(row);row=[];field=''}
      else field+=c;
    }
    if(quoted)throw Error('CSV contains an unclosed quote.');
    if(field||row.length){row.push(field);if(row.some(v=>trim(v)))rows.push(row)}
    if(rows.length<2)throw Error('Choose a CSV with a header row and products.');
    const heads=rows.shift().map(h=>trim(h).toLowerCase());
    return rows.map((r,i)=>{
      if(r.length!==heads.length)throw Error('CSV row '+(i+2)+' has the wrong number of columns.');
      const o=Object.fromEntries(heads.map((h,j)=>[h,r[j]]));
      return {
        id:o['code']||o['id'],code:o['code']||o['id'],name:o['product name']||o['name'],category:o['category'],
        barcode:o['barcode'],currency:'USD',pc:o['selling price usd']??o['pc'],image:o['image url']||o['image']
      };
    });
  }
  function normalize(input){
    if(!Array.isArray(input)||!input.length)throw Error('No products found in this file.');
    if(input.length>MAX_ROWS)throw Error('Import is limited to '+MAX_ROWS.toLocaleString()+' products per file.');
    const ids=new Set(),out=[];
    for(let i=0;i<input.length;i++){
      const p=input[i],n=i+1;
      if(!p||typeof p!=='object')throw Error('Invalid product row '+n);
      const id=trim(p.id||p.code), name=trim(p.name), code=trim(p.code||id);
      if(!id||id.length>160||!name||name.length>600)throw Error('Missing or invalid product ID/name on row '+n);
      if(!/^[A-Za-z0-9_.:-]+$/.test(id))throw Error('Invalid ID on row '+n+'; use letters, numbers, _, -, . or :.');
      if(ids.has(id))throw Error('Duplicate product ID '+id+' on row '+n);
      ids.add(id);
      const pc=number(p.pc??p.pc_price??p.prices?.pc);
      if(pc===null)throw Error('Missing retail price for '+name+' (row '+n+')');
      const currency=trim(p.currency||'USD').toUpperCase();
      if(!['USD','LBP'].includes(currency))throw Error('Unsupported currency on row '+n);
      out.push({id,name,category:trim(p.category)||'Other groceries',code,barcode:trim(p.barcode),currency,image:validImage(p.image),pc,pac:number(p.pac??p.pac_price??p.prices?.pac),pac_qty:number(p.pac_qty),box:number(p.box??p.box_price??p.prices?.box),box_qty:number(p.box_qty)});
    }
    return out;
  }
  function renderPreview(){
    const summary=el('catalogSummary');summary.replaceChildren();
    const stats=[[catalog.length,'Products'],[new Set(catalog.map(p=>p.category)).size,'Categories'],[catalog.filter(p=>p.image).length,'Image links'],[catalog.filter(p=>p.barcode).length,'Barcodes']];
    for(const [value,label] of stats){const d=document.createElement('div');d.className='card';const b=document.createElement('b');b.textContent=value.toLocaleString();const span=document.createElement('span');span.textContent=label;d.append(b,span);summary.append(d)}
    el('catalogConfig').classList.remove('hidden');setText('catalogStatus','Ready to import '+catalog.length.toLocaleString()+' products. Source: '+catalogSource+(catalogDate?' · '+catalogDate:'')+'.');
    el('importBar').style.width='0%';setText('catalogErrors','');
  }
  async function loadSnapshot(){
    if(job)return;
    job='load';setBusy(true);
    try{
      setText('catalogStatus','Loading the bundled Tawfeer catalog…');
      const r=await fetch('./data/tawfeer-catalog.json',{cache:'no-store'});
      if(!r.ok)throw Error('Catalog file unavailable. Upload data/tawfeer-catalog.json to the site.');
      const d=await r.json();catalog=normalize(d.products);catalogDate=trim(d.as_of);catalogSource=trim(d.source)||'Bundled catalog';renderPreview();
    }catch(err){catalog=[];el('catalogConfig').classList.add('hidden');setText('catalogStatus',err.message)}
    finally{job=null;setBusy(false)}
  }
  async function loadFile(){
    if(job)return;const f=el('catalogFile').files[0];if(!f){setText('catalogStatus','Choose a CSV or JSON file.');return}
    job='load';setBusy(true);
    try{const body=await f.text();let input;
      if(f.name.toLowerCase().endsWith('.csv')){input=parseCSV(body);catalogDate='';}
      else {const j=JSON.parse(body);input=Array.isArray(j)?j:j.products;catalogDate=trim(j.as_of||j.exported_at);}
      catalog=normalize(input);catalogSource=f.name;renderPreview();
    }catch(err){catalog=[];el('catalogConfig').classList.add('hidden');setText('catalogStatus',err.message)}
    finally{job=null;setBusy(false)}
  }
  function setBusy(b){
    for(const id of ['loadCatalog','loadCatalogFile','startCatalogImport','prepareFactoryReset','restoreBackup','saveProduct','clearProduct','saveSettings','saveArea']){const e=el(id);if(e)e.disabled=b}
    el('cancelCatalogImport').disabled=job!=='import';el('cancelFactoryReset').disabled=job!=='reset';
    syncReset();
  }
  function setProgress(done,total,t){el('importBar').style.width=(total?Math.min(100,100*done/total):100)+'%';setText('catalogStatus',t);}
  async function retry(fn,attempts=3){
    let error;
    for(let a=0;a<attempts;a++)try{return await fn()}catch(e){error=e;if(e.status&&![408,429,500,502,503,504].includes(e.status))throw e;if(a+1<attempts)await pause(350*(2**a))}
    throw error;
  }
  function convert(p,currency,rate){
    if(p.currency===currency)return {...p};
    const convertPrice=v=>v===null?null:(currency==='LBP'?Math.round(v*rate/1000)*1000:Math.round(v/rate*100)/100);
    return {...p,currency,pc:convertPrice(p.pc),pac:convertPrice(p.pac),box:convertPrice(p.box)};
  }
  async function mirrorImage(p){
    if(!p.image)return {p,status:'missing'};
    // Existing store assets do not need uploading again.
    if(p.image.startsWith(API+'/'))return {p,status:'copied'};
    try{
      const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),12000);
      let response,blob;
      try{response=await fetch(p.image,{mode:'cors',credentials:'omit',cache:'no-store',signal:controller.signal});
        if(!response.ok)throw Error('Image HTTP '+response.status);
        const type=response.headers.get('content-type')||'';
        if(!/^image\/(jpeg|png|webp|gif|avif|bmp)$/i.test(type.split(';')[0]))throw Error('Unsupported photo type');
        const length=Number(response.headers.get('content-length')||0);
        if(length>8*1024*1024)throw Error('Photo too large');
        blob=await response.blob();if(blob.size>8*1024*1024)throw Error('Photo too large');
      }finally{clearTimeout(timer)}
      const fd=new FormData();const ext=blob.type.includes('png')?'png':blob.type.includes('webp')?'webp':'jpg';fd.append('file',blob,p.id+'.'+ext);
      const upload=await api('/api/upload',{method:'POST',body:fd});
      if(!upload.url)throw Error('Upload returned no URL');
      const image=new URL(upload.url,API+'/').href;
      return {p:{...p,image},status:'copied'};
    }catch{return {p,status:'linked'}}
  }
  async function startImport(){
    if(job||!catalog.length)return;
    const target=el('importCurrency').value,rate=Number(el('importRate').value),mode=el('importExisting').value,copy=el('copyCatalogImages').checked;
    if(!Number.isFinite(rate)||rate<=0){setText('catalogStatus','Enter a valid exchange rate.');return;}
    if(!confirm('Import '+catalog.length.toLocaleString()+' products into the live store in '+target+'? Matching IDs will '+(mode==='skip'?'be skipped':'be updated')+'. No other existing products will be deleted.'))return;
    job='import';stop=false;setBusy(true);
    let processed=0,saved=0,skipped=0,copied=0,linked=0,missing=0,errors=[];
    try{
      const current=(await api('/api/products')).products||[];
      const existing=new Map(current.map(p=>[String(p.id),p]));
      const existingCodes=new Map();
      for(const p of current)if(p.code&&!existingCodes.has(String(p.code)))existingCodes.set(String(p.code),p);
      let queue=catalog.map(p=>{
        const matched=existing.get(p.id)||existingCodes.get(p.code);
        const x=convert(p,target,rate);
        return matched?{p:{...x,id:String(matched.id)},matched}: {p:x,matched:null};
      });
      setProgress(0,queue.length,'Starting import…');
      const claimed=new Set();
      for(let i=0;i<queue.length&&!stop;i+=IMPORT_CONCURRENCY){
        const chunk=queue.slice(i,i+IMPORT_CONCURRENCY);
        const results=await Promise.allSettled(chunk.map(async item=>{
          const p=item.p;
          if(claimed.has(p.id))throw Error('Multiple imported products match existing ID '+p.id);
          claimed.add(p.id);
          if(item.matched&&mode==='skip')return {status:'skipped'};
          // Keep an already copied R2 image so retries don't re-upload it.
          let outcome={p,status:p.image?'linked':'missing'};
          if(copy&&item.matched?.image&&String(item.matched.image).startsWith(API+'/'))outcome={p:{...p,image:item.matched.image},status:'copied'};
          else if(copy)outcome=await mirrorImage(p);
          await retry(()=>api('/api/products',{method:'POST',body:JSON.stringify(outcome.p)}));
          return {status:'saved',image:outcome.status};
        }));
        results.forEach((r,j)=>{
          if(r.status==='fulfilled'){
            if(r.value.status==='skipped')skipped++;
            else{saved++;if(r.value.image==='copied')copied++;else if(r.value.image==='linked')linked++;else missing++}
          }else errors.push({id:chunk[j].p.id,error:r.reason?.message||String(r.reason)});
          processed++;
        });
        setProgress(processed,queue.length,`${processed.toLocaleString()} / ${queue.length.toLocaleString()} processed · ${saved.toLocaleString()} saved · ${skipped.toLocaleString()} skipped · ${errors.length} errors\nImages: ${linked.toLocaleString()} linked, ${copied.toLocaleString()} copied to R2, ${missing} unavailable.`);
        if(errors.length&&errors.every(e=>/401|403|unauthorized|forbidden|token|password/i.test(e.error))&&errors.length>=3){stop=true;setText('catalogErrors','Authentication failed. Sign in again before resuming.');}
        await pause(90);
      }
      if(errors.length){setText('catalogErrors',errors.slice(0,20).map(e=>e.id+': '+e.error).join('\n')+(errors.length>20?'\n… '+(errors.length-20)+' more':'')+'\nImport again to retry safely; choose Skip matching IDs to skip completed products.');}
      setProgress(processed,queue.length,(stop?'Stopped. ':errors.length?'Finished with errors. ':'Import completed. ')+`${saved.toLocaleString()} saved · ${skipped.toLocaleString()} skipped · ${errors.length} errors.\n${linked.toLocaleString()} image links · ${copied.toLocaleString()} copied photos · ${missing} without image.`);
      await loadAll().catch(e=>setText('catalogErrors',(el('catalogErrors').textContent+'\nRefresh failed: '+e.message).trim()));
    }catch(e){setText('catalogStatus','Import stopped: '+e.message)}
    finally{job=null;setBusy(false)}
  }
  function fingerprint(list){
    // Include the contents, not just count, so a concurrent product edit invalidates a backup.
    return JSON.stringify([...list].sort((a,b)=>String(a.id).localeCompare(String(b.id))));
  }
  function downloadBackup(data){
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url;a.download='aytroun-pre-reset-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  async function prepareReset(){
    if(job)return;job='backup';prepared=null;setBusy(true);
    el('factoryResetFields').classList.add('hidden');el('backupConfirmed').checked=false;el('resetPhrase').value='';el('resetPassword').value='';
    try{
      setText('factoryResetMsg','Reading current store data for the backup…');
      const [p,s,a]=await Promise.all([api('/api/products'),api('/api/settings'),api('/api/areas')]);
      const list=p.products||[];if(!Array.isArray(list))throw Error('Unexpected server catalog format.');
      const data={version:1,exported_at:new Date().toISOString(),products:list,settings:s,areas:a.areas||[]};
      downloadBackup(data);prepared={list,fingerprint:fingerprint(list)};
      el('factoryResetFields').classList.remove('hidden');setText('factoryResetMsg',list.length.toLocaleString()+' product records backed up. Save the file before confirming. No order or R2 image files will be deleted.');
    }catch(e){setText('factoryResetMsg','Backup failed; reset disabled: '+e.message)}
    finally{job=null;setBusy(false)}
  }
  function syncReset(){
    el('runFactoryReset').disabled=Boolean(job)||!prepared||!el('backupConfirmed').checked||el('resetPhrase').value!=='RESET CATALOG'||!el('resetPassword').value;
  }
  async function resetCatalog(){
    if(job||!prepared||!el('backupConfirmed').checked||el('resetPhrase').value!=='RESET CATALOG'||!el('resetPassword').value)return;
    if(!confirm('Permanently delete '+prepared.list.length.toLocaleString()+' product records from the live store? The downloaded backup is required for recovery. Orders, settings, areas and R2 files stay untouched.'))return;
    job='reset';stop=false;setBusy(true);let done=0,deleted=0,failed=[];
    try{
      const password=el('resetPassword').value;el('resetPassword').value='';
      const login=await api('/api/login',{method:'POST',body:JSON.stringify({password})});
      if(!login.token)throw Error('Password verification failed.');
      auth=login.token;localStorage.setItem('aytroun_admin_token',auth);
      const current=(await api('/api/products')).products||[];
      if(fingerprint(current)!==prepared.fingerprint)throw Error('Catalog changed since the backup. Prepare a new backup before reset.');
      const list=prepared.list;
      for(let i=0;i<list.length&&!stop;i+=RESET_CONCURRENCY){
        const chunk=list.slice(i,i+RESET_CONCURRENCY);
        const results=await Promise.allSettled(chunk.map(p=>api('/api/products/'+encodeURIComponent(String(p.id)),{method:'DELETE'})));
        results.forEach((r,j)=>{done++;if(r.status==='fulfilled')deleted++;else failed.push({id:chunk[j].id,error:r.reason?.message||String(r.reason)})});
        setText('factoryResetMsg',`${done.toLocaleString()} / ${list.length.toLocaleString()} processed · ${deleted.toLocaleString()} deleted · ${failed.length} errors.`);
        if(failed.length>=3&&failed.every(e=>/401|403|unauthorized|forbidden|token/i.test(e.error)))stop=true;
        await pause(90);
      }
      const remaining=(await api('/api/products')).products||[];
      setText('factoryResetMsg',(remaining.length?'Reset incomplete. ':'Catalog reset completed. ')+`${deleted.toLocaleString()} deleted; ${remaining.length.toLocaleString()} product records remain.`+(failed.length?'\n'+failed.slice(0,10).map(e=>e.id+': '+e.error).join('\n'):''));
      await loadAll().catch(()=>{});
    }catch(e){setText('factoryResetMsg','Reset stopped: '+e.message)}
    finally{prepared=null;el('factoryResetFields').classList.add('hidden');el('backupConfirmed').checked=false;el('resetPhrase').value='';el('resetPassword').value='';job=null;setBusy(false)}
  }
  el('loadCatalog').onclick=loadSnapshot;el('loadCatalogFile').onclick=loadFile;el('startCatalogImport').onclick=startImport;el('cancelCatalogImport').onclick=()=>{stop=true;el('cancelCatalogImport').disabled=true};
  el('prepareFactoryReset').onclick=prepareReset;el('runFactoryReset').onclick=resetCatalog;el('cancelFactoryReset').onclick=()=>{stop=true;el('cancelFactoryReset').disabled=true};
  for(const id of ['backupConfirmed','resetPhrase','resetPassword'])el(id).addEventListener('input',syncReset);
})();
