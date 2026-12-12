/** Inventory catalog: brand -> model -> part browsing and a product editor laid out like the public
 * product page. Source products in the staging catalog (READ) are read, never written. Edits are an
 * overlay in OPS (ops_catalog_product_edits) with one history row and one audit event per changed
 * field, and every save becomes a change set in ops_catalog_publish_queue with status pending_publish.
 * Publishing to the website is a separate step that stays disabled: settings.website_sync_enabled
 * defaults to false, the portal has no control that turns it on, and no website target is bound.
 */
import { rank } from './data.js';
import { SOURCE_COLUMNS } from './schema.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const READ_RANK=2;
export const SYNC_NOTICE='Website sync is off until the owner approves it. Saved edits stay in the operations database as pending changes; the public website is not changed.';
const STORAGE_MESSAGE='Inventory editing storage is unavailable. Apply inventory-schema.sql to the operations database.';
const INDEX_BATCH=200;
const PAGE_SIZE=24;
export const CONDITIONS=Object.freeze(['used','new','refurbished','remanufactured']);
export const LISTING_STATUSES=Object.freeze(['draft','published','archived']);
export const AVAILABILITY=Object.freeze(['in_stock','out_of_stock','backorder']);
export const SALES_MODES=Object.freeze(['buy_now','quote']);
export const DEFAULTS=Object.freeze({warranty:'90 Days',shipping_label:'$240 flat-rate shipping per part',handling:'Ships in 1-2 business days'});
export const INVENTORY_TABS=Object.freeze([['overview','Overview'],['pricing','Pricing & stock'],['fitment','Fitment'],['specs','Specifications'],['images','Images'],['shipping','Shipping & warranty'],['website','SEO & website'],['history','Change history']]);
const MONEY_MAX=100000000;
/** Every editable product value. Keys match the staging products columns where one exists, so a later
 * approved publish step can map them without guessing. System columns (id, created/updated/published
 * timestamps, created_by, config_key) are shown read-only. */
export const INVENTORY_FIELDS=Object.freeze([
 {key:'name',label:'Title',tab:'overview',type:'text',min:2,max:200,required:true},
 {key:'part_type',label:'Part type',tab:'overview',type:'text',max:80},
 {key:'category_id',label:'Category',tab:'overview',type:'ref',ref:'categories'},
 {key:'subcategory_id',label:'Subcategory',tab:'overview',type:'ref',ref:'categories'},
 {key:'brand_id',label:'Part brand',tab:'overview',type:'ref',ref:'brands'},
 {key:'condition',label:'Condition',tab:'overview',type:'select',options:CONDITIONS},
 {key:'status',label:'Listing status',tab:'overview',type:'select',options:LISTING_STATUSES},
 {key:'is_featured',label:'Featured product',tab:'overview',type:'boolean'},
 {key:'short_description',label:'Short description',tab:'overview',type:'text',max:500},
 {key:'description',label:'Description',tab:'overview',type:'textarea',max:8000},
 {key:'price_cents',label:'Price',tab:'pricing',type:'money',nullable:true},
 {key:'compare_at_cents',label:'Compare-at (was) price',tab:'pricing',type:'money',nullable:true},
 {key:'cost_cents',label:'Cost',tab:'pricing',type:'money',nullable:true,minRank:3},
 {key:'sales_mode',label:'Sales mode',tab:'pricing',type:'select',options:SALES_MODES},
 {key:'tier_saver_cents',label:'Saver tier (higher mileage)',tab:'pricing',type:'money',nullable:true},
 {key:'tier_standard_cents',label:'Standard tier',tab:'pricing',type:'money',nullable:true},
 {key:'tier_premium_cents',label:'Premium tier (lowest mileage)',tab:'pricing',type:'money',nullable:true},
 {key:'currency',label:'Currency',tab:'pricing',type:'select',options:['USD']},
 {key:'tax_class',label:'Tax class',tab:'pricing',type:'text',max:40},
 {key:'sale_starts_at',label:'Sale starts',tab:'pricing',type:'date',nullable:true},
 {key:'sale_ends_at',label:'Sale ends',tab:'pricing',type:'date',nullable:true},
 {key:'track_inventory',label:'Track inventory',tab:'pricing',type:'boolean'},
 {key:'stock_qty',label:'Stock quantity',tab:'pricing',type:'integer',min:0,max:100000,nullable:true},
 {key:'low_stock_threshold',label:'Low-stock alert at',tab:'pricing',type:'integer',min:0,max:100000,nullable:true},
 {key:'availability',label:'Availability',tab:'pricing',type:'select',options:AVAILABILITY},
 {key:'location',label:'Warehouse location',tab:'pricing',type:'text',max:120},
 {key:'supplier_id',label:'Supplier',tab:'pricing',type:'ref',ref:'suppliers'},
 {key:'make',label:'Make',tab:'fitment',type:'text',min:1,max:60,required:true},
 {key:'model',label:'Model',tab:'fitment',type:'text',max:80},
 {key:'year_from',label:'Year from',tab:'fitment',type:'integer',min:1900,max:2100,nullable:true},
 {key:'year_to',label:'Year to',tab:'fitment',type:'integer',min:1900,max:2100,nullable:true},
 {key:'compatibility',label:'Fits (shown on the website)',tab:'fitment',type:'text',max:300},
 {key:'fitment_notes',label:'Fitment notes (engine, trim, position)',tab:'fitment',type:'textarea',max:1000},
 {key:'engine_code',label:'Engine code',tab:'fitment',type:'text',max:80},
 {key:'transmission_code',label:'Transmission code',tab:'fitment',type:'text',max:80},
 {key:'transmission_type',label:'Transmission type',tab:'fitment',type:'text',max:80},
 {key:'fuel_type',label:'Fuel type',tab:'fitment',type:'text',max:80},
 {key:'mileage_km',label:'Mileage (km)',tab:'fitment',type:'integer',min:0,max:2000000,nullable:true},
 {key:'sku',label:'SKU',tab:'specs',type:'text',max:120},
 {key:'oem_part_number',label:'OEM part number',tab:'specs',type:'text',max:120},
 {key:'mfr_part_number',label:'Manufacturer part number',tab:'specs',type:'text',max:120},
 {key:'specs',label:'Specifications',tab:'specs',type:'specs'},
 {key:'images',label:'Image gallery',tab:'images',type:'images'},
 {key:'warranty',label:'Warranty',tab:'shipping',type:'text',max:80},
 {key:'shipping_label',label:'Shipping',tab:'shipping',type:'text',max:120},
 {key:'weight_grams',label:'Shipping weight (grams)',tab:'shipping',type:'integer',min:0,max:2000000,nullable:true},
 {key:'handling_days',label:'Handling time (business days)',tab:'shipping',type:'integer',min:0,max:60,nullable:true},
 {key:'shipping_note',label:'Shipping note',tab:'shipping',type:'textarea',max:1000},
 {key:'slug',label:'Website URL slug',tab:'website',type:'slug',max:200,required:true},
 {key:'meta_title',label:'Search title',tab:'website',type:'text',max:160},
 {key:'meta_description',label:'Search description',tab:'website',type:'textarea',max:320},
 {key:'exclude_from_feed',label:'Exclude from shopping feed',tab:'website',type:'boolean'},
]);
const FIELD=new Map(INVENTORY_FIELDS.map(field=>[field.key,field]));
const SYSTEM_COLUMNS=['id','created_by','created_at','updated_at','published_at','config_key'];
const PRODUCT_COLUMNS=SOURCE_COLUMNS.products.map(column=>column.key);
const MAKES=['Acura','Alfa Romeo','AMC','Aston Martin','Audi','Austin','BMW','Buick','Cadillac','Chevrolet','Chrysler','Daewoo','Daihatsu','Dodge','Eagle','Fiat','Ford','Genesis','Geo','GMC','Honda','Hummer','Hyundai','Infiniti','Isuzu','Jaguar','Jeep','Kia','Land Rover','Lexus','Lincoln','Mazda','Mercedes-Benz','Mercury','Mini','Mitsubishi','Nissan','Oldsmobile','Opel','Peugeot','Plymouth','Pontiac','Porsche','Ram','Renault','Saab','Saturn','Scion','Smart','Subaru','Suzuki','Tesla','Toyota','Triumph','Volkswagen','Volvo'];
const MAKE_ALIASES={'chevy':'Chevrolet','vw':'Volkswagen','mercedes':'Mercedes-Benz','mercedes benz':'Mercedes-Benz','landrover':'Land Rover'};
const PART_WORDS=['transfer case','differential','transmission','engine','axle assembly','axle','turbocharger','alternator','starter','radiator','steering rack','ecu','cylinder head','long block','short block'];

function issue(message,status=400,code='INVENTORY_INVALID_REQUEST'){const error=new Error(message);error.status=status;error.code=code;error.inventory=true;throw error;}
function actor(user){if(!user||typeof user.id!=='string'||!user.id||user.id.length>200)issue('Sign in to use the inventory workspace.',401,'INVENTORY_UNAUTHORIZED');if(rank(user)<READ_RANK)issue('Your role cannot access the inventory workspace.',403,'INVENTORY_FORBIDDEN');}
function object(value){return !!value&&typeof value==='object'&&!Array.isArray(value);}
function fields(value,allowed){if(!object(value)||Object.keys(value).some(key=>!allowed.includes(key)))issue('This request contains unsupported fields.');}
function identifier(value){if(typeof value!=='string'||!UUID.test(value))issue('A valid request reference is required.');return value.toLowerCase();}
function revisionValue(value){if(!Number.isSafeInteger(value)||value<0||value>=2147483647)issue('Reload the product before saving.');return value;}
export function productKey(value){if(typeof value!=='string'||!value||value.length>200||/[\u0000-\u001f\u007f]/.test(value))issue('Choose a valid product reference.');return value;}
function storage(error){if(error?.inventory)throw error;issue(STORAGE_MESSAGE,503,'INVENTORY_STORAGE_UNAVAILABLE');}
async function first(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return await env.OPS.prepare(sql).bind(...params).first();}catch(error){storage(error);}}
async function all(env,sql,params=[]){try{if(typeof env?.OPS?.prepare!=='function')throw 0;return (await env.OPS.prepare(sql).bind(...params).all()).results||[];}catch(error){storage(error);}}
async function source(env,sql,params=[]){try{if(typeof env?.READ?.prepare!=='function')throw 0;return (await env.READ.prepare(sql).bind(...params).all()).results||[];}catch{issue('The staging catalog could not be read. Try again after the connection is restored.',503,'INVENTORY_SOURCE_UNAVAILABLE');}}
/** Optional lookups (fitment, images, specs, reference lists, team membership) degrade to null. */
async function optional(db,sql,params=[]){try{if(typeof db?.prepare!=='function')return null;return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}}
async function verify(user,verifySession){
 if(typeof verifySession!=='function')issue('Your current sign-in must be verified before saving.',401,'INVENTORY_SESSION_CHANGED');
 const current=await verifySession();actor(current);
 if(current.id!==user.id||current.role!==user.role)issue('Your account or role changed. Reload before saving.',403,'INVENTORY_SESSION_CHANGED');
}
const clean=value=>typeof value==='string'?value.trim():value===null||value===undefined?'':String(value).trim();
const intOrNull=value=>value===null||value===undefined||value===''||!Number.isFinite(Number(value))?null:Math.round(Number(value));
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
export function slugify(value){return clean(value).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,120);}
function money(cents){if(cents===null||cents===undefined)return 'not set';return '$'+(Number(cents)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}

/** Public image URLs only: https with a real host, or a site image path. The portal never fetches them. */
export function isProductImageUrl(value){
 if(typeof value!=='string'||!value||value.length>2048||/[\s\\\u0000-\u001f\u007f]/.test(value))return false;
 if(value.startsWith('/'))return /^\/(?:product-images|images|uploads)\/[A-Za-z0-9_./-]+\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(value)&&!value.includes('..');
 try{const url=new URL(value),host=url.hostname.toLowerCase().replace(/\.$/,'');return url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&(!url.port||url.port==='443')&&host.includes('.')&&!host.endsWith('.localhost')&&!host.endsWith('.local')&&!/^\d+(?:\.\d+){3}$/.test(host)&&!host.startsWith('[');}catch{return false;}
}

/** Make, model, year and part type from a catalog title such as "1997 Acura CL Engine - 2.2L ...",
 * the same shape the website derives its brand and model pages from. Returns {} when unsure. */
export function deriveFromName(name,knownMakes=[]){
 const head=clean(name).split(' - ')[0];if(!head)return {};
 const yearMatch=head.match(/^(\d{4})\s+/),year=yearMatch&&Number(yearMatch[1])>=1900&&Number(yearMatch[1])<=2100?Number(yearMatch[1]):null;
 let rest=yearMatch?head.slice(yearMatch[0].length):head,partType='';
 const lowerRest=rest.toLowerCase();
 for(const word of PART_WORDS){if(lowerRest.endsWith(' '+word)){partType=word.replace(/\b\w/g,c=>c.toUpperCase());rest=rest.slice(0,rest.length-word.length).trim();break;}}
 const candidates=[...new Set([...knownMakes.filter(x=>typeof x==='string'&&x.trim()),...MAKES,...Object.keys(MAKE_ALIASES)])].sort((a,b)=>b.length-a.length);
 const lower=rest.toLowerCase();let make='',model='';
 const found=candidates.find(item=>lower===item.toLowerCase()||lower.startsWith(item.toLowerCase()+' '));
 if(found){make=MAKE_ALIASES[found.toLowerCase()]||MAKES.find(item=>item.toLowerCase()===found.toLowerCase())||found;model=rest.slice(found.length).trim();if(/^benz\s/i.test(model))model=model.slice(5).trim();}
 else if(year){const words=rest.split(/\s+/).filter(Boolean);if(words.length>=2){make=words[0];model=words.slice(1).join(' ');}}
 if(!partType){const tail=head.toLowerCase();partType=/\btransmission\b/.test(tail)?'Transmission':/\bengine\b/.test(tail)?'Engine':'';}
 return {make,model,year,partType};
}

function normalizeAvailability(value,qty){
 const text=clean(value).toLowerCase().replace(/[\s-]+/g,'_');
 if(qty===0)return 'out_of_stock';
 if(AVAILABILITY.includes(text))return text;
 if(text.includes('out'))return 'out_of_stock';if(text.includes('back'))return 'backorder';
 return 'in_stock';
}
function normalizeCondition(value){const text=clean(value).toLowerCase();return CONDITIONS.find(item=>text.startsWith(item))||text||'used';}
function dateOnly(value){const text=clean(value);return /^\d{4}-\d{2}-\d{2}/.test(text)?text.slice(0,10):null;}

/** The website-facing values of a source product before any portal edit. */
export function sourceValues(bundle){
 const p=bundle.product||{},fit=(bundle.fitments||[])[0]||{},derived=deriveFromName(p.name,bundle.makes||[]);
 const category=(bundle.categories||[]).find(row=>String(row.id)===String(p.category_id));
 const brand=(bundle.brands||[]).find(row=>String(row.id)===String(p.brand_id));
 const qty=intOrNull(p.stock_qty),price=intOrNull(p.price_cents);
 const images=[...new Set((bundle.images||[]).map(row=>clean(row.url)).filter(isProductImageUrl))].slice(0,8);
 const notes=[fit.engine,fit.trim,fit.position,fit.notes].map(clean).filter(Boolean).join(' · ');
 const make=clean(fit.make_name)||derived.make||clean(brand?.name)||'';
 const yearFrom=intOrNull(fit.year_from)??derived.year??null,yearTo=intOrNull(fit.year_to)??derived.year??yearFrom;
 return {
  name:clean(p.name),part_type:clean(category?.name)||derived.partType||'',category_id:p.category_id??null,subcategory_id:p.subcategory_id??null,brand_id:p.brand_id??null,
  condition:normalizeCondition(p.condition),status:clean(p.status)||'draft',is_featured:Number(p.is_featured)===1,short_description:clean(p.short_description),description:clean(p.description),
  price_cents:price,compare_at_cents:intOrNull(p.compare_at_cents),cost_cents:intOrNull(p.cost_cents),sales_mode:price&&price>0?'buy_now':'quote',
  tier_saver_cents:null,tier_standard_cents:null,tier_premium_cents:null,currency:clean(p.currency).toUpperCase()||'USD',tax_class:clean(p.tax_class),
  sale_starts_at:dateOnly(p.sale_starts_at),sale_ends_at:dateOnly(p.sale_ends_at),track_inventory:p.track_inventory===null||p.track_inventory===undefined?true:Number(p.track_inventory)===1,
  stock_qty:qty,low_stock_threshold:intOrNull(p.low_stock_threshold),availability:normalizeAvailability(p.availability,qty),location:clean(p.location),supplier_id:p.supplier_id??null,
  make,model:clean(fit.model_name)||derived.model||'',year_from:yearFrom,year_to:yearTo,compatibility:'',fitment_notes:notes,
  engine_code:clean(p.engine_code)||clean(fit.engine),transmission_code:clean(p.transmission_code),transmission_type:clean(p.transmission_type),fuel_type:clean(p.fuel_type),mileage_km:intOrNull(p.mileage_km),
  sku:clean(p.sku),oem_part_number:clean(p.oem_part_number),mfr_part_number:clean(p.mfr_part_number),
  specs:(bundle.specs||[]).map(row=>({name:clean(row.name).slice(0,80),value:clean(row.value).slice(0,300)})).filter(row=>row.name&&row.value).slice(0,40),
  images,warranty:clean(p.warranty)||DEFAULTS.warranty,shipping_label:DEFAULTS.shipping_label,weight_grams:intOrNull(p.weight_grams),handling_days:null,shipping_note:'',
  slug:clean(p.slug)||slugify(p.name)||slugify(p.id),meta_title:'',meta_description:'',exclude_from_feed:false,
 };
}
function parseOverlay(row){if(!row)return {};try{const value=JSON.parse(row.values_json||'{}');return object(value)?Object.fromEntries(Object.entries(value).filter(([key])=>FIELD.has(key))):{};}catch{return {};}}

/* ---------- permissions ---------- */
/** Admins and members of the buying team (team oversight or department membership) may edit. */
export async function inventoryAccess(env,user){
 if(!user||rank(user)<READ_RANK)return {canRead:false,canEdit:false,canRefreshIndex:false,via:''};
 if(rank(user)>=4)return {canRead:true,canEdit:true,canRefreshIndex:true,via:'admin'};
 const [team,department]=await Promise.all([
  optional(env.OPS,"SELECT 1 AS member FROM ops_team_members WHERE user_id=? AND team='buying' LIMIT 1",[user.id]),
  optional(env.OPS,"SELECT 1 AS member FROM ops_department_members WHERE user_id=? AND department='buying' LIMIT 1",[user.id])]);
 const buying=!!(team?.length||department?.length);
 return {canRead:true,canEdit:buying,canRefreshIndex:buying||rank(user)>=3,via:buying?'buying':''};
}
async function syncState(env){
 const rows=await optional(env.OPS,"SELECT value FROM settings WHERE key='website_sync_enabled'");
 // Anything other than the exact approved value keeps the sync off.
 return {enabled:rows?.[0]?.value==='true',configured:false,notice:SYNC_NOTICE};
}
export async function inventoryMeta(env,user){
 const access=await inventoryAccess(env,user);if(!access.canRead)return {canRead:false,canEdit:false};
 const sync=await syncState(env);
 return {canRead:true,canEdit:access.canEdit,canRefreshIndex:access.canRefreshIndex,editRule:'Administrators and the buying team can edit products. Everyone else with inventory access can view.',websiteSync:{enabled:sync.enabled,notice:SYNC_NOTICE}};
}
function visibleFields(user){return INVENTORY_FIELDS.filter(field=>!field.minRank||rank(user)>=field.minRank);}
function hidePrivate(values,user){if(rank(user)>=3)return values;const copy={...values};delete copy.cost_cents;return copy;}

/* ---------- validation ---------- */
const CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function normalizeField(def,raw){
 const fail=message=>issue(`${def.label}: ${message}`);
 if(def.nullable&&(raw===null||raw===''))return null;
 switch(def.type){
  case 'text':case 'textarea':{
   if(typeof raw!=='string')fail('enter text.');const value=raw.trim();
   if(CONTROL.test(value)||(def.type==='text'&&/[\r\n]/.test(value)))fail('remove unsupported control characters.');
   if(value.length>def.max)fail(`use at most ${def.max} characters.`);if((def.required||def.min)&&value.length<(def.min||1))fail(`enter at least ${def.min||1} character${(def.min||1)===1?"":"s"}.`);
   return value;}
  case 'slug':{if(typeof raw!=='string')fail('enter a URL slug.');const value=raw.trim().toLowerCase();if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)||value.length>def.max)fail('use lowercase letters, numbers and single hyphens.');return value;}
  case 'select':{if(typeof raw!=='string'||!def.options.includes(raw))fail('choose a listed option.');return raw;}
  case 'boolean':{if(typeof raw!=='boolean')fail('choose yes or no.');return raw;}
  case 'money':{if(!Number.isSafeInteger(raw)||raw<0||raw>MONEY_MAX)fail('enter an amount from $0 to $1,000,000 with at most two decimals.');return raw;}
  case 'integer':{if(!Number.isSafeInteger(raw)||raw<def.min||raw>def.max)fail(`enter a whole number from ${def.min} to ${def.max}.`);return raw;}
  case 'date':{if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(raw)||Number.isNaN(Date.parse(raw+'T00:00:00Z'))||new Date(raw+'T00:00:00Z').toISOString().slice(0,10)!==raw)fail('enter a valid date.');return raw;}
  case 'ref':{if(raw===null||raw==='')return null;if(typeof raw!=='string'||raw.length>200||CONTROL.test(raw)||/[\r\n]/.test(raw))fail('choose a listed option.');return raw;}
  case 'images':{
   if(!Array.isArray(raw)||raw.length>8)fail('add up to 8 image URLs.');
   const list=raw.map(item=>typeof item==='string'?item.trim():item);
   if(list.some(item=>!isProductImageUrl(item)))fail('use public https image URLs or a site image path.');
   if(new Set(list).size!==list.length)fail('remove duplicate images.');return list;}
  case 'specs':{
   if(!Array.isArray(raw)||raw.length>40)fail('add up to 40 specification rows.');
   const list=raw.map(row=>{if(!object(row)||Object.keys(row).some(key=>!['name','value'].includes(key))||typeof row.name!=='string'||typeof row.value!=='string')fail('each row needs a name and a value.');const name=row.name.trim(),value=row.value.trim();if(!name||!value||name.length>80||value.length>300||CONTROL.test(name+value)||/[\r\n]/.test(name+value))fail('names up to 80 and values up to 300 characters, on one line.');return {name,value};});
   if(new Set(list.map(row=>row.name.toLowerCase())).size!==list.length)fail('each specification name must be unique.');return list;}
 }
 fail('this field cannot be edited.');
}
/** Rules that involve more than one field, checked on the values the product would have after the save. */
export function crossCheck(after,changed){
 const touched=(...keys)=>keys.some(key=>changed.includes(key));
 if(touched('year_from','year_to')&&after.year_from!==null&&after.year_to!==null&&after.year_from>after.year_to)issue('Fitment: the first year must not be after the last year.');
 if(touched('sale_starts_at','sale_ends_at')&&after.sale_starts_at&&after.sale_ends_at&&after.sale_ends_at<after.sale_starts_at)issue('Pricing: the sale must end on or after its start date.');
 if(touched('availability','stock_qty')&&after.stock_qty===0&&after.availability==='in_stock')issue('Stock: a zero quantity cannot be marked in stock.');
 if(touched('price_cents','compare_at_cents')&&after.compare_at_cents!==null&&after.price_cents!==null&&after.compare_at_cents<=after.price_cents)issue('Pricing: the compare-at price must be higher than the price.');
 if(touched('sales_mode','price_cents')&&after.sales_mode==='buy_now'&&!(after.price_cents>0))issue('Pricing: Buy now needs a price above $0. Use Quote only for parts without a price.');
 const tiers=[after.tier_saver_cents,after.tier_standard_cents,after.tier_premium_cents];
 if(touched('tier_saver_cents','tier_standard_cents','tier_premium_cents')){const set=tiers.filter(value=>value!==null);for(let i=1;i<set.length;i++)if(set[i]<set[i-1])issue('Pricing: mileage tiers go from Saver (lowest price) to Premium (highest price).');}
}
async function checkReferences(env,normalized){
 for(const key of ['category_id','subcategory_id','brand_id','supplier_id']){
  const value=normalized[key];if(value===undefined||value===null)continue;
  const table=FIELD.get(key).ref,found=await optional(env.READ,`SELECT id FROM ${table} WHERE id=? LIMIT 1`,[value]);
  if(found&&!found.length)issue(`${FIELD.get(key).label}: choose a listed option.`);
 }
}

/* ---------- source loading ---------- */
const READ_COLUMNS=PRODUCT_COLUMNS.map(key=>'"'+key+'"').join(',');
async function referenceLists(env){
 const [categories,brands,makes,suppliers]=await Promise.all([
  optional(env.READ,'SELECT id,name,parent_id FROM categories ORDER BY sort_order,name LIMIT 500'),
  optional(env.READ,'SELECT id,name FROM brands ORDER BY name LIMIT 500'),
  optional(env.READ,'SELECT id,name,slug FROM vehicle_makes ORDER BY name LIMIT 500'),
  optional(env.READ,'SELECT id,name FROM suppliers ORDER BY name LIMIT 500')]);
 return {categories:categories||[],brands:brands||[],makes:makes||[],suppliers:suppliers||[]};
}
async function loadProduct(env,id,refs){
 const found=await source(env,`SELECT ${READ_COLUMNS} FROM products WHERE id=? LIMIT 1`,[id]);
 if(!found.length)issue('This product was not found in the staging catalog.',404,'INVENTORY_NOT_FOUND');
 const [fitments,images,specs]=await Promise.all([
  optional(env.READ,'SELECT f.year_from,f.year_to,f.engine,f.trim,f.position,f.notes,vm.name AS make_name,vmo.name AS model_name FROM product_fitments f LEFT JOIN vehicle_makes vm ON vm.id=f.make_id LEFT JOIN vehicle_models vmo ON vmo.id=f.model_id WHERE f.product_id=? ORDER BY f.id LIMIT 50',[id]),
  optional(env.READ,'SELECT url FROM product_images WHERE product_id=? ORDER BY is_primary DESC,sort_order,id LIMIT 20',[id]),
  optional(env.READ,'SELECT name,value FROM product_specs WHERE product_id=? ORDER BY sort_order,id LIMIT 60',[id])]);
 return {product:found[0],fitments:fitments||[],images:images||[],specs:specs||[],categories:refs.categories,brands:refs.brands,makes:refs.makes.map(row=>row.name)};
}
function historyEntry(row){let previous=null,next=null;try{previous=JSON.parse(row.old_json);next=JSON.parse(row.new_json);}catch{}return {id:row.id,field:row.field,label:FIELD.get(row.field)?.label||row.field,old:previous,new:next,revision:Number(row.revision),actorName:row.actor_name,actorRole:row.actor_role,at:row.created_at};}

async function productView(env,user,id,access){
 const refs=await referenceLists(env);
 const bundle=await loadProduct(env,id,refs);
 const [overlayRow,history,pending,sync]=await Promise.all([
  first(env,'SELECT values_json,revision,updated_name,updated_at FROM ops_catalog_product_edits WHERE product_id=?',[id]),
  all(env,'SELECT * FROM ops_catalog_field_history WHERE product_id=? ORDER BY created_at DESC,id LIMIT 200',[id]),
  all(env,"SELECT id,revision,changes_json,created_name,created_at FROM ops_catalog_publish_queue WHERE product_id=? AND status='pending_publish' ORDER BY created_at DESC LIMIT 50",[id]),
  syncState(env)]);
 const base=sourceValues(bundle),saved=parseOverlay(overlayRow),values={...base,...saved},p=bundle.product;
 const allowed=new Set(visibleFields(user).map(field=>field.key));
 const pendingItems=pending.map(row=>{let changes=[];try{changes=JSON.parse(row.changes_json);}catch{}return {id:row.id,revision:Number(row.revision),createdName:row.created_name,createdAt:row.created_at,fields:changes.map(change=>change.field).filter(key=>allowed.has(key))};});
 return {ok:true,id,revision:overlayRow?Number(overlayRow.revision):0,lastEditedBy:overlayRow?.updated_name||'',lastEditedAt:overlayRow?.updated_at||null,
  values:hidePrivate(values,user),source:hidePrivate(base,user),edited:Object.keys(saved).filter(key=>allowed.has(key)),
  fields:visibleFields(user),tabs:INVENTORY_TABS,
  options:{categories:refs.categories.map(row=>({id:String(row.id),name:clean(row.name)||String(row.id),parentId:row.parent_id??null})),brands:refs.brands.map(row=>({id:String(row.id),name:clean(row.name)||String(row.id)})),suppliers:refs.suppliers.map(row=>({id:String(row.id),name:clean(row.name)||String(row.id)})),makes:[...new Set([...refs.makes.map(row=>clean(row.name)).filter(Boolean),...MAKES])].sort((a,b)=>a.localeCompare(b))},
  history:history.filter(row=>allowed.has(row.field)).map(historyEntry),
  pending:{count:pendingItems.length,items:pendingItems},
  system:Object.fromEntries(SYSTEM_COLUMNS.map(key=>[key,p[key]??null])),
  website:{path:`/brands/${slugify(values.make)||'unassigned'}/${values.slug}`,makeSlug:slugify(values.make)||'unassigned',modelSlug:slugify(values.model)||'other'},
  defaults:DEFAULTS,canEdit:access.canEdit,websiteSync:sync};
}
export async function getInventoryProduct(env,user,id){
 actor(user);id=productKey(id);
 return productView(env,user,id,await inventoryAccess(env,user));
}

/* ---------- browse index ---------- */
export function indexRow(id,values,edited,runId,time){
 const make=clean(values.make)||'Unassigned',model=clean(values.model)||'Other';
 return {product_id:id,name:clean(values.name).slice(0,200),sku:clean(values.sku).slice(0,120),make,make_slug:slugify(make)||'unassigned',model,model_slug:slugify(model)||'other',
  year_from:values.year_from??null,year_to:values.year_to??values.year_from??null,part_type:clean(values.part_type)||'Part',price_cents:values.price_cents??null,stock_qty:values.stock_qty??null,
  availability:values.availability||'',status:values.status||'',image_url:(values.images||[])[0]||'',edited:edited?1:0,run_id:runId,indexed_at:time};
}
const INDEX_COLUMNS=['product_id','name','sku','make','make_slug','model','model_slug','year_from','year_to','part_type','price_cents','stock_qty','availability','status','image_url','edited','run_id','indexed_at'];
const INDEX_UPSERT=`INSERT INTO ops_catalog_index(${INDEX_COLUMNS.join(',')}) SELECT ${INDEX_COLUMNS.map(key=>`json_extract(value,'$.${key}')`).join(',')} FROM json_each(?) WHERE __GUARD__ ON CONFLICT(product_id) DO UPDATE SET ${INDEX_COLUMNS.filter(key=>key!=='product_id').map(key=>`${key}=excluded.${key}`).join(',')}`;
async function indexState(env){return await first(env,'SELECT run_id,cursor,status,indexed,started_at,finished_at FROM ops_catalog_index_state WHERE id=1')||{run_id:'',cursor:'',status:'empty',indexed:0};}
function indexSummary(state){return {status:state.status,indexed:Number(state.indexed||0),startedAt:state.started_at||null,finishedAt:state.finished_at||null};}

/** Index the next batch of source products. A new run starts from the first product; finishing a run
 * removes rows for products that no longer exist in the staging catalog. */
export async function refreshInventoryIndex(env,user,input,{verifySession}={}){
 actor(user);fields(input,['requestId','restart']);identifier(input.requestId);
 if(input.restart!==undefined&&typeof input.restart!=='boolean')issue('Choose whether to restart the index.');
 const access=await inventoryAccess(env,user);if(!access.canRefreshIndex)issue('Your role cannot refresh the inventory index.',403,'INVENTORY_FORBIDDEN');
 await verify(user,verifySession);
 const result=await indexNextBatch(env,user,{restart:input.restart===true});
 return {ok:true,done:result.done,index:result.index};
}

const INDEX_SYSTEM=Object.freeze({id:'system',name:'Inventory auto-fill',role:'admin'});
/** Background fill: index one more batch of the staging catalog without a browser open. It only reads the
 * staging catalog and writes the operations index. A new run starts only when the index is empty or when
 * `restart` is set; a finished index is left alone. `advanced` is false when another worker already took
 * this batch, so parallel chains stop instead of multiplying. */
export async function continueInventoryIndex(env,{restart=false}={}){
 const state=await indexState(env);
 if(!restart&&state.status==='ready')return {ok:true,done:true,advanced:false,index:indexSummary(state)};
 return {ok:true,...await indexNextBatch(env,INDEX_SYSTEM,{restart:restart||state.status!=='running'})};
}

async function indexNextBatch(env,user,{restart=false}={}){
 const state=await indexState(env),time=new Date().toISOString();
 const fresh=restart||state.status!=='running'||!state.run_id;
 const runId=fresh?crypto.randomUUID():state.run_id,cursor=fresh?'':String(state.cursor||'');
 const products=await source(env,`SELECT ${READ_COLUMNS} FROM products WHERE id>? ORDER BY id LIMIT ${INDEX_BATCH}`,[cursor]);
 const ids=JSON.stringify(products.map(row=>String(row.id)));
 const refs=await referenceLists(env);
 const [fitments,images,overlays]=await Promise.all([
  optional(env.READ,'SELECT f.product_id,f.year_from,f.year_to,f.engine,f.trim,f.position,f.notes,vm.name AS make_name,vmo.name AS model_name FROM product_fitments f LEFT JOIN vehicle_makes vm ON vm.id=f.make_id LEFT JOIN vehicle_models vmo ON vmo.id=f.model_id WHERE f.product_id IN (SELECT value FROM json_each(?)) ORDER BY f.product_id,f.id LIMIT 4000',[ids]),
  optional(env.READ,'SELECT product_id,url FROM product_images WHERE product_id IN (SELECT value FROM json_each(?)) ORDER BY product_id,is_primary DESC,sort_order,id LIMIT 4000',[ids]),
  all(env,'SELECT product_id,values_json FROM ops_catalog_product_edits WHERE product_id IN (SELECT value FROM json_each(?))',[ids])]);
 const group=(list,key='product_id')=>{const map=new Map();for(const row of list||[]){const k=String(row[key]);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}return map;};
 const fitBy=group(fitments),imageBy=group(images),overlayBy=new Map(overlays.map(row=>[String(row.product_id),parseOverlay(row)]));
 const rows=products.map(product=>{const id=String(product.id),saved=overlayBy.get(id)||{};const values={...sourceValues({product,fitments:fitBy.get(id)||[],images:imageBy.get(id)||[],categories:refs.categories,brands:refs.brands,makes:refs.makes.map(row=>row.name)}),...saved};return indexRow(id,values,Object.keys(saved).length>0,runId,time);});
 const done=products.length<INDEX_BATCH,next=products.length?String(products[products.length-1].id):cursor;
 const indexed=(fresh?0:Number(state.indexed||0))+rows.length;
 // A continuing batch only lands while the run and cursor are still the ones it read.
 const guard=fresh?'true':'(SELECT run_id FROM ops_catalog_index_state WHERE id=1)=? AND (SELECT cursor FROM ops_catalog_index_state WHERE id=1)=?',guardParams=fresh?[]:[runId,cursor];
 const where=fresh?'id=1':'id=1 AND run_id=? AND cursor=?';
 const statements=[];
 if(rows.length)statements.push(env.OPS.prepare(INDEX_UPSERT.replace('__GUARD__',guard)).bind(JSON.stringify(rows),...guardParams));
 if(done){
  statements.push(env.OPS.prepare(`DELETE FROM ops_catalog_index WHERE run_id<>? AND ${fresh?'true':'(SELECT cursor FROM ops_catalog_index_state WHERE id=1)=?'}`).bind(runId,...(fresh?[]:[cursor])));
  statements.push(env.OPS.prepare(`UPDATE ops_catalog_index_state SET run_id=?,cursor='',status='ready',indexed=?,started_at=COALESCE(CASE WHEN ? THEN ? END,started_at),finished_at=?,updated_by=? WHERE ${where}`).bind(runId,indexed,fresh?1:0,time,time,user.id,...guardParams));
  statements.push(env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE (SELECT run_id FROM ops_catalog_index_state WHERE id=1)=? AND (SELECT finished_at FROM ops_catalog_index_state WHERE id=1)=?").bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,'inventory_index_refreshed','parts','','completed',`Inventory browse index refreshed: ${indexed} products. Source products were read only.`,time,runId,time));
 }else statements.push(env.OPS.prepare(`UPDATE ops_catalog_index_state SET run_id=?,cursor=?,status='running',indexed=?,started_at=CASE WHEN ? THEN ? ELSE started_at END,finished_at=NULL,updated_by=? WHERE ${where}`).bind(runId,next,indexed,fresh?1:0,time,user.id,...guardParams));
 const stateStep=done?statements.length-2:statements.length-1;
 let results;try{results=await env.OPS.batch(statements);}catch(error){storage(error);}
 const after=await indexState(env),changed=results?.[stateStep]?.meta?.changes;
 const advanced=typeof changed==='number'?changed>0:after.run_id===runId&&(done?after.status==='ready':after.cursor===next&&after.status==='running');
 return {done,advanced,index:indexSummary(after)};
}

function browseFilters(params){
 const clauses=[],values=[];
 const make=clean(params.get('make')).toLowerCase(),model=clean(params.get('model')).toLowerCase(),search=clean(params.get('search')).slice(0,120);
 if(make){if(!/^[a-z0-9-]{1,120}$/.test(make))issue('Choose a listed make.');clauses.push('make_slug=?');values.push(make);}
 if(model){if(!/^[a-z0-9-]{1,120}$/.test(model))issue('Choose a listed model.');clauses.push('model_slug=?');values.push(model);}
 if(search){clauses.push('(instr(lower(name),lower(?))>0 OR instr(lower(sku),lower(?))>0 OR instr(lower(product_id),lower(?))>0)');values.push(search,search,search);}
 const partType=clean(params.get('partType'));if(partType){if(partType.length>80)issue('Choose a listed part type.');clauses.push('lower(part_type)=lower(?)');values.push(partType);}
 const year=clean(params.get('year'));if(year){const y=Number(year);if(!Number.isInteger(y)||y<1900||y>2100)issue('Enter a four-digit year.');clauses.push('COALESCE(year_from,year_to) IS NOT NULL AND COALESCE(year_from,year_to)<=? AND COALESCE(year_to,year_from)>=?');values.push(y,y);}
 const stock=clean(params.get('stock'))||'all';
 if(!['all','in_stock','out_of_stock','low'].includes(stock))issue('Choose a listed stock filter.');
 if(stock==='in_stock')clauses.push("(stock_qty>0 OR (stock_qty IS NULL AND availability='in_stock'))");
 if(stock==='out_of_stock')clauses.push("(stock_qty=0 OR availability='out_of_stock')");
 if(stock==='low')clauses.push('(stock_qty BETWEEN 1 AND 2)');
 for(const [key,op] of [['priceMin','>='],['priceMax','<=']]){const raw=clean(params.get(key));if(!raw)continue;const n=Number(raw);if(!Number.isFinite(n)||n<0||n>1000000)issue('Enter a price from $0 to $1,000,000.');clauses.push(`price_cents ${op} ?`);values.push(Math.round(n*100));}
 return {where:clauses.length?' WHERE '+clauses.join(' AND '):'',values,make,model,search,stock};
}
async function browseBase(env,user){actor(user);const [state,sync]=await Promise.all([indexState(env),syncState(env)]);return {index:indexSummary(state),websiteSync:sync};}

export async function getInventoryMakes(env,user){
 const base=await browseBase(env,user);
 const [makes,totals,pending]=await Promise.all([
  all(env,'SELECT make,make_slug,COUNT(*) AS parts,COUNT(DISTINCT model_slug) AS models,MIN(year_from) AS year_from,MAX(COALESCE(year_to,year_from)) AS year_to,SUM(CASE WHEN stock_qty>0 OR (stock_qty IS NULL AND availability=\'in_stock\') THEN 1 ELSE 0 END) AS in_stock,SUM(edited) AS edited FROM ops_catalog_index GROUP BY make_slug ORDER BY CASE WHEN make_slug=\'unassigned\' THEN 1 ELSE 0 END,lower(make) LIMIT 400'),
  first(env,'SELECT COUNT(*) AS parts,SUM(edited) AS edited FROM ops_catalog_index'),
  first(env,"SELECT COUNT(*) AS n FROM ops_catalog_publish_queue WHERE status='pending_publish'")]);
 return {ok:true,...base,totals:{parts:Number(totals?.parts||0),edited:Number(totals?.edited||0),makes:makes.length,pendingChanges:Number(pending?.n||0)},
  makes:makes.map(row=>({make:row.make,slug:row.make_slug,parts:Number(row.parts),models:Number(row.models),yearFrom:row.year_from??null,yearTo:row.year_to??null,inStock:Number(row.in_stock||0),edited:Number(row.edited||0)}))};
}
export async function getInventoryModels(env,user,params){
 const base=await browseBase(env,user);const filter=browseFilters(new URLSearchParams({make:params.get('make')||''}));
 if(!filter.make)issue('Choose a make.');
 const models=await all(env,'SELECT model,model_slug,MAX(make) AS make,COUNT(*) AS parts,MIN(year_from) AS year_from,MAX(COALESCE(year_to,year_from)) AS year_to,MIN(CASE WHEN price_cents>0 THEN price_cents END) AS price_min,MAX(price_cents) AS price_max,SUM(CASE WHEN stock_qty>0 OR (stock_qty IS NULL AND availability=\'in_stock\') THEN 1 ELSE 0 END) AS in_stock,SUM(edited) AS edited,GROUP_CONCAT(DISTINCT part_type) AS part_types FROM ops_catalog_index WHERE make_slug=? GROUP BY model_slug ORDER BY CASE WHEN model_slug=\'other\' THEN 1 ELSE 0 END,lower(model) LIMIT 500',[filter.make]);
 if(!models.length&&base.index.status!=='empty')issue('This make has no indexed parts. Refresh the inventory index if it was added recently.',404,'INVENTORY_NOT_FOUND');
 return {ok:true,...base,make:{slug:filter.make,name:models[0]?.make||filter.make},
  models:models.map(row=>({model:row.model,slug:row.model_slug,parts:Number(row.parts),yearFrom:row.year_from??null,yearTo:row.year_to??null,priceMin:row.price_min??null,priceMax:row.price_max??null,inStock:Number(row.in_stock||0),edited:Number(row.edited||0),partTypes:String(row.part_types||'').split(',').filter(Boolean).slice(0,6)}))};
}
export async function listInventoryParts(env,user,params){
 const base=await browseBase(env,user);const filter=browseFilters(params);
 if(!filter.make&&!filter.search)issue('Choose a make or enter a search.');
 const page=Math.max(1,Math.min(5000,Math.floor(Number(params.get('page'))||1)));
 const sorts={year_desc:'year_from DESC,lower(name)',year_asc:'year_from ASC,lower(name)',price_asc:'price_cents IS NULL,price_cents ASC,lower(name)',price_desc:'price_cents DESC,lower(name)',name:'lower(name)'};
 const sort=Object.hasOwn(sorts,params.get('sort')||'')?params.get('sort'):'year_desc';
 const scope=[filter.make?'make_slug=?':'',filter.model?'model_slug=?':''].filter(Boolean),scopeValues=[filter.make,filter.model].filter(Boolean);
 const [rows,count,types,label]=await Promise.all([
  all(env,`SELECT ${INDEX_COLUMNS.filter(key=>key!=='run_id').join(',')} FROM ops_catalog_index${filter.where} ORDER BY ${sorts[sort]},product_id LIMIT ${PAGE_SIZE} OFFSET ${(page-1)*PAGE_SIZE}`,filter.values),
  first(env,`SELECT COUNT(*) AS n FROM ops_catalog_index${filter.where}`,filter.values),
  all(env,`SELECT part_type,COUNT(*) AS n FROM ops_catalog_index${scope.length?' WHERE '+scope.join(' AND '):''} GROUP BY lower(part_type) ORDER BY lower(part_type) LIMIT 60`,scopeValues),
  first(env,`SELECT MAX(make) AS make,MAX(model) AS model FROM ops_catalog_index${scope.length?' WHERE '+scope.join(' AND '):' WHERE 0'}`,scopeValues)]);
 return {ok:true,...base,make:filter.make?{slug:filter.make,name:label?.make||filter.make}:null,model:filter.model?{slug:filter.model,name:label?.model||filter.model}:null,
  page,pageSize:PAGE_SIZE,total:Number(count?.n||0),sort,partTypes:types.map(row=>({name:row.part_type,count:Number(row.n)})),
  rows:rows.map(row=>({id:row.product_id,name:row.name,sku:row.sku,make:row.make,makeSlug:row.make_slug,model:row.model,modelSlug:row.model_slug,yearFrom:row.year_from??null,yearTo:row.year_to??null,partType:row.part_type,priceCents:row.price_cents??null,stockQty:row.stock_qty??null,availability:row.availability,status:row.status,imageUrl:isProductImageUrl(row.image_url)?row.image_url:'',edited:Number(row.edited)===1}))};
}

/* ---------- saving edits ---------- */
function display(def,value){
 if(value===null||value===undefined||value==='')return 'empty';
 if(def.type==='money')return money(value);if(def.type==='boolean')return value?'yes':'no';
 if(def.type==='images')return `${value.length} image${value.length===1?'':'s'}`;if(def.type==='specs')return `${value.length} specification row${value.length===1?'':'s'}`;
 const text=String(value).replace(/\s+/g,' ');return text.length>120?text.slice(0,117)+'…':text;
}
export async function saveInventoryProduct(env,user,input,{verifySession}={}){
 actor(user);fields(input,['requestId','productId','expectedRevision','changes']);
 const requestId=identifier(input.requestId),id=productKey(input.productId),expected=revisionValue(input.expectedRevision);
 if(!object(input.changes))issue('Send the changed product fields.');
 const keys=Object.keys(input.changes);if(!keys.length)issue('Change at least one field before saving.');
 const access=await inventoryAccess(env,user);
 if(!access.canEdit)issue('You can view inventory but cannot edit products. Administrators and the buying team can edit.',403,'INVENTORY_FORBIDDEN');
 const normalized={};
 for(const key of keys){
  const def=FIELD.get(key);if(!def)issue(`${key} is not an editable product field.`);
  if(def.minRank&&rank(user)<def.minRank)issue(`Your role cannot change ${def.label.toLowerCase()}.`,403,'INVENTORY_FORBIDDEN');
  normalized[key]=normalizeField(def,input.changes[key]);
 }
 await verify(user,verifySession);
 const overlay=await first(env,'SELECT values_json,revision,last_request_id FROM ops_catalog_product_edits WHERE product_id=?',[id]);
 const current=overlay?Number(overlay.revision):0;
 if(overlay&&overlay.last_request_id===requestId&&current===expected+1)return {ok:true,replayed:true,changed:[],view:await productView(env,user,id,access)};
 if(current!==expected)issue('Someone saved this product after you opened it. Reload to review the latest values before saving.',409,'INVENTORY_CONFLICT');
 const refs=await referenceLists(env);
 const bundle=await loadProduct(env,id,refs);
 await checkReferences(env,normalized);
 const base=sourceValues(bundle),saved=parseOverlay(overlay),before={...base,...saved},after={...before,...normalized};
 const changed=keys.filter(key=>!same(before[key],normalized[key]));
 if(!changed.length)return {ok:true,unchanged:true,changed:[],view:await productView(env,user,id,access)};
 crossCheck(after,changed);
 const next={...saved};for(const key of changed){if(same(base[key],after[key]))delete next[key];else next[key]=after[key];}
 const time=new Date().toISOString(),revision=expected+1,name=String(user.name||'').slice(0,200);
 const changes=changed.map(key=>({field:key,label:FIELD.get(key).label,old:before[key]??null,new:after[key]??null}));
 const guard='EXISTS(SELECT 1 FROM ops_catalog_product_edits WHERE product_id=? AND revision=? AND last_request_id=?)',guardParams=[id,revision,requestId];
 const history=changes.map(change=>({id:crypto.randomUUID(),field:change.field,old:JSON.stringify(change.old),new:JSON.stringify(change.new)}));
 const events=changes.map(change=>({id:crypto.randomUUID(),detail:`${change.label}: ${display(FIELD.get(change.field),change.old)} → ${display(FIELD.get(change.field),change.new)}. Saved as a pending website change; the website was not changed.`.slice(0,4000)}));
 const state=await indexState(env),row=indexRow(id,after,Object.keys(next).length>0,state.run_id||'',time);
 try{await env.OPS.batch([
  env.OPS.prepare('INSERT INTO ops_catalog_product_edits(product_id,values_json,revision,last_request_id,updated_by,updated_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(product_id) DO UPDATE SET values_json=excluded.values_json,revision=excluded.revision,last_request_id=excluded.last_request_id,updated_by=excluded.updated_by,updated_name=excluded.updated_name,updated_at=excluded.updated_at WHERE ops_catalog_product_edits.revision=?')
   .bind(id,JSON.stringify(next),revision,requestId,user.id,name,time,time,expected),
  env.OPS.prepare(`INSERT INTO ops_catalog_field_history(id,product_id,request_id,revision,field,old_json,new_json,actor_id,actor_name,actor_role,created_at) SELECT json_extract(value,'$.id'),?,?,?,json_extract(value,'$.field'),json_extract(value,'$.old'),json_extract(value,'$.new'),?,?,?,? FROM json_each(?) WHERE ${guard}`)
   .bind(id,requestId,revision,user.id,name,user.role,time,JSON.stringify(history),...guardParams),
  env.OPS.prepare(`INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT json_extract(value,'$.id'),?,?,?,'inventory_field_changed','parts',?,'saved',json_extract(value,'$.detail'),? FROM json_each(?) WHERE ${guard}`)
   .bind(user.id,name,user.role,id,time,JSON.stringify(events),...guardParams),
  env.OPS.prepare(`INSERT INTO ops_catalog_publish_queue(id,product_id,request_id,revision,changes_json,status,created_by,created_name,created_at,updated_at) SELECT ?,?,?,?,?,'pending_publish',?,?,?,? WHERE ${guard}`)
   .bind(crypto.randomUUID(),id,requestId,revision,JSON.stringify(changes),user.id,name,time,time,...guardParams),
  env.OPS.prepare(INDEX_UPSERT.replace('__GUARD__',`${guard} AND EXISTS(SELECT 1 FROM ops_catalog_index_state WHERE id=1 AND status<>'empty')`)).bind(JSON.stringify([row]),...guardParams),
 ]);}catch(error){storage(error);}
 const stored=await first(env,'SELECT revision,last_request_id FROM ops_catalog_product_edits WHERE product_id=?',[id]);
 if(!stored||stored.last_request_id!==requestId||Number(stored.revision)!==revision)issue('Someone saved this product at the same time. Reload to review the latest values before saving.',409,'INVENTORY_CONFLICT');
 return {ok:true,changed,view:await productView(env,user,id,access)};
}

/* ---------- publish queue (disabled) ---------- */
export async function getInventoryQueue(env,user){
 actor(user);const allowed=new Set(visibleFields(user).map(field=>field.key));
 const [items,counts,sync,access]=await Promise.all([
  all(env,"SELECT q.id,q.product_id,q.revision,q.changes_json,q.status,q.created_name,q.created_at,i.name AS product_name,i.make,i.model FROM ops_catalog_publish_queue q LEFT JOIN ops_catalog_index i ON i.product_id=q.product_id WHERE q.status='pending_publish' ORDER BY q.created_at DESC,q.id LIMIT 100"),
  all(env,'SELECT status,COUNT(*) AS n FROM ops_catalog_publish_queue GROUP BY status'),syncState(env),inventoryAccess(env,user)]);
 return {ok:true,websiteSync:sync,canPublish:false,canEdit:access.canEdit,
  counts:Object.fromEntries(['pending_publish','published','discarded','failed'].map(status=>[status,Number(counts.find(row=>row.status===status)?.n||0)])),
  items:items.map(row=>{let changes=[];try{changes=JSON.parse(row.changes_json);}catch{}return {id:row.id,productId:row.product_id,productName:row.product_name||row.product_id,make:row.make||'',model:row.model||'',revision:Number(row.revision),status:row.status,createdName:row.created_name,createdAt:row.created_at,
   changes:changes.filter(change=>allowed.has(change.field)).map(change=>({field:change.field,label:FIELD.get(change.field)?.label||change.field,old:display(FIELD.get(change.field)||{type:'text'},change.old),new:display(FIELD.get(change.field)||{type:'text'},change.new)}))};})};
}
/** Publishing is blocked: sync is off by default, and even with the flag on no website target is bound. */
export async function publishInventoryChanges(env,user,input,{verifySession}={}){
 actor(user);fields(input,['requestId']);identifier(input.requestId);
 const access=await inventoryAccess(env,user);if(!access.canEdit)issue('Only administrators and the buying team can publish inventory changes.',403,'INVENTORY_FORBIDDEN');
 await verify(user,verifySession);
 const sync=await syncState(env);
 try{await env.OPS.prepare('INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) VALUES(?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),user.id,String(user.name||'').slice(0,200),user.role,'inventory_publish_blocked','parts','','blocked',sync.enabled?'Website publish requested; no website target is configured. Nothing was sent.':'Website publish requested while website sync is off. Nothing was sent.').run();}catch(error){storage(error);}
 if(!sync.enabled)issue(SYNC_NOTICE,409,'INVENTORY_SYNC_DISABLED');
 issue('Website sync is marked approved, but no website publishing target is configured in this build. Nothing was sent.',503,'INVENTORY_SYNC_NOT_CONFIGURED');
}
