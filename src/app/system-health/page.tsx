"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, ArrowLeft, CheckCircle2, CircleAlert, RefreshCw, Server, ShieldCheck } from "lucide-react";

type Health = {
  ok: boolean;
  app?: string;
  status?: string;
  databaseConfigured?: boolean;
  databaseConnected?: boolean;
  searchConfigured?: boolean;
  timestamp?: string;
};

function State({ good, label }: { good: boolean; label: string }) {
  return <span style={{display:"inline-flex",alignItems:"center",gap:7,fontSize:12,fontWeight:700,color:good?"#15803d":"#b45309"}}>
    <span style={{width:8,height:8,borderRadius:99,background:good?"#16a34a":"#f59e0b"}} />{label}
  </span>;
}

export default function SystemHealthPage() {
  const [health,setHealth] = useState<Health|null>(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");

  const check = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/health",{cache:"no-store"});
      const data = await response.json() as Health;
      setHealth(data);
      if (!response.ok && !data.databaseConnected) setError("The database did not respond. Check DATABASE_URL and the Neon database status in Vercel.");
    } catch {
      setError("The health endpoint could not be reached. Check the deployment and try again.");
    } finally { setBusy(false); }
  },[]);

  useEffect(()=>{ void check(); },[check]);

  const databaseReady = Boolean(health?.databaseConnected);
  const searchReady = Boolean(health?.searchConfigured);
  const operational = databaseReady && searchReady;

  return <main style={{minHeight:"100vh",background:"#0b1020",color:"#edf2ff",padding:"28px 18px",fontFamily:"Arial,sans-serif"}}>
    <div style={{maxWidth:920,margin:"0 auto"}}>
      <a href="/" style={{display:"inline-flex",alignItems:"center",gap:8,color:"#a9b6d0",textDecoration:"none",fontSize:13,marginBottom:28}}><ArrowLeft size={16}/> Back to Demand Radar</a>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:16,flexWrap:"wrap"}}>
        <div><div style={{fontSize:11,letterSpacing:2,color:"#8293b5",fontWeight:700}}>DEMAND RADAR AI · OPERATIONS</div><h1 style={{fontSize:32,margin:"10px 0 8px"}}>System health</h1><p style={{color:"#9aa8c1",fontSize:14,margin:0}}>A safe readiness check for the services behind your workspace.</p></div>
        <button onClick={()=>void check()} disabled={busy} style={{display:"inline-flex",alignItems:"center",gap:9,border:"1px solid #35425f",borderRadius:9,padding:"11px 15px",background:"#17223a",color:"#fff",fontWeight:700,cursor:"pointer"}}><RefreshCw size={15} style={{animation:busy?"spin 1s linear infinite":undefined}}/>{busy?"Checking…":"Run check"}</button>
      </div>

      <section style={{marginTop:28,border:"1px solid #293653",background:"#121b2e",borderRadius:14,padding:22}}>
        <div style={{display:"flex",alignItems:"center",gap:12}}><Activity size={20} color="#7dd3fc"/><strong style={{fontSize:16}}>Overall readiness</strong><span style={{marginLeft:"auto"}}><State good={operational} label={health?operational?"Core services ready":"Setup required":"Checking"} /></span></div>
        <p style={{color:"#aab6cc",fontSize:13,lineHeight:1.6,margin:"14px 0 0"}}>{operational?"Database and search configuration are present. You can run demand discovery from the main workspace.":"One or more required services need attention before live demand discovery can run."}</p>
      </section>

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:14,marginTop:16}}>
        <section style={{border:"1px solid #293653",background:"#121b2e",borderRadius:12,padding:20}}>
          <Server size={19} color="#7dd3fc"/><h2 style={{fontSize:15,margin:"14px 0 10px"}}>Neon / PostgreSQL</h2>
          <State good={databaseReady} label={databaseReady?"Connected":"Not connected"}/>
          <p style={{fontSize:12,color:"#9aa8c1",lineHeight:1.6}}>Configuration: {health?.databaseConfigured?"Present":"Missing"}. Connection is tested with a read-only SELECT 1 query.</p>
        </section>
        <section style={{border:"1px solid #293653",background:"#121b2e",borderRadius:12,padding:20}}>
          <Activity size={19} color="#7dd3fc"/><h2 style={{fontSize:15,margin:"14px 0 10px"}}>Tavily search</h2>
          <State good={searchReady} label={searchReady?"API key configured":"Configuration missing"}/>
          <p style={{fontSize:12,color:"#9aa8c1",lineHeight:1.6}}>This check only verifies that a key is configured. It does not make a search request or consume search credits.</p>
        </section>
        <section style={{border:"1px solid #293653",background:"#121b2e",borderRadius:12,padding:20}}>
          <ShieldCheck size={19} color="#7dd3fc"/><h2 style={{fontSize:15,margin:"14px 0 10px"}}>Approval safeguards</h2>
          <State good label="Enabled in workflow"/>
          <p style={{fontSize:12,color:"#9aa8c1",lineHeight:1.6}}>Lead acceptance and match selection remain human-controlled. No outreach or deal commitment is triggered by this health check.</p>
        </section>
      </div>

      {error&&<div style={{marginTop:16,padding:14,borderRadius:9,border:"1px solid #854d0e",background:"#422006",color:"#fde68a",fontSize:13,display:"flex",gap:9,alignItems:"center"}}><CircleAlert size={17}/>{error}</div>}
      {health?.timestamp&&<p style={{fontSize:11,color:"#71809c",marginTop:18}}>Last checked: {new Date(health.timestamp).toLocaleString()}</p>}
      <div style={{marginTop:24,padding:17,borderRadius:10,background:"#101a2b",border:"1px solid #293653",fontSize:12,color:"#9aa8c1",lineHeight:1.7}}>
        <strong style={{color:"#e2e8f0"}}>Privacy and cost controls</strong><br/>This page never displays environment-variable values. Health checks do not call Tavily, OpenAI, or any external search provider.
      </div>
    </div>
  </main>;
}
