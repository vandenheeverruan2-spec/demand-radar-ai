import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";

export const runtime = "nodejs";

const STOP = new Set(["with","from","that","this","will","required","supply","services","service","company","supplier","buyer","provide","including","which","their","have","into","project","contract","tender","request","need","needs","and","the","for","are","you","our","your","can","must","shall","including","delivery","quotation","proposal"]);
function terms(value: string) {
  return [...new Set((value.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter(x => !STOP.has(x)))];
}
function overlap(need: string[], evidence: string[]) {
  if (!need.length || !evidence.length) return 0;
  const set = new Set(evidence);
  return Math.round(100 * need.filter(x => set.has(x)).length / Math.max(1, need.length));
}
type DemandRow = { id:string; title:string; description:string|null; category:string|null; quantity:string|null; evidence_summary:string|null; country:string|null; buyer_name:string|null; source_url:string|null };
type SupplierRow = { id:string; legal_name:string; website:string|null; country:string|null; industry:string|null; identity_status:string; verification_level:string|null; evidence_text:string; official_pages:number; capability_evidence:number; verified_evidence:number };
type ProposedMatch = { matchId:string; supplierId:string; supplierName:string; website:string|null; score:number; label:string; gaps:string[]; components:{requirementOverlap:number;categorySignal:boolean;locationSignal:boolean;officialPages:boolean;capabilityEvidence:boolean;humanVerified:boolean} };
function scoreMatch(demand: DemandRow, supplier: SupplierRow) {
  const requirement = [demand.title, demand.description, demand.category, demand.quantity, demand.evidence_summary].filter(Boolean).join(" ");
  const evidence = [supplier.industry, supplier.evidence_text, supplier.legal_name].filter(Boolean).join(" ");
  const keyword = overlap(terms(requirement), terms(evidence));
  const categoryFit = demand.category && supplier.industry && (supplier.industry.toLowerCase().includes(demand.category.toLowerCase()) || demand.category.toLowerCase().includes(supplier.industry.toLowerCase())) ? 15 : 0;
  const geoFit = !demand.country || !supplier.country ? 0 : demand.country.toLowerCase() === supplier.country.toLowerCase() ? 10 : 0;
  const officialEvidence = supplier.official_pages > 0 ? 10 : 0;
  const capabilityEvidence = supplier.capability_evidence > 0 ? 15 : 0;
  const verifiedEvidence = supplier.verified_evidence > 0 ? 15 : 0;
  const raw = Math.min(100, Math.round(keyword * 0.45 + Math.min(categoryFit,10) + Math.min(geoFit,5) + officialEvidence + capabilityEvidence + verifiedEvidence));
  const verifiedGate = supplier.identity_status === "verified" && supplier.verification_level === "human_confirmed";
  const score = verifiedGate ? raw : Math.min(raw, 69);
  const gaps: string[] = [];
  if (supplier.identity_status !== "verified") gaps.push("Supplier legal identity is not verified");
  if (!supplier.official_pages) gaps.push("Official website evidence needs review");
  if (!supplier.capability_evidence) gaps.push("Exact capability is not evidenced");
  if (!supplier.country && demand.country) gaps.push("Supplier operating country is unknown");
  if (!verifiedGate) gaps.push("Supplier has not completed the human verification checklist");
  gaps.push("Confirm price, availability/capacity, lead time, delivery coverage and buyer deadline");
  const label = score >= 80 && verifiedGate ? "Strong evidence-backed fit" : score >= 55 ? "Potential fit — checks required" : score >= 30 ? "Weak/partial fit" : "Insufficient evidence";
  return { score, raw, label, gaps, keyword, categoryFit, geoFit, officialEvidence, capabilityEvidence, verifiedGate };
}

export async function GET() {
  try {
    const result = await pool.query(`
      SELECT m.id AS match_id, m.demand_signal_id, m.supplier_id, m.fit_score, m.rationale, m.evidence_gaps, m.status AS match_status,
             d.title AS demand_title, d.buyer_name, d.category, d.country AS buyer_country, d.budget_amount, d.budget_currency, d.deadline_at,
             s.legal_name AS supplier_name, s.website, s.country AS supplier_country, s.industry, s.identity_status,
             de.id AS deal_id, de.stage AS deal_stage
      FROM matches m
      JOIN demand_signals d ON d.id=m.demand_signal_id
      JOIN suppliers s ON s.id=m.supplier_id
      LEFT JOIN deals de ON de.match_id=m.id
      WHERE d.status='human_accepted' OR m.status='human_selected'
      ORDER BY m.fit_score DESC NULLS LAST, m.created_at DESC
      LIMIT 150
    `);
    return NextResponse.json({ ok:true, matches:result.rows });
  } catch (error) {
    console.error("deal_match_list_failed", error);
    return NextResponse.json({ ok:false, error:"Could not load deal matches." }, { status:503 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    if (body.action === "approve" || body.action === "reject") {
      const matchId = typeof body.matchId === "string" ? body.matchId : "";
      if (!matchId) return NextResponse.json({ok:false,error:"Choose a match first."},{status:400});
      const found = await pool.query("SELECT m.id,m.demand_signal_id,m.supplier_id,d.title,s.legal_name FROM matches m JOIN demand_signals d ON d.id=m.demand_signal_id JOIN suppliers s ON s.id=m.supplier_id WHERE m.id=$1 LIMIT 1",[matchId]);
      if (!found.rowCount) return NextResponse.json({ok:false,error:"Match not found."},{status:404});
      const selectedDemand = await pool.query("SELECT status FROM demand_signals WHERE id=$1",[found.rows[0].demand_signal_id]);
      if (selectedDemand.rows[0]?.status !== "human_accepted") return NextResponse.json({ok:false,error:"This buyer lead is no longer manually accepted. Re-accept it before managing this match."},{status:409});
      if (body.action === "reject") {
        await pool.query("UPDATE matches SET status='rejected_by_human' WHERE id=$1",[matchId]);
        await pool.query("INSERT INTO agent_activity (action,status,summary) VALUES ('match_rejected','completed',$1)",[`Human rejected ${found.rows[0].legal_name} for ${found.rows[0].title}.`]);
        return NextResponse.json({ok:true,status:"rejected_by_human"});
      }
      const existingDeal = await pool.query("SELECT id,stage FROM deals WHERE match_id=$1 ORDER BY created_at DESC LIMIT 1",[matchId]);
      const deal = existingDeal.rowCount ? existingDeal : await pool.query(`INSERT INTO deals (match_id,title,stage,owner_approval_required,approved_at) VALUES ($1,$2,'match_selected',true,NULL) RETURNING id,stage`,[matchId,`${found.rows[0].title} × ${found.rows[0].legal_name}`]);
      await pool.query("UPDATE matches SET status='human_selected' WHERE id=$1",[matchId]);
      await pool.query("INSERT INTO agent_activity (action,status,summary) VALUES ('match_human_selected','completed',$1)",[`Human selected ${found.rows[0].legal_name} for ${found.rows[0].title}; commercial outreach still requires confirmation.`]);
      return NextResponse.json({ok:true,deal:deal.rows[0]||null,status:"human_selected",note:"Human selection recorded. This does not send outreach or confirm a transaction."});
    }
    const demandId = typeof body.demandId === "string" ? body.demandId : "";
    if (!demandId) return NextResponse.json({ok:false,error:"Choose a buyer requirement first."},{status:400});
    const demandResult = await pool.query("SELECT * FROM demand_signals WHERE id=$1 LIMIT 1",[demandId]);
    if (!demandResult.rowCount) return NextResponse.json({ok:false,error:"Buyer requirement not found."},{status:404});
    const demand = demandResult.rows[0] as DemandRow & {status?:string};
    if (demand.status !== "human_accepted") {
      return NextResponse.json({ok:false,error:"You must manually accept this buyer lead in the Demand Inbox before generating supplier matches."},{status:409});
    }
    const supplierResult = await pool.query(`
      SELECT s.id,s.legal_name,s.website,s.country,s.industry,s.identity_status,s.verification_level,
             COALESCE(string_agg(e.claim,' ') FILTER (WHERE e.claim_type IN ('products_services','capability','discovery_search')),'') AS evidence_text,
             COUNT(*) FILTER (WHERE e.claim_type IN ('official_page','products_services'))::int AS official_pages,
             COUNT(*) FILTER (WHERE e.claim_type IN ('capability','products_services'))::int AS capability_evidence,
             COUNT(*) FILTER (WHERE e.verified=true)::int AS verified_evidence
      FROM suppliers s LEFT JOIN supplier_evidence e ON e.supplier_id=s.id
      GROUP BY s.id
      ORDER BY s.created_at DESC
      LIMIT 250
    `);
    let created=0, updated=0;
    const proposed:ProposedMatch[]=[];
    for (const supplier of supplierResult.rows as SupplierRow[]) {
      const fit=scoreMatch(demand,supplier);
      if (fit.score < 50) continue;
      const rationale = `${fit.label}. Requirement overlap ${fit.keyword}/100; category signal ${fit.categoryFit ? "found" : "not found"}; location signal ${fit.geoFit ? "found" : "not established"}. This is a research score, not a win probability.`;
      const saved = await pool.query(`
        INSERT INTO matches (demand_signal_id,supplier_id,fit_score,rationale,evidence_gaps,status)
        VALUES ($1,$2,$3,$4,$5::jsonb,'suggested')
        ON CONFLICT (demand_signal_id,supplier_id)
        DO UPDATE SET fit_score=EXCLUDED.fit_score,rationale=EXCLUDED.rationale,evidence_gaps=EXCLUDED.evidence_gaps
        RETURNING id,(xmax=0) AS inserted
      `,[demandId,supplier.id,fit.score,rationale,JSON.stringify(fit.gaps)]);
      if(saved.rows[0].inserted) created++; else updated++;
      proposed.push({matchId:saved.rows[0].id,supplierId:supplier.id,supplierName:supplier.legal_name,website:supplier.website,score:fit.score,label:fit.label,gaps:fit.gaps,components:{requirementOverlap:fit.keyword,categorySignal:fit.categoryFit>0,locationSignal:fit.geoFit>0,officialPages:fit.officialEvidence>0,capabilityEvidence:fit.capabilityEvidence>0,humanVerified:fit.verifiedGate}});
    }
    await pool.query("UPDATE demand_signals SET supplier_match_status=$2, updated_at=NOW() WHERE id=$1",[demandId,proposed.length?"candidates_found_unverified":"no_candidates"]);
    await pool.query("INSERT INTO agent_activity (action,status,summary,source_url) VALUES ('deal_matching','completed',$1,$2)",[`Compared ${supplierResult.rows.length} suppliers against buyer requirement; ${proposed.length} potential matches; human approval required.`,demand.source_url || null]);
    return NextResponse.json({ok:true,demand:{id:demand.id,title:demand.title,buyer:demand.buyer_name},scanned:supplierResult.rows.length,created,updated,matches:proposed.sort((a,b)=>b.score-a.score),note:"Scores indicate evidence fit only, not win probability. No supplier or deal was approved automatically."});
  } catch (error) {
    console.error("deal_matching_failed",error);
    return NextResponse.json({ok:false,error:"Deal matching failed. Please try again."},{status:503});
  }
}
