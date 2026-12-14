import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

type TavilyResult = { title?: string; url?: string; content?: string; raw_content?: string; score?: number; published_date?: string };

function classifyCategory(item: TavilyResult) {
  const text = `${item.title || ""} ${item.content || ""} ${item.raw_content || ""}`.toLowerCase();
  const rules: [string, RegExp][] = [
    ["Energy & Renewables", /solar|photovoltaic|wind farm|renewable energy|battery storage|power generation|electrical grid|substation|transformer/],
    ["Industrial & Manufacturing", /manufactur|industrial equipment|machinery|factory|production line|automation|motor control|switchgear|mcc|control panel/],
    ["Construction & Infrastructure", /construction|civil works|building works|infrastructure|roadworks|engineering works|structural|renovation/],
    ["IT & Technology", /software|cloud services|cybersecurity|information technology|data centre|it services|hardware|network infrastructure/],
    ["Transport & Logistics", /logistics|freight|transport|shipping|fleet|warehousing|distribution|cargo/],
    ["Healthcare & Medical", /medical supplies|healthcare|hospital equipment|pharmaceutical|clinical|diagnostic|medical devices/],
    ["Food & Agriculture", /agriculture|food supply|farming|fertilizer|grain|livestock|irrigation|agri/],
    ["Professional Services", /consulting|audit services|legal services|training services|professional services|accounting|recruitment/],
    ["Facilities & Maintenance", /facility management|cleaning services|maintenance services|security services|building maintenance|electrical maintenance|hvac/],
    ["Water & Environment", /water treatment|waste management|environmental services|sewage|recycling|water supply/],
    ["Mining & Resources", /mining|minerals|ore processing|quarry|oil and gas|petroleum|drilling/],
    ["Telecommunications", /telecommunications|telecom|fibre optic|broadband|mobile network|radio network/],
    ["Retail & Consumer Goods", /retail|consumer goods|packaging|apparel|clothing|furniture|household goods/],
    ["Other / Unclassified", /./]
  ];
  const ranked = rules.map(([name, pattern]) => ({name, hits:(text.match(new RegExp(pattern.source, "gi")) || []).length}))
    .filter((item) => item.name !== "Other / Unclassified" && item.hits > 0)
    .sort((a,b) => b.hits-a.hits);
  return ranked[0]?.name || "Other / Unclassified";
}

function qualifyDemand(item: TavilyResult, url: URL) {
  const title = item.title || "";
  const content = `${item.content || ""} ${item.raw_content || ""}`;
  const text = `${title} ${content}`.toLowerCase();
  const reasons: string[] = [];
  let score = 0;

  // Prioritise actual opportunities, not pages explaining procurement.
  const formalNotice = /invitation to tender|invitation to bid|invitation for bids|request for proposal|request for quotation|request for information|request for tender|\brfp\b|\brfq\b|\brft\b|open tender|procurement notice|call for tenders|expression of interest|eoi/.test(text);
  const directBuyerAsk = /seeking (a |an |)supplier|looking for (a |an |)supplier|supplier wanted|buyers? (seeking|looking)|we invite bids|invites tenders|invitation to submit|submit (your )?(bid|quotation|proposal)|bids are invited|offers are invited/.test(text);
  const buyer = /\b(ltd|limited|inc\.?|corp\.?|corporation|llc|plc|municipality|department|ministry|authority|university|hospital|airport|utility|government|council|agency|company)\b/.test(text);
  const actionable = /\b(supply|deliver|install|provide|purchase|procure|contract|bid|quotation|proposal|services required|goods required)\b/.test(text);
  const deadline = /\b(deadline|closing date|submission date|due date|tender closes|bids? close|closing time|submit by)\b/.test(text);
  const quantity = /\b\d[\d,]*(?:\.\d+)?\s*(units?|pieces?|tonnes?|tons?|kg|mw|kw|metres?|meters?|litres?|liters?|vehicles?|systems?|sites?|months?|years?)\b/.test(text);
  const specifications = /\b(scope of work|technical specifications|specifications|statement of work|delivery schedule|service requirements|bill of quantities|terms of reference)\b/.test(text);
  const guide = /\b(how to|what is|guide to|template|sample rfp|rfp template|explained|definition of|top \d+|tips for|course|webinar|blog|training|checklist)\b/.test(text);
  const closed = /\b(closed|awarded|cancelled|canceled|withdrawn|expired|results announced|contract awarded|unsuccessful bidders)\b/.test(text);
  const domain = url.hostname.toLowerCase();
  const procurementDomain = /(^|\.)((sam\.gov)|(find-tender\.service\.gov\.uk)|(ted\.europa\.eu)|(ungm\.org)|(canadabuys\.canada\.ca)|(tenders\.gov\.au)|( AusTender)|(dgmarket\.com)|(bidsandtenders\.ca))$/.test(domain)
    || /procurement|tenders?|sourcing|bids|eprocurement/.test(domain);
  const buyerOwnedDomain = /\.gov\.|\.gov$|\.gc\.ca$|\.gov\.au$|\.europa\.eu$|\.int$/.test(domain);

  if (formalNotice) { score += 30; reasons.push("Formal tender, RFQ or RFP notice language"); }
  if (directBuyerAsk) { score += 25; reasons.push("Direct invitation or buyer request to submit"); }
  if (buyer) { score += 10; reasons.push("Buyer organisation evidence appears in source"); }
  if (actionable) { score += 5; reasons.push("Specific purchasing or delivery action"); }
  if (procurementDomain) { score += 15; reasons.push("Recognised procurement or tender source signal"); }
  else if (buyerOwnedDomain) { score += 10; reasons.push("Government or institutional source domain"); }
  if (deadline) { score += 5; reasons.push("Submission or closing-date evidence"); }
  if (quantity) { score += 5; reasons.push("Quantity or scale specified"); }
  if (specifications) { score += 5; reasons.push("Scope or technical requirements present"); }

  if (item.published_date && !Number.isNaN(Date.parse(item.published_date))) {
    const ageDays = (Date.now() - Date.parse(item.published_date)) / 86400000;
    if (ageDays <= 30) { score += 5; reasons.push("Published within 30 days"); }
    else if (ageDays <= 90) { score += 3; reasons.push("Published within 90 days"); }
    else if (ageDays > 365) { score -= 20; reasons.push("Source is more than one year old"); }
  } else {
    reasons.push("Publication date not supplied — recency unverified");
  }
  if (guide) { score -= 55; reasons.push("Generic educational or template content rejected"); }
  if (closed) { score -= 50; reasons.push("Closed, awarded or cancelled opportunity rejected"); }
  if (!formalNotice && !directBuyerAsk) reasons.push("No explicit live procurement or buyer request detected");
  if (!buyer) reasons.push("Buyer identity needs verification");
  score = Math.max(0, Math.min(100, score));

  const hasBuyerIntent = formalNotice || directBuyerAsk;
  const credibleSource = procurementDomain || buyerOwnedDomain;
  // A score alone never makes a lead. Require explicit buying intent, a credible source,
  // an identifiable buyer signal and a minimum evidence score.
  const eligible = score >= 50 && hasBuyerIntent && credibleSource && buyer && !guide && !closed;
  const strengths = reasons.filter((reason) => !/needs verification|not supplied|not detected|rejected|more than one year/i.test(reason));
  const weaknesses = reasons.filter((reason) => /needs verification|not supplied|not detected|rejected|more than one year/i.test(reason));
  if (!hasBuyerIntent) weaknesses.push("No explicit tender, RFQ, RFP or direct buyer request detected");
  if (!credibleSource) weaknesses.push("Source is not a recognised procurement or buyer-owned domain");
  if (!deadline) weaknesses.push("No submission deadline identified");
  if (!quantity) weaknesses.push("No quantity or order scale identified");
  if (!specifications) weaknesses.push("Detailed scope or technical specifications not identified");
  return {
    score,
    status: score >= 75 && hasBuyerIntent && credibleSource ? "strong_candidate" : score >= 45 ? "needs_review" : "weak_signal",
    demandType: guide ? "informational" : closed ? "closed_opportunity" : hasBuyerIntent ? "buyer_request_candidate" : "unclear",
    reasons, strengths, weaknesses, eligible
  };
}
export async function POST(request: NextRequest) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return NextResponse.json({ ok: false, error: "Live search is not configured yet. Add TAVILY_API_KEY to the Vercel project and redeploy." }, { status: 503 });

  try {
    const body = await request.json();
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length > 180) return NextResponse.json({ ok: false, error: "Search terms must be 180 characters or fewer." }, { status: 400 });
    const demandQuery = query
      ? `Find real commercial buying demand for ${query} across public and private buyers worldwide. Search official tenders, RFQs, RFPs, requests for bids, procurement notices, supplier sourcing requests, company purchasing pages, buyer requests, contract opportunities, subcontracting requirements and organisations seeking vendors. Prioritise original buyer pages and exclude explainers, templates, blogs, training pages, awarded or expired contracts.`
      : `Find current global commercial buying demand across all industries and countries: official tenders, RFQs, RFPs, requests for bids, procurement notices, private company purchasing requirements, supplier sourcing requests, buyer requests, subcontracting opportunities, contract opportunities and organisations seeking vendors. Search buyer phrasing across public and private sectors. Include products and services, scope, quantities, locations and deadlines where available. Exclude procurement guides, templates, blogs, news summaries, awarded and expired opportunities.`;

    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query: demandQuery,
        // Budget mode: one credit per request. Deep source extraction is reserved for deliberate investigation.
        search_depth: "basic",
        topic: "general",
        max_results: 10,
        include_answer: false,
        include_raw_content: false
      }),
      signal: AbortSignal.timeout(25000)
    });
    if (!response.ok) {
      console.error("tavily_search_failed", response.status);
      return NextResponse.json({ ok: false, error: response.status === 401 ? "The search provider rejected the API key. Check TAVILY_API_KEY in Vercel." : "The search provider could not complete the search. Please try again shortly." }, { status: 502 });
    }
    const payload = await response.json();
    const results: TavilyResult[] = Array.isArray(payload.results) ? payload.results : [];
    const saved: string[] = [];
    const savedIds = new Map<string, string>();
    const parsedUrls = new Map<TavilyResult, URL>();
    for (const item of results) {
      if (!item.url) continue;
      try {
        const parsed = new URL(item.url);
        if (["http:", "https:"].includes(parsed.protocol)) parsedUrls.set(item, parsed);
      } catch {
        // Invalid provider URLs remain visible as unqualified raw results; they are never persisted.
      }
    }
    for (const item of results) {
      if (!item.url || !item.title) continue;
      const validUrl = parsedUrls.get(item);
      if (!validUrl) continue;
      const content = (item.raw_content || item.content || "").slice(0, 12000);
      const qualification = qualifyDemand(item, validUrl);
      // Persist only high-confidence, credible-source buyer opportunities. All other search hits stay transient.
      if (!qualification.eligible) continue;
      const category = classifyCategory(item);
      const hash = createHash("sha256").update(validUrl.toString()).digest("hex");
      try {
        const inserted = await pool.query(
          `INSERT INTO demand_signals
           (title, description, category, source_name, source_url, source_published_at,
            evidence_summary, confidence, status, content_hash, qualification_score,
            qualification_status, qualification_reasons, demand_type, qualified_at,
            source_verification_status, buyer_verification_status, supplier_match_status,
            commercial_status, deal_readiness_score)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'content_retrieved','unverified','not_started','not_assessed',0)
           ON CONFLICT (content_hash) DO NOTHING
           RETURNING id`,
          [item.title.slice(0,240), content || null, category, validUrl.hostname, validUrl.toString(),
           item.published_date || null, content || "No extractable evidence supplied by source.",
           typeof item.score === "number" ? Math.max(0, Math.min(1, item.score)) : null,
           "qualified", hash, qualification.score, qualification.status, JSON.stringify(qualification.reasons),
           qualification.demandType, new Date()]
        );
        let recordId = inserted.rows[0]?.id;
        if (recordId) saved.push(validUrl.toString());
        else {
          const existing = await pool.query("SELECT id FROM demand_signals WHERE content_hash=$1 LIMIT 1", [hash]);
          recordId = existing.rows[0]?.id;
        }
        if (recordId) savedIds.set(validUrl.toString(), String(recordId));
      } catch (dbError) {
        console.error("search_result_save_failed", dbError);
      }
    }
    return NextResponse.json({
      ok: true,
      query: query || "Global demand scan",
      searchedAt: new Date().toISOString(),
      results: results.map((item) => {
        const parsed = parsedUrls.get(item);
        const qualification = parsed
          ? qualifyDemand(item, parsed)
          : { score: 0, status: "weak_signal", demandType: "unclear", reasons: ["Invalid or missing source URL"], strengths: [], weaknesses: ["Source URL could not be validated"], eligible: false };
        return {
          id: savedIds.get(item.url || "") || null,
          category: classifyCategory(item),
          title: item.title || "Untitled source",
          url: item.url || "",
          content: item.content || "No source summary was provided.",
          publishedDate: item.published_date || null,
          searchProviderScore: typeof item.score === "number" ? item.score : null,
          qualification,
          saved: Boolean(savedIds.get(item.url || ""))
        };
      }),
      savedCount: saved.length,
      searchCost: { mode: "budget", estimatedCredits: 1, note: "Basic search; deeper research is reserved for selected leads." },
      shortlistedCount: results.filter((item) => {
        const parsed = parsedUrls.get(item);
        return Boolean(parsed && qualifyDemand(item, parsed).eligible);
      }).length,
      note: "Only opportunities scoring 50+ with explicit buyer intent, credible source evidence and an identifiable buyer signal are saved. Search-provider relevance and our qualification score are separate measures. Scores are evidence strength, not win probability. Human approval is required before commercial action."
    });
  } catch (error) {
    console.error("demand_search_failed", error);
    return NextResponse.json({ ok: false, error: "Search failed unexpectedly. Please try again." }, { status: 502 });
  }
}
