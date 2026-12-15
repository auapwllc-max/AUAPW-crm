// Customer portal view for staff: what one customer sees in their own account on auapw.com.
//
// Customers create their login on the website. Staff open a customer record in the portal and see,
// side by side with the record, the customer's car (from their website garage, or the vehicle on
// their newest order), their orders with the status, carrier and tracking number, and the timeline
// lines the website shows the customer. It only reads: the access check is the customer record's own
// (readRecord), so Limited agents see only customers assigned to them.
import { readRecord, sourceDb, hasStore } from './data.js';

// Body styles drawn by the portal. Matching is by model name, never by brand logos or brand artwork.
const BODY_MODELS=Object.freeze({
 pickup:['f-150','f150','f-250','f250','f-350','f350','f-450','silverado','sierra','ram 1500','ram 2500','ram 3500','tacoma','tundra','ranger','colorado','canyon','frontier','titan','ridgeline','gladiator','maverick','santa cruz','avalanche','dakota','s-10','s10','b-series','t100','hilux'],
 van:['odyssey','sienna','caravan','grand caravan','town & country','town and country','pacifica','transit','express','savana','sprinter','promaster','quest','sedona','carnival','e-150','e-250','e-350','econoline','nv200','nv2500','metris','windstar','freestar','uplander','routan','previa','mpv'],
 suv:['explorer','expedition','escape','edge','bronco','flex','excursion','tahoe','suburban','yukon','equinox','traverse','trailblazer','blazer','trax','terrain','acadia','envoy','escalade','rav4','rav-4','highlander','4runner','sequoia','land cruiser','venza','cr-v','crv','pilot','passport','hr-v','hrv','element','wrangler','grand cherokee','cherokee','compass','renegade','liberty','patriot','commander','durango','journey','nitro','pathfinder','rogue','murano','armada','xterra','juke','kicks','santa fe','tucson','palisade','kona','sorento','sportage','telluride','soul','outback','forester','ascent','crosstrek','cx-5','cx5','cx-9','cx-30','cx-50','tribute','x1','x3','x5','x6','x7','q3','q5','q7','q8','gle','glc','gla','glk','ml350','gl450','rx','nx','mdx','rdx','qx50','qx60','qx80','fx35','xc60','xc90','range rover','discovery','defender','evoque','macan','cayenne','tiguan','atlas','touareg','outlander','montero','endeavor','enclave','encore','envision','rainier','aviator','navigator','mkx','nautilus','srx','xt5','xt6'],
 coupe:['mustang','camaro','corvette','challenger','86','brz','gt-r','370z','350z','supra','rx-8','miata','mx-5','s2000','tt','boxster','cayman','911','genesis coupe','tiburon','eclipse','solara','firebird','trans am','monte carlo'],
 hatchback:['fit','yaris','golf','gti','fiesta','focus hatchback','versa note','prius','spark','sonic hatchback','accent hatchback','rio5','mazda2','mazda3 hatchback','impreza hatchback','veloster','bolt','leaf','mini','cooper','500','fiat 500','matrix','vibe','xb','xd','cube','hr-v hatch','c-max','i3','golf r'],
});
const BODY_STYLES=Object.freeze(['sedan','suv','pickup','van','coupe','hatchback']);
const clean=(value,max=80)=>String(value??'').replace(/[\u0000-\u001f\u007f<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

/** The body style that best fits a model name: pickup, van, suv, coupe, hatchback or sedan. */
export function carBodyType(make,model,text=''){
 const haystack=` ${[make,model,text].map(v=>clean(v,120).toLowerCase()).join(' ')} `;
 for(const style of ['pickup','van','suv','coupe','hatchback']){
  for(const name of BODY_MODELS[style]){
   const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
   if(new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(haystack))return style;
  }
 }
 if(/\b(truck|pickup|pick-up)\b/.test(haystack))return 'pickup';
 if(/\b(van|minivan)\b/.test(haystack))return 'van';
 if(/\b(suv|crossover|4x4|awd)\b/.test(haystack))return 'suv';
 return 'sedan';
}

/** Reads year, make and model from free text such as "2015 Toyota Camry 2.5L". */
export function vehicleFromText(text){
 const value=clean(text,160);if(!value)return null;
 const match=value.match(/\b(19[5-9]\d|20\d\d)\b\s+([A-Za-z][A-Za-z-]+)\s+([A-Za-z0-9][A-Za-z0-9-]*)(?:\s+([A-Za-z][A-Za-z-]*))?/);
 if(!match)return null;
 // Two-word model names start with one of these words (Grand Cherokee, Town & Country, Santa Fe).
 const joined=/^(grand|town|range|land|santa|monte|trans|land-rover)$/i.test(match[3])&&match[4]?`${match[3]} ${match[4]}`:match[3];
 return {year:match[1],make:match[2],model:joined};
}

function vehicleView(row,source){
 if(!row)return null;
 const year=clean(row.year,4),make=clean(row.make_name||row.make,40),model=clean(row.model_name||row.model,60),engine=clean(row.engine,60),trim=clean(row.trim,40);
 if(!make&&!model)return null;
 return {year,make,model,engine,trim,title:[year,make,model].filter(Boolean).join(' '),body:carBodyType(make,model,`${trim} ${engine}`),source};
}

const CUSTOMER_EVENT_TYPES=['created','status','tracking'];

/** One customer's account as the customer sees it on auapw.com. */
export async function getCustomerPortal(env,user,id){
 const customer=await readRecord(env,user,'customers',String(id||''));
 const db=sourceDb(env,'users',"role = 'customer'"),email=String(customer.email||'').trim();
 const all=async(sql,params=[])=>{try{return (await db.prepare(sql).bind(...params).all()).results||[];}catch{return null;}};
 const [garage,orders,unlinked]=await Promise.all([
  all('SELECT year,make_name,model_name,engine,trim,is_current FROM user_vehicles WHERE user_id=? ORDER BY is_current DESC,created_at DESC LIMIT 10',[customer.id]),
  all('SELECT id,order_number,status,created_at,shipped_at,delivered_at,tracking_carrier,tracking_number,vehicle_note,total_cents,currency FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 30',[customer.id]),
  email?all('SELECT count(*) AS n FROM orders WHERE user_id IS NULL AND lower(trim(email))=lower(?)',[email]):[{n:0}],
 ]);
 const ids=JSON.stringify((orders||[]).map(order=>order.id));
 const [items,events]=orders?.length?await Promise.all([
  all('SELECT order_id,name,qty FROM order_items WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY order_id,id LIMIT 300',[ids]),
  all(`SELECT order_id,type,message,created_at FROM order_events WHERE order_id IN (SELECT value FROM json_each(?)) AND type IN (${CUSTOMER_EVENT_TYPES.map(()=>'?').join(',')}) ORDER BY created_at LIMIT 600`,[ids,...CUSTOMER_EVENT_TYPES]),
 ]):[[],[]];
 const vehicles=(garage||[]).map(row=>vehicleView(row,'garage')).filter(Boolean);
 const fromOrder=(orders||[]).map(order=>vehicleView(vehicleFromText(order.vehicle_note),'order')).find(Boolean)||null;
 const byOrder=(list,key)=>{const map=new Map();for(const row of list||[]){const k=String(row[key]);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}return map;};
 const itemMap=byOrder(items,'order_id'),eventMap=byOrder(events,'order_id');
 return {
  customer:{id:customer.id,name:clean(customer.name,120),email:clean(email,200),createdAt:customer.created_at||null},
  vehicle:vehicles[0]||fromOrder,
  vehicles,
  orders:(orders||[]).map(order=>({
   id:order.id,orderNumber:clean(order.order_number,60),status:clean(order.status||'new',30).toLowerCase(),createdAt:order.created_at||null,shippedAt:order.shipped_at||null,deliveredAt:order.delivered_at||null,
   carrier:clean(order.tracking_carrier,80),trackingNumber:clean(order.tracking_number,80),totalCents:Number.isFinite(Number(order.total_cents))?Number(order.total_cents):null,currency:clean(order.currency||'USD',3)||'USD',
   items:(itemMap.get(String(order.id))||[]).slice(0,10).map(item=>({name:clean(item.name,160),qty:Math.max(1,Math.min(99,Number(item.qty)||1))})),
   timeline:(eventMap.get(String(order.id))||[]).slice(-12).map(event=>({type:event.type,message:clean(event.message,200),at:event.created_at||null})),
  })),
  unlinkedOrders:Number(unlinked?.[0]?.n||0),
  complete:garage!==null&&orders!==null,
  source:hasStore(env)?'live':'test',
  asOf:new Date().toISOString(),
 };
}

export const CUSTOMER_BODY_STYLES=BODY_STYLES;
