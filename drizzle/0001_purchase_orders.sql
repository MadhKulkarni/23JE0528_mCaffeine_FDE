CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX sessions_expiry ON sessions(expires_at);
--> statement-breakpoint
CREATE TABLE login_attempts (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY,
  po_number TEXT UNIQUE COLLATE NOCASE,
  po_date TEXT,
  vendor_name TEXT NOT NULL,
  document_total_paise INTEGER,
  line_items_json TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  extraction_method TEXT NOT NULL CHECK (extraction_method IN ('text_layer', 'manual')),
  warnings_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED')),
  version INTEGER NOT NULL DEFAULT 1,
  transition_actor TEXT,
  transition_remark TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (status <> 'REJECTED' OR length(trim(coalesce(transition_remark, ''))) > 0)
);
--> statement-breakpoint
CREATE INDEX po_owner_updated ON purchase_orders(created_by, updated_at DESC);
--> statement-breakpoint
CREATE INDEX po_queue ON purchase_orders(status, updated_at DESC);
--> statement-breakpoint
CREATE TABLE action_history (
  id INTEGER PRIMARY KEY,
  po_id TEXT NOT NULL REFERENCES purchase_orders(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('UPLOAD', 'EDIT', 'SUBMIT', 'RESUBMIT', 'APPROVE', 'REJECT')),
  remark TEXT,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
--> statement-breakpoint
CREATE INDEX history_po_id ON action_history(po_id, id);
--> statement-breakpoint
CREATE TRIGGER po_upload_history AFTER INSERT ON purchase_orders
BEGIN
  INSERT INTO action_history(po_id, actor, action) VALUES (NEW.id, NEW.created_by, 'UPLOAD');
END;
--> statement-breakpoint
CREATE TRIGGER po_edit_history AFTER UPDATE OF version ON purchase_orders
WHEN NEW.status = OLD.status AND NEW.version <> OLD.version
BEGIN
  INSERT INTO action_history(po_id, actor, action) VALUES (NEW.id, NEW.created_by, 'EDIT');
END;
--> statement-breakpoint
CREATE TRIGGER po_transition_guard BEFORE UPDATE OF status ON purchase_orders
WHEN NEW.status <> OLD.status AND (NEW.transition_actor IS NULL OR NOT (
  (OLD.status IN ('DRAFT','REJECTED') AND NEW.status = 'SUBMITTED' AND NEW.transition_actor = OLD.created_by)
  OR (OLD.status = 'SUBMITTED' AND NEW.status IN ('APPROVED','REJECTED') AND NEW.transition_actor <> OLD.created_by)
))
BEGIN
  SELECT RAISE(ABORT, 'Invalid purchase order transition');
END;
--> statement-breakpoint
CREATE TRIGGER po_transition_history AFTER UPDATE OF status ON purchase_orders
WHEN NEW.status <> OLD.status
BEGIN
  INSERT INTO action_history(po_id, actor, action, remark)
  VALUES (
    NEW.id, NEW.transition_actor,
    CASE
      WHEN NEW.status = 'APPROVED' THEN 'APPROVE'
      WHEN NEW.status = 'REJECTED' THEN 'REJECT'
      WHEN OLD.status = 'REJECTED' THEN 'RESUBMIT'
      ELSE 'SUBMIT'
    END,
    NEW.transition_remark
  );
END;
--> statement-breakpoint
CREATE TRIGGER history_no_updates BEFORE UPDATE ON action_history
BEGIN
  SELECT RAISE(ABORT, 'Action history is append-only');
END;
--> statement-breakpoint
CREATE TRIGGER history_no_deletes BEFORE DELETE ON action_history
BEGIN
  SELECT RAISE(ABORT, 'Action history is append-only');
END;
