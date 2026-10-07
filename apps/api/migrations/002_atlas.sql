-- ATLAS domain tables (blueprint 03 section 7) plus Appendix C agent telemetry, with tenant_id, audit timestamps and
-- row-level security on everything that belongs to one organization. Parcel and comp geometry is PostGIS (the blueprint's
-- GEOMETRY(POLYGON,4326)); the web app gets the same rings as GeoJSON.
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE parcels (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  parcel_number TEXT NOT NULL,
  address TEXT,
  geom GEOMETRY(POLYGON,4326),
  area_sqft NUMERIC,
  current_use TEXT,
  owner_metadata JSONB,
  district_code TEXT NOT NULL,                             -- (+)
  submarket TEXT,                                          -- (+)
  overlays TEXT[] DEFAULT '{}',                            -- (+) e.g. TO transit overlay, WF waterfront
  local JSONB NOT NULL,                                    -- (+) metre frame rectangle for the calculators and the scene
  existing_height_ft INT DEFAULT 0,                        -- (+)
  flood_zone TEXT,                                         -- (+)
  heat DOUBLE PRECISION,                                   -- (+)
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (tenant_id, parcel_number)
);
CREATE INDEX parcels_geom ON parcels USING GIST (geom);
CREATE INDEX parcels_tenant_district ON parcels (tenant_id, district_code);

CREATE TABLE zoning_rules (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+) a tenant's own rule library
  jurisdiction TEXT,
  district_code TEXT,
  section TEXT,                                            -- (+) citation
  topic TEXT,                                              -- (+)
  effective_date DATE,
  source_uri TEXT,
  structured_rules JSONB,                                  -- filled by the zoning agent's findings
  raw_text TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX zoning_rules_tenant_district ON zoning_rules (tenant_id, district_code);

CREATE TABLE parcel_zoning (
  parcel_id UUID REFERENCES parcels(id),
  zoning_rule_id UUID REFERENCES zoning_rules(id),
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  confidence DOUBLE PRECISION,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (parcel_id, zoning_rule_id)
);

CREATE TABLE comps (                                        -- (+) rent, land-sale and project comparables
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  submarket TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('rent','sale','project')),
  use_type TEXT NOT NULL,
  value NUMERIC NOT NULL,
  year INT,
  size_sqft NUMERIC,
  geom GEOMETRY(POINT,4326),
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX comps_geom ON comps USING GIST (geom);
CREATE INDEX comps_tenant_submarket ON comps (tenant_id, submarket);

CREATE TABLE city_layers (                                  -- (+) hazards, transit, amenities, roads, submarkets, districts, per tenant
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  layer TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (tenant_id, layer)
);

CREATE TABLE analyses (                                     -- (+) one multi-agent run on a parcel
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  parcel_id UUID NOT NULL REFERENCES parcels(id),
  run_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('analyzing','costed','reviewed','approved')),
  workflow_status TEXT,
  envelope JSONB,
  assumptions JSONB,
  recommendation JSONB,
  review JSONB,
  approval JSONB,
  raw_input_tokens INT,
  committee_input_tokens INT,
  created_by TEXT,
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX analyses_tenant_parcel ON analyses (tenant_id, parcel_id, created_at DESC);

CREATE TABLE development_scenarios (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  parcel_id UUID REFERENCES parcels(id),
  analysis_id UUID REFERENCES analyses(id),                -- (+)
  name TEXT,
  program JSONB,
  massing JSONB,
  assumptions JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX development_scenarios_analysis ON development_scenarios (analysis_id);

CREATE TABLE pro_formas (
  scenario_id UUID PRIMARY KEY REFERENCES development_scenarios(id),
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  total_cost NUMERIC,
  stabilized_noi NUMERIC,
  yield_on_cost DOUBLE PRECISION,
  irr DOUBLE PRECISION,
  npv NUMERIC,
  sensitivity JSONB,
  detail JSONB,                                            -- (+) the full pro forma
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE findings (                                     -- (+) every agent finding of a run
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  analysis_id UUID REFERENCES analyses(id),
  run_id UUID,
  agent_name TEXT NOT NULL,
  finding_type TEXT NOT NULL,
  confidence DOUBLE PRECISION,
  summary TEXT NOT NULL,
  evidence_ids TEXT[] NOT NULL,
  structured_output JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX findings_analysis ON findings (analysis_id);

-- Appendix C, as written
CREATE TABLE agent_invocations (
  id UUID PRIMARY KEY,
  tenant_id UUID,
  workflow_name TEXT NOT NULL,
  workflow_run_id UUID NOT NULL,
  agent_name TEXT NOT NULL,
  model_alias TEXT NOT NULL,
  effort TEXT,
  prompt_version TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  input_tokens BIGINT,
  output_tokens BIGINT,
  estimated_cost_usd NUMERIC,
  latency_ms BIGINT,
  retry_count INT DEFAULT 0,
  status TEXT,
  error_code TEXT,
  result_hash TEXT,
  escalated_from TEXT                                      -- (+) model alias this call was escalated from
);
CREATE INDEX idx_agent_invocations_run ON agent_invocations(workflow_run_id, started_at);
CREATE INDEX idx_agent_invocations_cost ON agent_invocations(agent_name, model_alias, started_at);

CREATE TABLE client_telemetry (                             -- (+) browser Web Vitals / FPS samples
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), sample JSONB NOT NULL
);

-- row-level security: the API connects as atlas_app (not the owner) and sets app.tenant per transaction
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'atlas_app') THEN CREATE ROLE atlas_app LOGIN PASSWORD 'app-dev-only'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO atlas_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO atlas_app;
REVOKE UPDATE, DELETE ON audit_log FROM atlas_app;
REVOKE UPDATE, DELETE ON agent_invocations FROM atlas_app;
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['parcels','zoning_rules','parcel_zoning','comps','city_layers','analyses','development_scenarios','pro_formas','findings','agent_invocations','audit_log','idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
  END LOOP;
END $$;
