import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const limit = Math.min(50, Math.max(1, Number(params.get("limit")) || 20));
    const offset = Math.max(0, Number(params.get("offset")) || 0);
    const [result, totals, accepted] = await Promise.all([
      pool.query(
        `SELECT id, title, description, buyer_name, category, industry, region, country,
                source_name, source_url, source_published_at, discovered_at, status,
                evidence_summary, confidence, qualification_score, qualification_status,
                qualification_reasons, demand_type, source_verification_status,
                buyer_verification_status, supplier_match_status, commercial_status, deal_readiness_score,
                COALESCE((SELECT json_agg(json_build_object('supplier_id', s.id, 'supplier_name', s.legal_name, 'website', s.website, 'fit_score', m.fit_score, 'status', m.status) ORDER BY m.fit_score DESC)
                          FROM matches m JOIN suppliers s ON s.id = m.supplier_id WHERE m.demand_signal_id = demand_signals.id), '[]'::json) AS supplier_candidates
         FROM demand_signals
         WHERE (qualification_score >= 50 AND demand_type = 'buyer_request_candidate' AND (qualification_reasons::text ILIKE '%Recognised procurement or tender source signal%' OR qualification_reasons::text ILIKE '%Government or institutional source domain%')) OR (qualification_score IS NULL AND status IN ('needs_review','human_accepted'))
         ORDER BY COALESCE(qualification_score, 0) DESC, discovered_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE discovered_at >= date_trunc('day', NOW()))::int AS added_today,
           COUNT(*) FILTER (WHERE status IN ('needs_review','new'))::int AS needs_review,
           COUNT(*) FILTER (WHERE qualification_score >= 50 AND demand_type = 'buyer_request_candidate')::int AS shortlisted,
           COUNT(*) FILTER (WHERE status = 'human_accepted')::int AS human_accepted,
           COUNT(*) FILTER (WHERE status = 'human_rejected')::int AS human_rejected,
           COUNT(*) FILTER (WHERE buyer_verification_status = 'verified')::int AS verified_buyers,
           COUNT(*) FILTER (WHERE buyer_verification_status IS DISTINCT FROM 'verified')::int AS pending_buyer_checks,
           COUNT(*) FILTER (WHERE supplier_match_status IN ('matched','candidates_found_unverified'))::int AS supplier_matched,
           COUNT(*) FILTER (WHERE commercial_status = 'feasible' AND buyer_verification_status = 'verified' AND supplier_match_status = 'matched')::int AS deal_ready
         FROM demand_signals
         WHERE (qualification_score >= 50 AND demand_type = 'buyer_request_candidate' AND (qualification_reasons::text ILIKE '%Recognised procurement or tender source signal%' OR qualification_reasons::text ILIKE '%Government or institutional source domain%')) OR (qualification_score IS NULL AND status IN ('needs_review','human_accepted'))`
      ),
      pool.query(`SELECT id,title,description,buyer_name,category,country,source_name,source_url,discovered_at,status,qualification_score FROM demand_signals WHERE status='human_accepted' ORDER BY updated_at DESC LIMIT 100`)
    ]);
    const stats = totals.rows[0];
    return NextResponse.json({
      ok: true,
      signals: result.rows,
      accepted_signals: accepted.rows,
      stats,
      pagination: { limit, offset, returned: result.rows.length, hasMore: offset + result.rows.length < stats.total }
    });
  } catch (error) {
    console.error("demand_list_failed", error);
    return NextResponse.json({ ok: false, error: "Could not load demand signals. Check the database connection." }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (body.action === "accept" || body.action === "reject") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return NextResponse.json({ ok:false, error:"Choose a demand lead first." }, { status:400 });
      const status = body.action === "accept" ? "human_accepted" : "human_rejected";
      const updated = await pool.query("UPDATE demand_signals SET status=$2, updated_at=NOW() WHERE id=$1 RETURNING id,title,status", [id,status]);
      if (!updated.rowCount) return NextResponse.json({ ok:false, error:"Demand lead not found." }, { status:404 });
      const activityAction = body.action === "accept" ? "demand_human_accepted" : "demand_human_rejected";
      await pool.query("INSERT INTO agent_activity (action,status,summary) VALUES ($1,$2,$3)", [activityAction, "completed", "Human " + body.action + "ed demand lead: " + updated.rows[0].title]);
      return NextResponse.json({ ok:true, signal:updated.rows[0], note:"Human decision recorded. AI discovery and matching never accept leads automatically." });
    }
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const buyerName = typeof body.buyerName === "string" ? body.buyerName.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const country = typeof body.country === "string" ? body.country.trim() : "";
    const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
    const sourceName = typeof body.sourceName === "string" ? body.sourceName.trim() : "";
    if (!title || title.length > 240) {
      return NextResponse.json({ ok: false, error: "Enter a title of 1–240 characters." }, { status: 400 });
    }
    if (sourceUrl) {
      try { const url = new URL(sourceUrl); if (!["http:", "https:"].includes(url.protocol)) throw new Error(); }
      catch { return NextResponse.json({ ok: false, error: "Source URL must be a valid http or https link." }, { status: 400 }); }
    }
    const result = await pool.query(
      `INSERT INTO demand_signals
       (title, description, buyer_name, buyer_identity_status, category, country,
        source_name, source_url, evidence_summary, status)
       VALUES ($1,$2,$3,'unconfirmed',$4,$5,$6,$7,$8,'needs_review')
       RETURNING id, title, description, buyer_name, category, country, source_name, source_url, discovered_at, status`,
      [title, description || null, buyerName || null, category || null, country || null,
       sourceName || (sourceUrl ? new URL(sourceUrl).hostname : "Manual entry"),
       sourceUrl || "https://manual-entry.invalid", description || "Manually entered; not independently verified."]
    );
    return NextResponse.json({ ok: true, signal: result.rows[0] }, { status: 201 });
  } catch (error) {
    console.error("demand_create_failed", error);
    return NextResponse.json({ ok: false, error: "Could not save the signal. Check the database connection and try again." }, { status: 503 });
  }
}
