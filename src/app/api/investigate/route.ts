import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

type SearchResult = { title?: string; url?: string; content?: string; raw_content?: string };
type ExtractedPage = { url?: string; title?: string; content?: string; raw_content?: string };

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
        host === "127.0.0.1" || host === "::1" || host.startsWith("10.") ||
        host.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
    return url;
  } catch { return null; }
}

function cleanText(value: string) {
  return value.replace(/\s+/g, " ").trim();
}
function hasAny(text: string, patterns: RegExp[]) { return patterns.some((p) => p.test(text)); }

function assessDemand(text: string) {
  const t = text.toLowerCase();
  const closed = hasAny(t, [/tender closed/, /submission deadline passed/, /contract awarded/, /opportunity expired/, /cancelled/, /canceled/, /withdrawn/, /no longer accepting bids/]);
  const demandLanguage = hasAny(t, [/request for quotation/, /request for proposal/, /invitation to tender/, /invitation to bid/, /submit (a |your )?(bid|quotation|proposal)/, /supplier wanted/, /seeking suppliers/, /supply and deliver/, /procurement notice/, /bids are invited/]);
  const deadlineText = t.match(/(?:closing date|submission deadline|deadline|tender closes|submit by)[:\s-]{0,30}([a-z0-9 ,./-]{5,35})/i)?.[1] || "";
  const futureDeadline = deadlineText ? Date.parse(deadlineText) : NaN;
  const overdue = Number.isFinite(futureDeadline) && futureDeadline < Date.now();
  const open = !closed && !overdue && demandLanguage;
  return { status: closed || overdue ? "closed_or_expired" : open ? "open_demand_evidence_found_manual_check" : "unclear_needs_manual_review", demandLanguage, closedOrOverdue: closed || overdue, deadlineText: deadlineText || null };
}

function assessBuyer(text: string, buyerName: string, sourceHost: string) {
  const t = text.toLowerCase();
  const nameFound = buyerName.length > 2 && t.includes(buyerName.toLowerCase());
  const institutionalDomain = /(^|\\.)(gov|gov\.[a-z]{2,}|gc\\.ca|europa\\.eu|int)$/.test(sourceHost) || /\\.gov\.[a-z]{2,}$/.test(sourceHost);
  const organisationSignals = /about us|contact us|procurement|company registration|registered office|head office|corporate information/.test(t);
  return {
    status: institutionalDomain && (nameFound || organisationSignals) ? "official_domain_evidence_manual_confirmation" : nameFound ? "name_mentioned_manual_confirmation" : "unconfirmed",
    nameFound, institutionalDomain, organisationSignals
  };
}

function tokens(value: string) { return new Set(value.toLowerCase().match(/[a-z0-9]{4,}/g) || []); }
function capabilityScore(need: string, supplierEvidence: string) {
  const a = tokens(need); const b = tokens(supplierEvidence);
  if (!a.size || !b.size) return { score: 0, shared: [] as string[] };
  const ignored = new Set(["with","from","that","this","will","required","supply","services","service","company","supplier","buyer","provide","including","which","their","have","into","project","contract","tender","request"]);
  const useful = [...a].filter((x) => !ignored.has(x));
  const shared = useful.filter((x) => b.has(x));
  return { score: Math.min(70, Math.round(shared.length / Math.max(1, Math.min(useful.length, 10)) * 70)), shared: shared.slice(0, 12) };
}

async function tavilyExtract(apiKey: string, urls: string[]) : Promise<ExtractedPage[]> {
  if (!urls.length) return [];
  const response = await fetch("https://api.tavily.com/extract", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey, urls, extract_depth: "advanced" }),
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) return [];
  const data = await response.json();
  return Array.isArray(data.results) ? data.results : [];
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return NextResponse.json({ ok: false, error: "Search provider is not configured." }, { status: 503 });
  try {
    const body = await request.json();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return NextResponse.json({ ok: false, error: "A demand record ID is required." }, { status: 400 });
    const found = await pool.query("SELECT id,title,description,buyer_name,source_url,source_name,country,deadline_at,status FROM demand_signals WHERE id=$1 LIMIT 1", [id]);
    if (!found.rowCount) return NextResponse.json({ ok: false, error: "Demand record not found." }, { status: 404 });
    const demand = found.rows[0];
    const sourceUrl = safeUrl(demand.source_url || "");
    if (!sourceUrl || sourceUrl.hostname === "manual-entry.invalid") return NextResponse.json({ ok: false, error: "This record has no safe original public source to investigate." }, { status: 400 });

    const sourcePages = await tavilyExtract(apiKey, [sourceUrl.toString()]);
    const sourcePage = sourcePages[0];
    const sourceText = cleanText(String(sourcePage?.raw_content || sourcePage?.content || "")).slice(0, 22000);
    const demandCheck = assessDemand(sourceText);
    const buyerCheck = assessBuyer(sourceText, String(demand.buyer_name || ""), sourceUrl.hostname);
    const sourceStatus = sourceText.length > 200 ? demandCheck.status : "source_extract_failed";
    const buyerStatus = sourceText.length > 200 ? buyerCheck.status : "unconfirmed";

    await pool.query(
      "UPDATE demand_signals SET evidence_summary=$2, source_verification_status=$3, buyer_verification_status=$4, buyer_identity_status=$4, commercial_status='not_assessed', deal_readiness_score=0, updated_at=NOW() WHERE id=$1",
      [id, sourceText || "Original source could not be extracted. No verification conclusion can be made.", sourceStatus, buyerStatus]
    );

    if (demand.status !== "human_accepted") {
      await pool.query("INSERT INTO agent_activity (action,status,summary,source_url) VALUES ('buyer_investigation','completed',$1,$2)",[`Buyer evidence reviewed for ${demand.title}. Supplier sourcing was held until a human accepts the buyer lead.`,sourceUrl.toString()]);
      return NextResponse.json({
        ok:true,demandTitle:demand.title,
        verification:{
          demand:{status:sourceStatus,explicitDemandLanguage:demandCheck.demandLanguage,closedOrOverdue:demandCheck.closedOrOverdue,deadlineText:demandCheck.deadlineText,sourceExtracted:sourceText.length>200,evidenceUrl:sourceUrl.toString()},
          buyer:{status:buyerStatus,namedBuyerFoundInSource:buyerCheck.nameFound,officialDomainSignal:buyerCheck.institutionalDomain,organisationDetailsFound:buyerCheck.organisationSignals,verified:false,evidenceUrl:sourceUrl.toString()}
        },
        candidates:[],
        investigation:{demandId:id,sourceStatus,buyerStatus,sourceExtracted:sourceText.length>200,explicitDemandLanguage:demandCheck.demandLanguage,closedOrExpiredLanguage:demandCheck.closedOrOverdue,supplierCandidates:0,buyerVerified:false,dealReady:false},
        note:"Buyer evidence was researched. Supplier discovery and matching are intentionally held until you manually accept this buyer lead in Demand Inbox."
      });
    }
    const need = [demand.title, demand.description || "", sourceText.slice(0, 6000)].join(" ");
    const supplierQuery = `Find official company websites for manufacturers, distributors or service providers capable of fulfilling this exact requirement: ${String(demand.title).slice(0,180)}. Need: ${String(demand.description || "").slice(0,500)}. Return companies with direct evidence on their own websites of relevant products/services, company identity and contact/about pages. Exclude directories, marketplaces, news, job listings and the buyer itself. ${demand.country ? "Include suppliers able to serve " + demand.country + " and international suppliers." : "Search globally."}`;
    const supplierSearch = await fetch("https://api.tavily.com/search", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, query: supplierQuery, search_depth: "advanced", max_results: 8, include_raw_content: true, include_answer: false }),
      signal: AbortSignal.timeout(30000)
    });
    const candidates: SearchResult[] = supplierSearch.ok ? ((await supplierSearch.json()).results || []) : [];
    const candidateCards: { name:string; website:string; sourceUrl:string; evidence:string; location:string; status:string; capabilityStatus:string; identityStatus:string; contactStatus:string; matchScore:number; sharedEvidence:string[]; gaps:string[] }[] = [];

    for (const candidate of candidates) {
      const candidateUrl = safeUrl(candidate.url || "");
      const title = String(candidate.title || "").trim();
      if (!candidateUrl || !title || candidateUrl.hostname === sourceUrl.hostname) continue;
      const origin = candidateUrl.origin;
      const candidateSearchText = cleanText(String(candidate.raw_content || candidate.content || ""));
      const domainSearch = await fetch("https://api.tavily.com/search", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, query: `site:${candidateUrl.hostname} (products OR services OR about OR contact OR locations) ${String(demand.title).slice(0,100)}`, search_depth: "advanced", max_results: 4, include_raw_content: true, include_answer: false }),
        signal: AbortSignal.timeout(20000)
      });
      const domainResults: SearchResult[] = domainSearch.ok ? ((await domainSearch.json()).results || []) : [];
      const pageUrls = [candidateUrl.toString(), ...domainResults.map((x) => safeUrl(x.url || "")?.toString()).filter((x): x is string => Boolean(x))];
      const uniquePages = [...new Set(pageUrls)].slice(0, 4);
      const pages = await tavilyExtract(apiKey, uniquePages);
      const pageText = cleanText(pages.map((p) => String(p.raw_content || p.content || "")).join(" ").slice(0, 16000));
      const combined = cleanText(candidateSearchText + " " + pageText);
      const lower = combined.toLowerCase();
      const officialEvidence = pages.length > 0 && pages.some((p) => {
        const pUrl = safeUrl(p.url || "");
        return pUrl?.hostname === candidateUrl.hostname;
      });
      const aboutEvidence = /about us|who we are|our company|company profile|registered office|head office/.test(lower);
      const capabilityEvidence = hasAny(lower, [/products/, /services/, /manufactur/, /distribut/, /install/, /supply/, /solutions/]) && capabilityScore(need, combined).shared.length > 0;
      const locationMatch = combined.match(/(?:address|head office|located in|based in|office)[:\\s,-]{0,20}([a-z0-9 ,.-]{5,80})/i);
      const emailMatch = combined.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
      const phoneMatch = combined.match(/(?:\\+?\\d[\\d ()-]{7,}\\d)/);
      const fit = capabilityScore(need, combined);
      const gaps = [];
      if (!officialEvidence) gaps.push("Official supplier website page not independently extracted");
      if (!aboutEvidence) gaps.push("Legal/company identity details not confirmed");
      if (!capabilityEvidence) gaps.push("Exact product/service capability not evidenced");
      if (!locationMatch) gaps.push("Physical business location not confirmed");
      if (!emailMatch && !phoneMatch) gaps.push("Public business contact not found");
      gaps.push("Stock/capacity, pricing, lead time and ability to fulfil this order require direct confirmation");
      const identityStatus = officialEvidence && aboutEvidence ? "official_site_identity_evidence_manual_check" : "unverified";
      const capabilityStatus = capabilityEvidence ? "relevant_capability_evidence_found_manual_check" : "not_proven";
      const contactStatus = emailMatch || phoneMatch ? "public_contact_found_not_tested" : "not_found";
      const status = identityStatus !== "unverified" && capabilityEvidence ? "strong_candidate_manual_verification_required" : "candidate_unverified";
      const match = await pool.query("SELECT id FROM suppliers WHERE website=$1 LIMIT 1", [origin]);
      let supplierId: string;
      if (match.rowCount) supplierId = match.rows[0].id;
      else {
        const inserted = await pool.query(
          "INSERT INTO suppliers (legal_name,website,country,industry,identity_status,verification_notes) VALUES ($1,$2,NULL,$3,'unverified',$4) RETURNING id",
          [title.slice(0,240), origin, demand.category || "Unclassified", "Public website evidence gathered; identity and capability still require human confirmation."]
        );
        supplierId = inserted.rows[0].id;
      }
      await pool.query(
        "INSERT INTO supplier_evidence (supplier_id,claim_type,claim,source_url,source_name,confidence,verified) VALUES ($1,'website_research',$2,$3,$4,$5,false)",
        [supplierId, combined.slice(0,9000) || title, uniquePages[0], candidateUrl.hostname, fit.score / 100]
      );
      const rationale = `Research-only fit score ${fit.score}/70. Shared requirement terms: ${fit.shared.join(", ") || "none"}. ${capabilityStatus}. No independent confirmation of stock, price, lead time or order capacity.`;
      await pool.query(
        "INSERT INTO matches (demand_signal_id,supplier_id,fit_score,rationale,evidence_gaps,status) VALUES ($1,$2,$3,$4,$5::jsonb,'suggested') ON CONFLICT DO NOTHING",
        [id, supplierId, fit.score, rationale, JSON.stringify(gaps)]
      );
      candidateCards.push({
        name:title.slice(0,240), website:origin, sourceUrl:candidateUrl.toString(),
        evidence:combined.slice(0,900), location:locationMatch?.[1]?.trim() || "",
        status, capabilityStatus, identityStatus, contactStatus, matchScore:fit.score,
        sharedEvidence:fit.shared, gaps
      });
    }

    await pool.query(
      "UPDATE demand_signals SET supplier_match_status=CASE WHEN EXISTS (SELECT 1 FROM matches WHERE demand_signal_id=$1) THEN 'candidates_found_unverified' ELSE 'no_candidate_found' END, updated_at=NOW() WHERE id=$1",
      [id]
    );
    await pool.query(
      "INSERT INTO agent_activity (action,status,summary,source_url) VALUES ('demand_investigation','completed',$1,$2)",
      [`Demand: ${sourceStatus}; buyer: ${buyerStatus}; supplier websites researched: ${candidateCards.length}. All verification findings remain evidence-only and require human confirmation.`, sourceUrl.toString()]
    );

    return NextResponse.json({
      ok: true, demandTitle: demand.title,
      verification: {
        demand: { status: sourceStatus, explicitDemandLanguage: demandCheck.demandLanguage, closedOrOverdue: demandCheck.closedOrOverdue, deadlineText: demandCheck.deadlineText, sourceExtracted: sourceText.length > 200, evidenceUrl: sourceUrl.toString() },
        buyer: { status: buyerStatus, namedBuyerFoundInSource: buyerCheck.nameFound, officialDomainSignal: buyerCheck.institutionalDomain, organisationDetailsFound: buyerCheck.organisationSignals, verified: false, evidenceUrl: sourceUrl.toString() }
      },
      candidates: candidateCards,
      investigation: { demandId: id, sourceStatus, buyerStatus, sourceExtracted: sourceText.length > 200, explicitDemandLanguage: demandCheck.demandLanguage, closedOrExpiredLanguage: demandCheck.closedOrOverdue, supplierCandidates: candidateCards.length, buyerVerified: false, dealReady: false },
      note: "This investigation gathers and classifies public evidence. It does not independently certify a buyer or supplier, test contact details, confirm stock, pricing or delivery capacity, or guarantee a contract. Human confirmation is required before any party is marked verified."
    });
  } catch (error) {
    console.error("demand_investigation_failed", error);
    return NextResponse.json({ ok: false, error: "Investigation could not be completed. Please try again." }, { status: 502 });
  }
}
