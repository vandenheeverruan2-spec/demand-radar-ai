"use client";

import { useMemo, useState } from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, Bell, Building2, CheckCircle2,
  ChevronDown, CircleHelp, Compass, FileSearch, Filter, Globe2, LayoutDashboard,
  Menu, Plus, Search, Settings, ShieldCheck, SlidersHorizontal, Sparkles,
  Target, TrendingUp, Users, X, Zap
} from "lucide-react";

type Signal = {
  title: string; buyer: string; region: string; category: string;
  source: string; date: string; status: "Needs review" | "Qualified" | "Researching";
};

const initialSignals: Signal[] = [
  { title: "Industrial electrical maintenance services", buyer: "Public procurement notice", region: "Netherlands", category: "Services", source: "Tender notice", date: "Today", status: "Needs review" },
  { title: "Solar PV equipment supply", buyer: "Commercial buyer — identity unconfirmed", region: "South Africa", category: "Products", source: "Buyer request", date: "Yesterday", status: "Researching" },
  { title: "Control panel manufacturing partner", buyer: "Engineering project — buyer unconfirmed", region: "Germany", category: "Manufacturing", source: "Project notice", date: "12 Dec", status: "Qualified" },
];

const nav = [
  { label: "Overview", icon: LayoutDashboard },
  { label: "Demand discovery", icon: Compass },
  { label: "Demand inbox", icon: FileSearch },
  { label: "Opportunities", icon: Target },
  { label: "Supplier directory", icon: Building2 },
  { label: "Supplier investigation", icon: ShieldCheck },
  { label: "Deal matching", icon: Zap },
  { label: "Deal desk", icon: Users },
  { label: "Deal pipeline", icon: TrendingUp },
  { label: "AI agent control", icon: Sparkles },
  { label: "Activity history", icon: Activity },
  { label: "Settings", icon: Settings },
];

export default function Home() {
  const [active, setActive] = useState("Overview");
  const [query, setQuery] = useState("");
  const [signals] = useState(initialSignals);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [globalMode, setGlobalMode] = useState(true);
  const filtered = useMemo(() => signals.filter(s => [s.title,s.buyer,s.region,s.category].join(" ").toLowerCase().includes(query.toLowerCase())), [signals, query]);

  const sidebar = (
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">R</div><div><strong>DEMAND RADAR</strong><span>INTELLIGENCE PLATFORM</span></div><button className="icon-btn mobile-close" onClick={() => setMobileOpen(false)}><X size={18}/></button></div>
      <div className="workspace"><div className="workspace-dot"/> <span>My workspace</span><ChevronDown size={15}/></div>
      <div className="nav-label">WORKSPACE</div>
      <nav>{nav.map(item => { const Icon = item.icon; return <button key={item.label} className={active === item.label ? "nav-item active" : "nav-item"} onClick={() => {setActive(item.label);setMobileOpen(false);}}><Icon size={17}/><span>{item.label}</span>{item.label === "Demand inbox" && <b className="nav-count">3</b>}</button>; })}</nav>
      <div className="sidebar-bottom"><div className="agent-card"><div className="agent-heading"><span className="pulse"/> AGENT STATUS</div><strong>Ready for instructions</strong><p>Autonomous research is enabled. Deals remain approval-gated.</p><button onClick={() => setActive("AI agent control")}>Manage agent <ArrowUpRight size={14}/></button></div><div className="profile"><div className="avatar">RV</div><div><strong>Workspace owner</strong><span>Administrator</span></div><MoreIcon/></div></div>
    </aside>
  );

  return (
    <main className="app-shell">
      {sidebar}
      {mobileOpen && <div className="mobile-backdrop" onClick={() => setMobileOpen(false)}>{sidebar}</div>}
      <section className="main-area">
        <header className="topbar"><button className="icon-btn mobile-menu" onClick={() => setMobileOpen(true)}><Menu size={20}/></button><div className="breadcrumbs">Workspace <span>/</span> <strong>{active}</strong></div><div className="top-actions"><div className="system-status"><span className="pulse"/> Systems operational</div><button className="icon-btn" aria-label="Help"><CircleHelp size={18}/></button><button className="icon-btn notification" aria-label="Notifications"><Bell size={18}/><i/></button><div className="avatar small">RV</div></div></header>
        <div className="page-content">
          <div className="welcome-row"><div><div className="eyebrow">GLOBAL INTELLIGENCE WORKSPACE</div><h1>{active === "Overview" ? "Good afternoon. Here's your radar." : active}</h1><p className="subheading">Discover real demand. Investigate supply. Move opportunities forward.</p></div><button className="primary-btn" onClick={() => setActive("Demand discovery")}><Plus size={17}/> Start a discovery scan</button></div>
          <div className="notice"><div className="notice-icon"><ShieldCheck size={18}/></div><div><strong>Evidence-first intelligence</strong><span>Only source-backed information is treated as evidence. Unknown details stay clearly marked as unconfirmed.</span></div><button onClick={() => setActive("AI agent control")}>Agent rules <ArrowUpRight size={14}/></button></div>
          <div className="metric-grid">
            <Metric label="Demand signals" value="—" change="Awaiting live data connection" icon={<Globe2 size={18}/>} />
            <Metric label="Qualified opportunities" value="—" change="No verified records yet" icon={<Target size={18}/>} />
            <Metric label="Potential suppliers" value="—" change="Research not yet run" icon={<Building2 size={18}/>} />
            <Metric label="Deals in progress" value="0" change="No deals recorded" icon={<TrendingUp size={18}/>} />
          </div>
          <div className="section-heading"><div><h2>Demand discovery</h2><p>Search across industries, products, services and procurement markets.</p></div><button className="text-btn" onClick={() => setActive("Demand inbox")}>View demand inbox <ArrowUpRight size={15}/></button></div>
          <div className="search-panel"><div className="search-title"><div className="search-icon"><Search size={19}/></div><div><strong>What demand should we find?</strong><span>Search a market, product, service, buyer need or leave blank for a broad scan.</span></div><span className="global-pill"><Globe2 size={13}/> GLOBAL</span></div><div className="search-row"><Search size={18}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="e.g. industrial electrical services, solar panels, logistics..." /><button className="primary-btn" onClick={() => setActive("Demand discovery")}>Explore demand <ArrowUpRight size={15}/></button></div><div className="search-footer"><label className="toggle-label"><button className={globalMode ? "toggle on" : "toggle"} onClick={() => setGlobalMode(!globalMode)}><i/></button> Global-priority coverage</label><span><SlidersHorizontal size={14}/> Advanced filters coming next</span></div></div>
          <div className="section-heading signals-heading"><div><h2>Recent demand signals</h2><p>Illustrative interface records only — not live verified opportunities.</p></div><button className="filter-btn" onClick={() => setQuery("")}><Filter size={15}/> Clear filter</button></div>
          <div className="signal-list">{filtered.map((s,i) => <div className="signal-row" key={s.title}><div className="signal-symbol"><FileSearch size={18}/></div><div className="signal-main"><strong>{s.title}</strong><span>{s.buyer}</span></div><div className="signal-meta"><span>{s.region}</span><small>{s.category}</small></div><div className="signal-source"><span>{s.source}</span><small>{s.date}</small></div><span className={"status status-"+s.status.toLowerCase().replace(" ","-")}>{s.status}</span><button className="icon-btn row-more" aria-label="Open signal" onClick={() => setActive("Demand inbox")}><ArrowUpRight size={17}/></button></div>)}{filtered.length === 0 && <div className="empty-state">No sample records match that search. Live discovery will be connected in the next build stage.</div>}</div>
          <div className="bottom-grid"><div className="info-card"><div className="card-icon purple"><Sparkles size={18}/></div><div><strong>Autonomous research, controlled execution</strong><p>The agent can discover, investigate, qualify and prepare deal packs. External commitments and outreach require your approval.</p><button onClick={() => setActive("AI agent control")}>Configure agent <ArrowUpRight size={14}/></button></div></div><div className="info-card"><div className="card-icon green"><CheckCircle2 size={18}/></div><div><strong>Trust before transaction</strong><p>Supplier identity, capability, stock, price and availability must be evidenced independently before being treated as verified.</p><button onClick={() => setActive("Supplier investigation")}>Supplier standards <ArrowUpRight size={14}/></button></div></div></div>
          <footer>DEMAND RADAR AI <span>•</span> GLOBAL DEMAND INTELLIGENCE <span>•</span> BUILD 0.1.0</footer>
        </div>
      </section>
    </main>
  );
}

function Metric({label,value,change,icon}:{label:string;value:string;change:string;icon:React.ReactNode}) { return <div className="metric-card"><div className="metric-top"><span>{label}</span><div>{icon}</div></div><strong>{value}</strong><small>{change}</small></div>; }
function MoreIcon(){return <button className="icon-btn" aria-label="Profile options"><ChevronDown size={16}/></button>}
