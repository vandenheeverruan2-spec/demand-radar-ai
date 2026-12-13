import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
export const runtime = "nodejs";
function safeWebsite(value:string){try{const u=new URL(value);if(!["http:","https:"].includes(u.protocol))return null;const h=u.hostname.toLowerCase();if(h==="localhost"||h.endsWith(".local")||h==="127.0.0.1"||h==="::1"||h.startsWith("10.")||h.startsWith("192.168.")||/^172\.(1[6-9]|2\d|3[01])\./.test(h))return null;return u}catch{return null}}
type SearchHit={url?:string;title?:string;content?:string;score?:number};
type ExtractedPage={url?:string;raw_content?:string;content?:string};
const clean=(s:string)=>s.replace(/\s+/g," ").trim();
export async function GET(){try{const r=await pool.query(`SELECT s.id,s.legal_name,s.website,s.country,s.industry,s.identity_status,s.verification_notes,(SELECT COUNT(*)::int FROM supplier_evidence e WHERE e.supplier_id=s.id) evidence_count,(SELECT COUNT(*)::int FROM matches m WHERE m.supplier_id=s.id) demand_matches,(SELECT MAX(created_at)::text FROM supplier_evidence e WHERE e.supplier_id=s.id) latest_evidence,(SELECT COALESCE(json_agg(json_build_object('demand_id',d.id,'demand_title',d.title,'buyer_name',d.buyer_name,'category',d.category,'fit_score',m.fit_score,'status',m.status) ORDER BY m.fit_score DESC),'[]'::json) FROM matches m JOIN demand_signals d ON d.id=m.demand_signal_id WHERE m.supplier_id=s.id) matched_leads FROM suppliers s ORDER BY s.legal_name LIMIT 500`);return NextResponse.json({ok:true,suppliers:r.rows})}catch(e){console.error("supplier_directory_failed",e);return NextResponse.json({ok:false,error:"Could not load the supplier directory."},{status:503})}}
export async function POST(req:NextRequest){const key=process.env.TAVILY_API_KEY;if(!key)return NextResponse.json({ok:false,error:"Supplier research is not configured."},{status:503});try{const b=await req.json();const discoveryQuery=typeof b.query==="string"?b.query.trim():"";const category=typeof b.category==="string"?b.category.trim().slice(0,100):"";const country=typeof b.country==="string"?b.country.trim().slice(0,100):"";if(discoveryQuery.length>180)return NextResponse.json({ok:false,error:"Supplier search must be 180 characters or fewer."},{status:400});if(discoveryQuery||category||country){if(!discoveryQuery&&!category)return NextResponse.json({ok:false,error:"Enter a supplier type or category before searching."},{status:400});const focus=[category,discoveryQuery].filter(Boolean).join(" ");
const geo=country?(" in "+country):" globally";
const roles=[
  {role:"manufacturers",query:"manufacturer factory producer OEM own production"},
  {role:"distributors",query:"authorised distributor wholesaler stockist importer"},
  {role:"specialist suppliers",query:"specialist supplier product catalogue technical datasheet"},
  {role:"service providers",query:"commercial industrial service provider installation maintenance contractor"}
];
const searches=await Promise.all(roles.map(async item=>{
  const response=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({api_key:key,query:"Find real "+item.role+" for "+focus+" "+geo+". Search official company websites, product catalogues, capability pages, company locations and contact pages. Exclude directories, marketplaces, social profiles, job pages, news and buyer organisations.",search_depth:"advanced",max_results:8,include_raw_content:true,include_answer:false}),signal:AbortSignal.timeout(30000)});
  if(!response.ok)return {role:item.role,hits:[] as SearchHit[]};
  const payload=await response.json();
  return {role:item.role,hits:(Array.isArray(payload.results)?payload.results:[]) as SearchHit[]};
}));
const candidates=searches.flatMap(group=>group.hits.map(hit=>({...hit,sourceRole:group.role})));
const existing=await pool.query("SELECT id,website FROM suppliers WHERE website IS NOT NULL");
const knownHosts=new Set<string>();
for(const row of existing.rows){try{knownHosts.add(new URL(row.website).hostname.toLowerCase().replace(/^www\\./,""))}catch{}}
let added=0,duplicates=0,rejected=0;
const discovered:{id:string;name:string;website:string;sourceUrl:string;role:string}[]=[];
const seen=new Set<string>();
for(const hit of candidates){
  const u=safeWebsite(String(hit.url||""));
  const title=String(hit.title||"").trim();
  const host=u?.hostname.toLowerCase().replace(/^www\\./,"")||"";
  const blocked=/linkedin|facebook|instagram|youtube|tiktok|wikipedia|yellowpages|zoominfo|crunchbase|directory|marketplace|news|indeed|glassdoor|reddit|pinterest|amazon|alibaba|globalsources/i;
  if(!u||!title||!host.includes(".")||blocked.test(host)||/\.(pdf|docx?|xlsx?|pptx?)$/i.test(u.pathname)){rejected++;continue}
  if(seen.has(host)||knownHosts.has(host)){duplicates++;continue}
  const candidateName=title.replace(/\s*[|–—-]\s*(official site|official website|home|homepage|products|contact).*$/i,"").trim().slice(0,240);
  if(!candidateName){rejected++;continue}
  const website=u.origin;
  const role=String((hit as SearchHit & {sourceRole?:string}).sourceRole||"supplier candidate");
  const ins=await pool.query("INSERT INTO suppliers (legal_name,website,country,industry,identity_status,verification_notes) VALUES ($1,$2,NULL,$3,'unverified',$4) RETURNING id",[candidateName,website,(category||discoveryQuery).slice(0,160),"Discovered as a "+role+" candidate. Public search only; legal identity, operating location and fulfilment capability not confirmed."]);
  await pool.query("INSERT INTO supplier_evidence (supplier_id,claim_type,claim,source_url,source_name,confidence,verified) VALUES ($1,'discovery_search',$2,$3,$4,$5,false)",[ins.rows[0].id,String(hit.content||title).slice(0,5000),u.toString(),u.hostname,typeof hit.score==="number"?Math.max(0,Math.min(1,hit.score)):0.2]);
  discovered.push({id:ins.rows[0].id,name:candidateName,website,sourceUrl:u.toString(),role});
  seen.add(host);knownHosts.add(host);added++;
  if(added>=25)break;
}
return NextResponse.json({ok:true,added,duplicates,rejected,discovered,search:{category:category||null,query:discoveryQuery||null,country:country||"Global",supplierTypes:roles.map(x=>x.role),searchesCompleted:searches.length},note:"These are unverified research candidates. Confirm legal identity, operating country, capability and contacts before treating any supplier as qualified."})}const id=typeof b.id==="string"?b.id:"";if(!id)return NextResponse.json({ok:false,error:"Supplier ID required."},{status:400});const q=await pool.query("SELECT id,legal_name,website FROM suppliers WHERE id=$1 LIMIT 1",[id]);if(!q.rowCount)return NextResponse.json({ok:false,error:"Supplier not found."},{status:404});const s=q.rows[0];const site=safeWebsite(String(s.website||""));if(!site)return NextResponse.json({ok:false,error:"No safe public supplier website is recorded."},{status:400});
const sr=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({api_key:key,query:`Research official company pages for ${s.legal_name} at ${site.hostname}: About, products, services, contact, locations and capabilities. Only return pages from this exact company domain.`,search_depth:"advanced",max_results:6,include_raw_content:true,include_answer:false}),signal:AbortSignal.timeout(25000)});if(!sr.ok)return NextResponse.json({ok:false,error:"Search provider failed for this supplier."},{status:502});const data=await sr.json();const results:SearchHit[]=Array.isArray(data.results)?data.results:[];const urls=[...new Set(results.map((x)=>safeWebsite(String(x.url||""))).filter((u):u is URL=>!!u&&u.hostname===site.hostname).map((u)=>u.toString()))].slice(0,6);let pages:ExtractedPage[]=[];if(urls.length){const er=await fetch("https://api.tavily.com/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({api_key:key,urls,extract_depth:"advanced"}),signal:AbortSignal.timeout(30000)});if(er.ok){const ed=await er.json();pages=Array.isArray(ed.results)?ed.results as ExtractedPage[]:[]}}
const text=clean(pages.map((p)=>String(p.raw_content||p.content||"")).join(" ").slice(0,18000)+" "+results.map((x)=>String(x.content||"")).join(" ").slice(0,4000));const low=text.toLowerCase();const location=text.match(/(?:registered office|head office|address|located in|based in|office address)[:\s,-]{0,25}([a-z0-9 ,.-]{5,100})/i)?.[1]?.trim()||"";const emails=[...new Set(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/ig)||[])].slice(0,5);const phones=[...new Set(text.match(/(?:\+?\d[\d ()-]{7,}\d)/g)||[])].slice(0,5);const about=/about us|who we are|our company|company profile|registered office|head office/.test(low);const official=pages.some((p)=>safeWebsite(String(p.url||""))?.hostname===site.hostname);const capability=/products|services|manufactur|distribut|install|solutions|equipment|supply/.test(low)?"Product/service language found; exact fulfilment capability requires confirmation.":"";const gaps:string[]=[];if(!official)gaps.push("Official-domain page was not successfully extracted.");if(!about)gaps.push("Company identity/legal registration need confirmation.");if(!capability)gaps.push("Specific products/services were not established.");if(!location)gaps.push("Physical business location not found.");if(!emails.length&&!phones.length)gaps.push("No public email or phone found.");gaps.push("Confirm legal entity, contact details, certifications, stock/capacity, pricing, lead time and delivery coverage directly.");
for(const page of pages){
  const pageUrl=safeWebsite(String(page.url||""));
  if(!pageUrl||pageUrl.hostname.toLowerCase()!==site.hostname.toLowerCase())continue;
  const pageText=clean(String(page.raw_content||page.content||"")).slice(0,7000);
  if(!pageText)continue;
  const pageLow=pageText.toLowerCase();
  const pageType=/product|catalog|service|solution|capabilit|equipment|manufactur|distribut/.test(pageLow)?"products_services":/about|company|who we are|corporate|registration/.test(pageLow)?"company_identity":/contact|location|address|office/.test(pageLow)?"contact_location":"official_page";
  await pool.query("INSERT INTO supplier_evidence (supplier_id,claim_type,claim,source_url,source_name,confidence,verified) VALUES ($1,$2,$3,$4,$5,$6,false)",[id,pageType,pageText,pageUrl.toString(),site.hostname,0.65]);
}
if(!pages.length){
 await pool.query("INSERT INTO supplier_evidence (supplier_id,claim_type,claim,source_url,source_name,confidence,verified) VALUES ($1,'supplier_investigation',$2,$3,$4,$5,false)",[id,(text||"No extractable text").slice(0,9000),site.toString(),site.hostname,0.2]);
}await pool.query("UPDATE suppliers SET verification_notes=$2 WHERE id=$1",[id,"Public website research updated "+new Date().toISOString()+"; not independently verified."]);await pool.query("INSERT INTO agent_activity (action,status,summary,source_url) VALUES ('supplier_investigation','completed',$1,$2)",[`Supplier ${s.legal_name}: ${pages.length} pages extracted; manual verification required.`,site.toString()]);
return NextResponse.json({ok:true,report:{id,name:s.legal_name,website:site.origin,location:location||null,contact:[...emails,...phones].join(" · ")||null,capability:capability||null,identityEvidence:official&&about?"Official-domain company information located; manual confirmation required.":"Not established.",sources:urls,gaps,evidenceSummary:text.slice(0,1600),emails,phones,verified:false}})}catch(e){console.error("supplier_investigation_failed",e);return NextResponse.json({ok:false,error:"Supplier investigation failed. Please try again."},{status:502})}}
