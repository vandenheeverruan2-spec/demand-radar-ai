import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

type TavilyResult = { title?: string; url?: string; content?: string; score?: number; published_date?: string };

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
      const hash = createHash("sha256").update(validUrl.toString()).digest("hex");
      try {
        const inserted = await pool.query(
          `INSERT INTO demand_signals
           (title, description, category, source_name, source_url, source_published_at,
            evidence_summary, confidence, status, content_hash)
           VALUES ($1,$2,'Unclassified',$3,$4,$5,$6,$7,'needs_review',$8)
           ON CONFLICT (content_hash) DO NOTHING
           RETURNING id`,
          [item.title.slice(0,240), content || null, validUrl.hostname, validUrl.toString(),
           item.published_date || null, content || "No extractable evidence supplied by source.",
           typeof item.score === "number" ? Math.max(0, Math.min(1, item.score)) : null, hash]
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
        score: typeof item.score === "number" ? item.score : null
      })),
      savedCount: saved.length,
      note: "Search results are candidate sources, not verified buyer requests. Review each source before treating it as genuine demand."
    });
  } catch (error) {
    console.error("demand_search_failed", error);
    return NextResponse.json({ ok: false, error: "Search failed unexpectedly. Please try again." }, { status: 502 });
  }
}
