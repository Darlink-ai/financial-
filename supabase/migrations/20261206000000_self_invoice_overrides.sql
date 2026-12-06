-- Factures reconstituées (« À créer ») : édition après création.
--
-- 1. `invoices.self_invoice` (JSONB) : surcharges propres à la facture —
--    description, logo (base64 + mime), clé du débiteur, domaine.
-- 2. `merchant_defaults` : ce qui est repris par défaut quand une nouvelle
--    ligne du même débiteur apparaît (logo + description, jamais le montant).
--
-- Idempotent : peut être relancée sans risque.

CREATE TABLE IF NOT EXISTS merchant_defaults (
  creditor_key   TEXT PRIMARY KEY,
  creditor_name  TEXT,
  description    TEXT,
  logo_b64       TEXT,
  logo_mime      TEXT,
  logo_disabled  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE merchant_defaults
  ADD COLUMN IF NOT EXISTS logo_disabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS self_invoice JSONB;
