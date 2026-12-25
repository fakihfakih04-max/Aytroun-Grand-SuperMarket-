/* Aytroun category/brand grouping: read-only automatic suggestions and explicit
   administrative overrides. No catalog prices, availability, or IDs are changed. */
(function(root){
'use strict';
const PREFIX='aytroun_brand_v1:';
const clean=v=>typeof v==='string'?v.trim().replace(/\s+/g,' ').slice(0,120):'';
const norm=v=>clean(v).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[’'`]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const aliases=new Map(),firstWord=new Map();
const brands=[
 "114 Amatoury","Amalfi","Aroma","Avea","Clear","Cosmaline","Dabdub","Doucy","Dove","Elvive","Gliss","Head & Shoulders","Herbal Essences","Ibiza","Johnson's","L'Oréal","Lagoon","Malizia","MP4","Nanos","Noura","Optimal","Palmolive","Pantene","Pert Plus","Soft Wave","Spartan","Style","Sunsilk","TRESemmé","Ultra Doux","Vatika","Wellplus","Tab",
 "Abido","Joud","Plein Soleil","Domo","Master","Sanita","Quick","Nivea","Deroni","Aruba","Poppins","Candia","Eti","Ülker","Vileda","Colgate","Snips","Mentos","Dairy Khoury","Chupa Chups","Milka","Rexona","Monza","Lux","Tanmia","Gandour","Puidor","Puck","Wooden Bakery","Nescafé","Siblou","Dettol","Barilla","Krikita","Fantasia","Lipton","Maxim's","Horse Head","Dolsi","Darina","Gillette","Sensodyne","Pretty Lady","Private","Elegance","Pain D'Or","Mazola","Gipsy","Cadbury","Maccaw","Nana","Castania","Ariel","Britex","Energizer","Rambo","Vimax","Maggi","Garnier","Happies","Hoco","Koleston","London Dairy","Oreo","Foody's","Carmel","Kinder","Taanayel","Zwan","Pringles","Galaxy","Frumer","Ajax","Jif","Odex","Always","Elsada","Kellogg's","Smeds","Ahmad Tea","X-Tra","Casalina","Omo","Canderel","Divella","Indomie","Maybelline","Persil","Kit Kat","Narta","Miglior Gatto","Biscolata","Uno","Chamain","Iceberg","Maestro","Pril","Vitakraft","Tannour El Asser","Elle","Sante","Laziza","Najjar","Rim","Lotus","Vaseline","Président","Pepsi","Tropicana","Hicell","Loacker","Lifebuoy","Halabi","Haribo","McVitie's","Liban Lait","Nestlé","Barista","Talaya","Bailida","Beesline","Signal","Freez","Tony's Food","Yes","Heinz","Axe","Crest","Mastro","Tiffany","Oui Oui","7Up","Mirinda","Dolly's","Ambi","Bic","Fairy","Naseem","Varta","Cameo","Wrigley's","Nido","Erko","Kwik","Wilco","Bonux","Toulkarem","Monarch","Fitness","Yamama","Freshdays","Pampers","Kiri","L'Exquis","Comfort","Jordina","Septol","Smash","Vexlon","Gullón","Ritaj","Bebeto","Jake","Papadopoulos","Bumble","Prime","Hawa","Rauch","Tora Bika","Lamesa","Foamy","Glade","Selpak","Benina","Chtaura","Cortas","Hershey's","Lay's","KDD","Tsipers","Fruitastic","Lavina","Tannourine","Koteish","Dimex","Duracell","Madar","Rosana","Adidas","Astera","Intesa","Parodontax","Ozmo","Toren","Trident","Danette","Dano","Knorr","Maretti","Nesquik","Red Bull","Vinut","Ghanem","Snickers","Intaj","Sant Dalmai","Geliano","Friskies","Wanpy","Jaguar","Maxon","Mounir","Mr.Bite","Piccadeli","Takis","Farhat Bakery","Rimas","Kaval","Val","Zott","Joocyz","Häagen-Dazs","Hayat","Viola","Davidoff","Afia","Aromate","Panzani","Pomi","Labora","Kidsmania","7 Days","Bazooka","Edita","Good Care","Baby Care","Baby Dreams","Deli","Bong","Leen Taanayel","Libano","Lurpak","Nadec","Picon","Bronto","Mogu","Sohat","Twinings","Acup","Magnum","Twix","Arix","Cleando","Casademont","Madrange","Cedars","Santiveri","Clipp","Racer","Whiskas","Britannia","Dands","Lindt","Midi","Nutella","Bihar","Romy","Bonjus","Kassatly","Bounty","Downy","Eveready","Harpic","Pledge","Smac","Soupline","Tide","Varex","Elpozo","Nadural","Polca","Serrano","Kikkoman","Saifan","Taqa","Carefree","Chamsa","Felix","Proline","Balocco","Beyk'z","Bonucci","Clorets","Dexter","Elephant","Galler","Krix","Maxello","Omypop","Reese's","Shoogy","Smint","Tayas","Loulou","Silastic","Alpro","Milco","Bavaria","Gatorade","Kiyan","Luna","Pacha","Rindo","Sirma","Starbucks","Mars","Pakfish","3P","Aora","Brio","Ceraria","Flash","Hazimco","Somoplast","Vanish","Zeina","Didio","Leoncini","Elphy","Jolly","Pastarotti","Toumour","777","Domelia","Listerine","Veet","Neu","Bahlsen","Balconi","Bono","Cavendish","Halls","Jabal","Kagi","Kinnerton","Lu","M&M","Mattino","Ringo","Snakdip","Toblerone","Al Forno","Al Taghziah","Adamino","Boursin","Cow Best","Grand'Or","Abdelnour","Dayaatna","Rich Bake","Valentina","Sunwhite","Sohat","Libby's","Schweppes","Coca-Cola","Fanta","Sprite","Danone","Philadelphia","Almarai","Mermaid","Anchor","Aptamil","Huggies","Tefal","Finish","Mr. Proper"
];
function register(alias,canonical){
 const k=norm(alias);if(!k)return;
 aliases.set(k,canonical);const f=k.split(' ')[0];let list=firstWord.get(f);
 if(!list)firstWord.set(f,list=[]);
 if(!list.some(r=>r.key===k))list.push({key:k,canonical});
}
for(const b of brands)register(b,b);
for(const [a,b] of Object.entries({
 "Amatoury":"114 Amatoury","114":"114 Amatoury","Head And Shoulders":"Head & Shoulders","Head Shoulders":"Head & Shoulders","H&S":"Head & Shoulders","Herbal Essence":"Herbal Essences","Johnsons":"Johnson's","Johnson":"Johnson's","Loreal":"L'Oréal","L Oreal":"L'Oréal","L'oreal Elvive":"Elvive","Loreal Elvive":"Elvive","Malizzia":"Malizia","Softwave":"Soft Wave","UltraDoux":"Ultra Doux","Tresemme":"TRESemmé","Pert":"Pert Plus","Ulker":"Ülker","Nescafe":"Nescafé","Nestle":"Nestlé","Mcvities":"McVitie's","Ghandour":"Gandour","Chn":"CHN","Leentaanayel":"Leen Taanayel","Chtoura":"Chtaura","Tony 'S Food":"Tony's Food","Dairy Khoury":"Dairy Khoury","Kelloggs":"Kellogg's","Maxims":"Maxim's","دوف":"Dove","بانتين":"Pantene","كلير":"Clear","صانسيلك":"Sunsilk","هيد اند شولدرز":"Head & Shoulders","هيد أند شولدرز":"Head & Shoulders","نيفيا":"Nivea","أماتوري":"114 Amatoury","كوزمالين":"Cosmaline"
}))register(a,b);
for(const list of firstWord.values())list.sort((a,b)=>b.key.length-a.key.length);
const nameCache=new Map();
function infer(name){
 const n=norm(name);if(!n)return '';
 if(nameCache.has(n))return nameCache.get(n);
 let result='';const options=firstWord.get(n.split(' ')[0])||[];
 for(const r of options)if(n===r.key||n.startsWith(r.key+' ')){result=r.canonical;break}
 if(nameCache.size>=20000)nameCache.clear();
 nameCache.set(n,result);return result;
}
function canonical(value){const s=clean(value);return aliases.get(norm(s))||s}
const settingKey=id=>PREFIX+String(id);
function label(p,settings={}){
 if(!p)return '';
 const k=settingKey(p.id);
 if(Object.prototype.hasOwnProperty.call(settings,k))return canonical(settings[k]);
 for(const v of [p.brand,p.brand_name,p.brandName,p.manufacturer]){if(clean(v))return canonical(v)}
 return infer(p.name);
}
const key=v=>norm(v)?'brand:'+norm(v):'unbranded';
function groups(rows,settings={}){
 const map=new Map();
 for(const p of rows){const b=label(p,settings),k=key(b);if(!map.has(k))map.set(k,{key:k,label:b,count:0});map.get(k).count++}
 return [...map.values()].sort((a,b)=>a.key==='unbranded'?1:b.key==='unbranded'?-1:a.label.localeCompare(b.label,undefined,{sensitivity:'base',numeric:true}));
}
function copyOverrides(target,source){
 let changed=false;
 for(const k of Object.keys(target))if(k.startsWith(PREFIX)&&!Object.prototype.hasOwnProperty.call(source,k)){delete target[k];changed=true}
 for(const k of Object.keys(source))if(k.startsWith(PREFIX)&&target[k]!==source[k]){target[k]=source[k];changed=true}
 return changed;
}
root.AytrounBrands={clean,infer,label,key,groups,settingKey,copyOverrides};
})(typeof globalThis!=='undefined'?globalThis:window);

// Product photo overrides: backward-compatible URLs and verified HD chunks.
(function(root){
 'use strict';
 const PREFIX='aytroun_photo_v1:', HD='aytroun_photo_hd_v1:', PART='aytroun_photo_part_v1:';
 const key=id=>PREFIX+String(id);
 const manifestKey=id=>HD+String(id);
 const partKey=(id,token,n)=>PART+encodeURIComponent(String(id))+':'+token+':'+n;
 function manifest(id,settings){
  try{const m=JSON.parse(settings[manifestKey(id)]||'null');return m&&/^[a-z0-9-]{8,64}$/i.test(m.token)&&Number.isInteger(m.count)&&m.count>0&&m.count<=32&&Number.isInteger(m.length)&&m.length>0&&m.length<=180000?m:null}catch{return null}
 }
 function hdImage(id,settings){
  const m=manifest(id,settings);if(!m)return '';
  const pieces=[];for(let i=0;i<m.count;i++){const v=settings[partKey(id,m.token,i)];if(typeof v!=='string'||!v||v.length>7000)return '';pieces.push(v)}
  const v=pieces.join('');return v.length===m.length&&/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(v)?v:'';
 }
 const hasOverride=(id,s)=>!!hdImage(id,s)||Object.prototype.hasOwnProperty.call(s,key(id));
 const stored=(p,s={})=>hdImage(p.id,s)||(Object.prototype.hasOwnProperty.call(s,key(p.id))?String(s[key(p.id)]??''):String(p.image||''));
 const url=(v,api)=>v==='__NO_IMAGE__'?'':v.startsWith('/media/')?String(api||'').replace(/\/$/,'')+v:v;
 const match=k=>k.startsWith(PREFIX)||k.startsWith(HD)||k.startsWith(PART);
 function copyOverrides(target,source){
  let changed=false;
  for(const k of Object.keys(target))if(match(k)&&!Object.prototype.hasOwnProperty.call(source,k)){delete target[k];changed=true}
  for(const k of Object.keys(source))if(match(k)&&target[k]!==source[k]){target[k]=source[k];changed=true}
  return changed;
 }
 root.AytrounPhotos={key,manifestKey,partKey,manifest,hdImage,hasOverride,stored,url,copyOverrides};
})(typeof globalThis!=='undefined'?globalThis:window);
