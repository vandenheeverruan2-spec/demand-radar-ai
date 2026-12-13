import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

type TavilyResult = { title?: string; url?: string; content?: string; score?: number; published_date?: string };

function qualifyDemand(item: TavilyResult, url: URL) {
  const title = item.title || "";
  const content = item.content || "";
  const text = `${title} ${content}`.toLowerCase();
  const reasons: string[] = [];
  let score = 0;
  const intent = /request for (proposal|quotation|quote)|rfp|rfq|invitation to tender|open tender|procurement notice|seeking (a |an |)supplier|looking for (a |an |)supplier|supplier wanted|purchase requirement|buyers? (seeking|looking)|contract opportunity/.test(text);
  const buyer = /\b(ltd|limited|inc\.?|corp\.?|corporation|llc|plc|municipality|department|ministry|authority|university|hospital|airport|utility)\b/.test(text);
  const actionable = /\b(supply|deliver|install|provide|purchase|procure|contract|bid|quotation|proposal)\b/.test(text);
  const deadline = /\b(deadline|closing date|submission date|due date|tender closes|bids? close)\b/.test(text);
  const quantity = /\b\d[\d,]*(?:\.\d+)?\s*(units?|pieces?|tonnes?|tons?|kg|mw|kw|metres?|meters?|litres?|liters?|vehicles?|systems?|sites?)\b/.test(text);
  const guide = /\b(how to|what is|guide to|template|sample rfp|rfp template|explained|definition of|top \d+|tips for|course|webinar|blog)\b/.test(text);
  const closed = /\b(closed|awarded|cancelled|canceled|withdrawn|expired|results announced|contract awarded)\b/.test(text);
  if (intent) { score += 35; reasons.push("Explicit buyer/procurement intent language"); }
  if (buyer) { score += 15; reasons.push("Organisation-type evidence appears in the source"); }
  if (actionable) { score += 10; reasons.push("Actionable purchase or supply requirement"); }
  if (deadline) { score += 10; reasons.push("Submission or closing-date language"); }
  if (quantity) { score += 10; reasons.push("Specific quantity or scale mentioned"); }
  const domain = url.hostname.toLowerCase();
  if (/\.gov\.|\.gov$|\.edu\.|\.ac\.|\.int$/.test(domain) || /procurement|tenders?|sourcing|supplychain/.test(domain)) {
    score += 10; reasons.push("Procurement or institutional source-domain signal");
  }
  if (item.published_date && !Number.isNaN(Date.parse(item.published_date))) {
    const ageDays = (Date.now() - Date.parse(item.published_date)) / 86400000;
    if (ageDays <= 30) { score += 10; reasons.push("Published within the last 30 days"); }
    else if (ageDays <= 90) { score += 5; reasons.push("Published within the last 90 days"); }
    else if (ageDays > 365) { score -= 20; reasons.push("Source is more than one year old"); }
  }
  if (guide) { score -= 45; reasons.push("Educational, template or generic content penalty"); }
  if (closed) { score -= 35; reasons.push("Closed, awarded or cancelled opportunity penalty"); }
  if (!intent) reasons.push("No clear active buyer request detected");
  if (!buyer) reasons.push("Buyer organisation not clearly evidenced");
  score = Math.max(0, Math.min(100, score));
  const eligible = score >= 90 && intent && !guide && !closed;
  return { score, status: eligible ? "shortlisted" : score >= 75 ? "investigate" : score >= 50 ? "needs_review" : "rejected", demandType: guide ? "informational" : closed ? "closed_opportunity" : intent ? "buyer_request_candidate" : "unclear", reasons, eligible };
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return NextResponse.json({ ok: false, error: "Live search is not configured yet. Add TAVILY_API_KEY to the Vercel project and redeploy." }, { status: 503 });

  try {
    const body = await request.json();
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length > 180) return NextResponse.json({ ok: false, error: "Search terms must be 180 characters or fewer." }, { status: 400 });
    const demandQuery = query
      ? `(${query}) (request for proposal OR request for quotation OR tender OR procurement OR seeking supplier OR looking for vendor OR purchase requirement OR contract opportunity)`
      : `(request for proposal OR request for quotation OR tender OR procurement OR seeking supplier OR looking for vendor OR purchase requirement) global commercial demand opportunities`;

    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query: demandQuery,
        search_depth: "advanced",
        topic: "general",
        max_results: 12,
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
    const saved = [];
    for (const item of results) {
      if (!item.url || !item.title) continue;
      let validUrl: URL;
      try { validUrl = new URL(item.url); if (!["http:", "https:"].includes(validUrl.protocol)) continue; } catch { continue; }
      const content = (item.content || "").slice(0, 5000);
      const qualification = qualifyDemand(item, validUrl);
      const hash = createHash("sha256").update(validUrl.toString()).digest("hex");
      try {
        const inserted = await pool.query(
          `INSERT INTO demand_signals
           (title, description, category, source_name, source_url, source_published_at,
            evidence_summary, confidence, status, content_hash, qualification_score,
            qualification_status, qualification_reasons, demand_type, qualified_at)
           VALUES ($1,$2,'Unclassified',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (content_hash) DO NOTHING
           RETURNING id`,
          [item.title.slice(0,240), content || null, validUrl.hostname, validUrl.toString(),
           item.published_date || null, content || "No extractable evidence supplied by source.",
           typeof item.score === "number" ? Math.max(0, Math.min(1, item.score)) : null,
           qualification.status === "shortlisted" ? "qualified" : "needs_review", hash,
           qualification.score, qualification.status, JSON.stringify(qualification.reasons),
           qualification.demandType, qualification.eligible ? new Date() : null]
        );
        if (inserted.rowCount) saved.push(validUrl.toString());
      } catch (dbError) {
        console.error("search_result_save_failed", dbError);
      }
    }
    return NextResponse.json({
      ok: true,
      query: query || "Global demand scan",
      searchedAt: new Date().toISOString(),
      results: results.map((item) => ({
        title: item.title || "Untitled source",
        url: item.url || "",
        content: item.content || "No source summary was provided.",
        publishedDate: item.published_date || null,
        score: typeof item.score === "number" ? item.score : null,
        qualification: qualifyDemand(item, new URL(item.url || "https://unknown.invalid"))
      })),
      savedCount: saved.length,
      shortlistedCount: results.filter((item) => item.url && qualifyDemand(item, new URL(item.url)).eligible).length,
      note: "Only sources scoring 90+ with explicit buyer-intent evidence enter the shortlist. Scores are evidence-quality heuristics, not proven win probabilities; shortlisted buyers and requirements still need human verification."
    });
  } catch (error) {
    console.error("demand_search_failed", error);
    return NextResponse.json({ ok: false, error: "Search failed unexpectedly. Please try again." }, { status: 502 });
  }
}
