-- Demand Radar AI initial schema
-- Evidence-led records only. Unknown information must remain NULL.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS demand_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  buyer_name TEXT,
  buyer_identity_status TEXT NOT NULL DEFAULT 'unconfirmed',
  category TEXT,
  industry TEXT,
  region TEXT,
  country TEXT,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_published_at TIMESTAMPTZ,
  discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deadline_at TIMESTAMPTZ,
  budget_amount NUMERIC(18,2),
  budget_currency CHAR(3),
  quantity TEXT,
  evidence_summary TEXT,
  confidence NUMERIC(4,3),
  status TEXT NOT NULL DEFAULT 'new',
  content_hash TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name TEXT NOT NULL,
  trading_name TEXT,
  website TEXT,
  country TEXT,
  industry TEXT,
  identity_status TEXT NOT NULL DEFAULT 'unverified',
  verification_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS supplier_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  claim_type TEXT NOT NULL,
  claim TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_name TEXT,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confidence NUMERIC(4,3),
  verified BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  demand_signal_id UUID NOT NULL REFERENCES demand_signals(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  fit_score NUMERIC(5,2),
  rationale TEXT,
  evidence_gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'suggested',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (demand_signal_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS deals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID REFERENCES matches(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'identified',
  commission_terms TEXT,
  owner_approval_required BOOLEAN NOT NULL DEFAULT TRUE,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT,
  source_url TEXT,
  cost_units NUMERIC(12,4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_demand_region ON demand_signals(country, region);
CREATE INDEX IF NOT EXISTS idx_demand_status ON demand_signals(status);
CREATE INDEX IF NOT EXISTS idx_supplier_country ON suppliers(country);
CREATE INDEX IF NOT EXISTS idx_activity_created ON agent_activity(created_at DESC);
