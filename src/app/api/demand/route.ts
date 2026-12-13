import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  try {
    const result = await pool.query(
      `SELECT id, title, description, buyer_name, category, industry, region, country,
              source_name, source_url, source_published_at, discovered_at, status,
              evidence_summary, confidence
       FROM demand_signals
       ORDER BY discovered_at DESC
       LIMIT 100`
    );
    return NextResponse.json({ ok: true, signals: result.rows });
  } catch (error) {
    console.error("demand_list_failed", error);
    return NextResponse.json({ ok: false, error: "Could not load demand signals. Check the database connection." }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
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
