import { NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  let databaseConnected = false;
  try {
    await pool.query("SELECT 1");
    databaseConnected = true;
  } catch (error) {
    console.error("health_database_check_failed", error);
  }
  const searchConfigured = Boolean(process.env.TAVILY_API_KEY);
  return NextResponse.json({
    ok: databaseConnected,
    app: "Demand Radar AI",
    status: databaseConnected && searchConfigured ? "services_configured" : "setup_required",
    databaseConfigured: Boolean(process.env.DATABASE_URL),
    databaseConnected,
    searchConfigured,
    timestamp: new Date().toISOString()
  }, { status: databaseConnected ? 200 : 503 });
}
