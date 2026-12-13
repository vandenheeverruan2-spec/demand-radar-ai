import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

type SearchResult = { title?: string; url?: string; content?: string; raw_content?: string };

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch { return null; }
}

function tokens(value: string) {
  return new Set(value.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
}

function overlapScore(need: string, supplier: string) {
  const a = tokens(need);
  const b = tokens(supplier);
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const token of a) if (b.has(token)) common++;
  return Math.min(85, Math.round((common / Math.max(1, Math.min(a.size, 12))) * 85));
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return NextResponse.json({ ok: false, error: "Search provider is not configured." }, { status: 503 });
  try {
    const body = await request.json();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return NextResponse.json({ ok: false, error: "A demand record ID is required." }, { status: 400 });
    const found = await pool.query("SELECT id,title,description,buyer_name,source_url,source_name,country FROM demand_signals WHERE id=$1 LIMIT 1", [id]);
    if (!found.rowCount) return NextResponse.json({ ok: false, error: "Demand record not found." }, { status: 404 });
    const demand = found.rows[0];
    const sourceUrl = safeUrl(demand.source_url || "");
    if (!sourceUrl || sourceUrl.hostname === "manual-entry.invalid") {
      return NextResponse.json({ ok: false, error: "This record has no original public source to investigate." }, { status: 400 });
    }

    const extractResponse = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, urls: [sourceUrl.toString()], extract_depth: "advanced" }),
      signal: AbortSignal.timeout(25000)
    });
    let sourceText = "";
    let sourceExtracted = false;
    if (extractResponse.ok) {
      const extracted = await extractResponse.json();
      const item = Array.isArray(extracted.results) ? extracted.results[0] : null;
      sourceText = String(item?.raw_content || item?.content || "").slice(0, 18000);
      sourceExtracted = sourceText.length > 200;
    }
    const lower = sourceText.toLowerCase();
    const closed = /tender closed|submission deadline passed|contract awarded|opportunity expired|cancelled|canceled|withdrawn/.test(lower);
    const explicitDemand = /request for quotation|request for proposal|invitation to tender|invitation to bid|submit (a |your )?(bid|quotation|proposal)|supplier wanted|seeking suppliers|supply and deliver/.test(lower);
    const buyerName = String(demand.buyer_name || "").trim();
    const buyerEvidence = buyerName.length > 2 && lower.includes(buyerName.toLowerCase());
    const sourceStatus = !sourceExtracted ? "extract_failed" : closed ? "closed_or_expired" : explicitDemand ? "demand_language_found" : "content_review_required";
    const buyerStatus = buyerEvidence ? "identity_evidence_found_manual_check" : "unconfirmed";
    await pool.query(
      "UPDATE demand_signals SET description=COALESCE(NULLIF(description,''),$2), evidence_summary=$2, source_verification_status=$3, buyer_verification_status=$4, commercial_status='not_assessed', deal_readiness_score=0, updated_at=NOW() WHERE id=$1",
      [id, sourceText || "The original source could not be extracted. Existing search summary retained.", sourceStatus, buyerStatus]
    );

    const need = [demand.title, demand.description || "", sourceText.slice(0, 5000)].join(" ");
    const supplierQuery = `Find real companies that supply or provide: ${String(demand.title).slice(0,180)}. Return supplier company websites and evidence of relevant products or services. Exclude directories, generic articles and the buyer itself. ${demand.country ? "Prefer suppliers able to serve " + demand.country + " but include international suppliers." : "Search globally."}`;
    const supplierResponse = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, query: supplierQuery, search_depth: "advanced", max_results: 8, include_raw_content: true, include_answer: false }),
      signal: AbortSignal.timeout(25000)
    });
    let supplierCandidates = 0;\n    const candidateCards: { name:string; website:string; sourceUrl:string; evidence:string; location:string; status:string }[] = [];
    if (supplierResponse.ok) {
      const payload = await supplierResponse.json();
      const candidates: SearchResult[] = Array.isArray(payload.results) ? payload.results : [];
      for (const candidate of candidates) {
        const url = safeUrl(candidate.url || "");
        const title = String(candidate.title || "").trim();
        if (!url || !title || url.hostname === sourceUrl.hostname) continue;
        const existing = await pool.query("SELECT id FROM suppliers WHERE website=$1 LIMIT 1", [url.origin]);
        let supplierId: string;
        if (existing.rowCount) {
          supplierId = existing.rows[0].id;
        } else {
          const inserted = await pool.query(
            "INSERT INTO suppliers (legal_name,website,country,industry,identity_status,verification_notes) VALUES ($1,$2,$3,$4,'unverified',$5) RETURNING id",
            [title.slice(0,240), url.origin, null, "Unclassified", "Discovered from public search; location, legal identity and capability not yet verified."]
          );
          supplierId = inserted.rows[0].id;
        }
        const evidence = String(candidate.raw_content || candidate.content || "").slice(0,5000);\n        candidateCards.push({ name:title.slice(0,240), website:url.origin, sourceUrl:url.toString(), evidence:evidence.slice(0,700), location:"", status:"Location not independently confirmed" });
        const matchScore = overlapScore(need, title + " " + evidence);
        const already = await pool.query("SELECT id FROM matches WHERE demand_signal_id=$1 AND supplier_id=$2 LIMIT 1", [id, supplierId]);
        if (!already.rowCount) {
          await pool.query(
            "INSERT INTO matches (demand_signal_id,supplier_id,fit_score,rationale,evidence_gaps,status) VALUES ($1,$2,$3,$4,$5::jsonb,'suggested')",
            [id, supplierId, matchScore, "Preliminary text-overlap candidate only. Supplier capability, stock, delivery, pricing and buyer fit are not verified.", JSON.stringify(["Verify legal identity","Confirm product/service capability","Confirm stock or delivery capacity","Obtain price and lead time","Confirm buyer requirement is still open"])]
          );
          supplierCandidates++;
        }
        await pool.query(
          "INSERT INTO supplier_evidence (supplier_id,claim_type,claim,source_url,source_name,confidence,verified) VALUES ($1,'public_search_result',$2,$3,$4,$5,false)",
          [supplierId, evidence || title, url.toString(), url.hostname, null]
        );
      }
    }
    await pool.query(
      "UPDATE demand_signals SET supplier_match_status=CASE WHEN EXISTS (SELECT 1 FROM matches WHERE demand_signal_id=$1) THEN 'candidates_found_unverified' ELSE 'no_candidate_found' END, updated_at=NOW() WHERE id=$1",
      [id]
    );
    await pool.query(
      "INSERT INTO agent_activity (action,status,summary,source_url) VALUES ('demand_investigation','completed',$1,$2)",
      [`Source extraction: ${sourceStatus}. Buyer: ${buyerStatus}. New supplier candidates: ${supplierCandidates}. No supplier or buyer is automatically marked verified.`, sourceUrl.toString()]
    );
    return NextResponse.json({
      ok: true,
      demandTitle: demand.title,\n      candidates: candidateCards,\n      investigation: { demandId: id, sourceStatus, buyerStatus, sourceExtracted, explicitDemandLanguage: explicitDemand, closedOrExpiredLanguage: closed, supplierCandidates, buyerVerified: false, dealReady: false },
      note: "Supplier candidates are discovery suggestions, not verified suppliers or confirmed matches. A human must verify buyer identity, live demand, supplier capability, pricing, stock, delivery and commercial terms."
    });
  } catch (error) {
    console.error("demand_investigation_failed", error);
    return NextResponse.json({ ok: false, error: "Investigation could not be completed. Please try again." }, { status: 502 });
  }
}
