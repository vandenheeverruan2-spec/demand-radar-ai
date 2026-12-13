import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({
    ok: true,
    app: "Demand Radar AI",
    status: "foundation",
    databaseConfigured: Boolean(process.env.DATABASE_URL),
    searchConfigured: Boolean(process.env.TAVILY_API_KEY),
    timestamp: new Date().toISOString(),
  });
}
