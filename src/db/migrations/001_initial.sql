-- Multi-tenant Vanshavali initial schema (PostgreSQL 13+, built-in gen_random_uuid)

CREATE TABLE IF NOT EXISTS tree (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  title_en TEXT NOT NULL DEFAULT 'Vanshavali',
  title_hi TEXT,
  focal_person_id UUID,
  ancestor_strip_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ancestor_era_caption TEXT,
  moderation_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  show_years_deceased BOOLEAN NOT NULL DEFAULT FALSE,
  show_birth_year_living BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tree_passcode (
  tree_id UUID PRIMARY KEY REFERENCES tree(id) ON DELETE CASCADE,
  passcode_hash TEXT,
  require_for_view BOOLEAN NOT NULL DEFAULT FALSE,
  require_for_edit BOOLEAN NOT NULL DEFAULT FALSE,
  passcode_version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS person (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id UUID NOT NULL REFERENCES tree(id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_hi TEXT,
  birth_year INTEGER,
  death_year INTEGER,
  spouse_en TEXT,
  spouse_hi TEXT,
  spouse_birth_year INTEGER,
  spouse_death_year INTEGER,
  spouse_gender TEXT CHECK (spouse_gender IS NULL OR spouse_gender IN ('M', 'F', 'other')),
  gender TEXT NOT NULL DEFAULT 'M' CHECK (gender IN ('M', 'F', 'other')),
  deceased BOOLEAN NOT NULL DEFAULT FALSE,
  spouse_deceased BOOLEAN NOT NULL DEFAULT FALSE,
  sequence INTEGER,
  notes TEXT,
  x_pos FLOAT NOT NULL DEFAULT 0,
  y_pos FLOAT NOT NULL DEFAULT 0,
  UNIQUE (tree_id, id)
);

ALTER TABLE tree
  ADD CONSTRAINT tree_focal_person_fk
  FOREIGN KEY (focal_person_id) REFERENCES person(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS relationship (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id UUID NOT NULL REFERENCES tree(id) ON DELETE CASCADE,
  parent_id UUID NOT NULL,
  child_id UUID NOT NULL,
  CONSTRAINT relationship_no_self_loop CHECK (parent_id <> child_id),
  UNIQUE (tree_id, parent_id, child_id),
  CONSTRAINT relationship_parent_fk
    FOREIGN KEY (tree_id, parent_id) REFERENCES person(tree_id, id) ON DELETE CASCADE,
  CONSTRAINT relationship_child_fk
    FOREIGN KEY (tree_id, child_id) REFERENCES person(tree_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_user (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'village_admin' CHECK (role IN ('super_admin', 'village_admin')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS village_admin (
  tree_id UUID NOT NULL REFERENCES tree(id) ON DELETE CASCADE,
  admin_user_id UUID NOT NULL REFERENCES admin_user(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tree_id, admin_user_id)
);

CREATE TABLE IF NOT EXISTS admin_session (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id UUID NOT NULL REFERENCES admin_user(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS change_request (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tree_id UUID NOT NULL REFERENCES tree(id) ON DELETE CASCADE,
  op_type TEXT NOT NULL CHECK (op_type IN ('create', 'update', 'delete')),
  entity TEXT NOT NULL CHECK (entity IN ('person', 'relationship', 'tree', 'lineage', 'settings')),
  target_id UUID,
  payload JSONB,
  before_snapshot JSONB,
  after_snapshot JSONB,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'reverted')),
  submitter_note TEXT,
  client_token TEXT,
  resolved_by UUID REFERENCES admin_user(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_person_tree_id ON person(tree_id);
CREATE INDEX IF NOT EXISTS idx_relationship_tree_id ON relationship(tree_id);
CREATE INDEX IF NOT EXISTS idx_relationship_tree_parent ON relationship(tree_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_relationship_tree_child ON relationship(tree_id, child_id);
CREATE INDEX IF NOT EXISTS idx_change_request_tree_status ON change_request(tree_id, status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_request_tree_token ON change_request(tree_id, client_token);
CREATE INDEX IF NOT EXISTS idx_village_admin_user ON village_admin(admin_user_id);
CREATE INDEX IF NOT EXISTS idx_admin_session_user ON admin_session(admin_user_id);
CREATE INDEX IF NOT EXISTS idx_admin_session_expires ON admin_session(expires_at);
