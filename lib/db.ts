import postgres from "postgres";
import type {
  Business,
  CountryRevenue,
  DriveConfig,
  FeeRates,
  FolderMapping,
  Invoice,
  Mailbox,
  Revenue,
  TxCounts,
} from "./types";
import { DEFAULT_FEE_RATES, EMPTY_TX_COUNTS } from "./types";
import { initialData } from "./mock-data";
import { merchantKey } from "./creditor-key";

// Ordre de priorité :
// 1. DATABASE_URL — override manuel (gagne sur tout, utile si une intégration
//    pose un POSTGRES_URL qui pointe vers la mauvaise DB).
// 2. POSTGRES_URL — auto-posé par l'intégration Vercel ↔ Supabase.
// 3. Fallback local Supabase CLI.
const connectionString =
  process.env.DATABASE_URL ??
  process.env.POSTGRES_URL ??
  "postgres://postgres:postgres@127.0.0.1:54322/postgres";

// Module-level singleton client. `postgres` handles a pool internally.
let _sql: ReturnType<typeof postgres> | null = null;
let _seeded = false;

function client() {
  if (!_sql) {
    // Supabase exige TLS sur le pooler et la connexion directe.
    // On force ssl: 'require' partout sauf en local (127.0.0.1).
    const isLocal = /^(postgres(ql)?:\/\/)[^@]*@(127\.0\.0\.1|localhost)/.test(
      connectionString,
    );
    _sql = postgres(connectionString, {
      max: 10,
      idle_timeout: 20,
      prepare: false, // safer with Supabase pgbouncer
      ssl: isLocal ? false : "require",
    });
  }
  return _sql;
}

async function ensureSeeded() {
  if (_seeded) return;
  const sql = client();
  const [{ count }] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM businesses
  `;
  if (count === 0) {
    await sql.begin(async (tx) => {
      for (const b of initialData.businesses) {
        await tx`
          INSERT INTO businesses (id, name, color, processor)
          VALUES (${b.id}, ${b.name}, ${b.color}, ${b.processor})
        `;
      }
      for (const m of initialData.mailboxes) {
        await tx`
          INSERT INTO mailboxes (id, email, provider, connected, invoices_found, last_sync)
          VALUES (${m.id}, ${m.email}, ${m.provider}, ${m.connected}, ${m.invoicesFound}, ${m.lastSync})
        `;
      }
      for (const m of initialData.mappings) {
        await tx`
          INSERT INTO folder_mappings (id, creditor_pattern, folder_code, folder_label, notes)
          VALUES (${m.id}, ${m.creditorPattern}, ${m.folderCode}, ${m.folderLabel}, ${m.notes ?? null})
        `;
      }
      for (const i of initialData.invoices) {
        await tx`
          INSERT INTO invoices (
            id, subject, from_email, mailbox, received_at, creditor, invoice_date,
            amount, currency, folder_code, folder_label, final_name, drive_path,
            status, excel_row_matched, attachment, account_currency
          ) VALUES (
            ${i.id}, ${i.subject}, ${i.fromEmail}, ${i.mailbox}, ${i.receivedAt},
            ${i.creditor}, ${i.invoiceDate}, ${i.amount}, ${i.currency},
            ${i.folderCode}, ${i.folderLabel}, ${i.finalName}, ${i.drivePath},
            ${i.status}, ${i.excelRowMatched},
            ${i.attachment ? sql.json(i.attachment) : null},
            ${i.accountCurrency ?? "USD"}
          )
        `;
      }
      for (const r of initialData.revenues) {
        await tx`
          INSERT INTO revenues (
            id, business_id, month, processor, currency,
            captured_amount, fees, rolling_reserve_percent, rolling_reserve_months,
            released_at, validated_at, notes, country_breakdown, country_file_name,
            tx_counts, fee_rates
          ) VALUES (
            ${r.id}, ${r.businessId}, ${r.month}, ${r.processor}, ${r.currency},
            ${r.capturedAmount}, ${r.fees}, ${r.rollingReservePercent}, ${r.rollingReserveMonths},
            ${r.releasedAt}, ${r.validatedAt}, ${r.notes ?? null},
            ${sql.json(r.countryBreakdown ?? [])}, ${r.countryFileName},
            ${sql.json(r.txCounts ?? EMPTY_TX_COUNTS)},
            ${sql.json(r.feeRates ?? DEFAULT_FEE_RATES)}
          )
        `;
      }
      await tx`
        INSERT INTO drive_config (id, provider, connected, root_path)
        VALUES (1, ${initialData.drive.provider}, ${initialData.drive.connected}, ${initialData.drive.rootPath})
        ON CONFLICT (id) DO UPDATE SET
          provider = EXCLUDED.provider,
          connected = EXCLUDED.connected,
          root_path = EXCLUDED.root_path
      `;
    });
  }
  _seeded = true;
}

// ---------- mappers ----------

type RawBusiness = { id: string; name: string; color: string; processor: string };
const mapBusiness = (r: RawBusiness): Business => r;

type RawMailbox = {
  id: string;
  email: string;
  provider: Mailbox["provider"];
  connected: boolean;
  invoices_found: number;
  last_sync: Date | null;
  sync_enabled: boolean | null;
  oauth_client_id: string | null;
  oauth_client_secret: string | null;
  oauth_refresh_token: string | null;
  oauth_access_token: string | null;
  oauth_expires_at: Date | null;
  oauth_scope: string | null;
  oauth_user_email: string | null;
};
const mapMailbox = (r: RawMailbox): Mailbox => ({
  id: r.id,
  email: r.email,
  provider: r.provider,
  connected: r.connected,
  invoicesFound: r.invoices_found,
  lastSync: r.last_sync ? r.last_sync.toISOString() : null,
  syncEnabled: r.sync_enabled !== false, // default true
  oauthClientId: r.oauth_client_id,
  hasOauthSecret: !!r.oauth_client_secret,
  oauthUserEmail: r.oauth_user_email,
  oauthExpiresAt: r.oauth_expires_at ? r.oauth_expires_at.toISOString() : null,
  oauthScope: r.oauth_scope,
  hasRefreshToken: !!r.oauth_refresh_token,
});

type RawMapping = {
  id: string;
  creditor_pattern: string;
  folder_code: string;
  folder_label: string;
  notes: string | null;
};
const mapMapping = (r: RawMapping): FolderMapping => ({
  id: r.id,
  creditorPattern: r.creditor_pattern,
  folderCode: r.folder_code,
  folderLabel: r.folder_label,
  notes: r.notes ?? undefined,
});

type RawInvoice = {
  id: string;
  subject: string;
  from_email: string;
  mailbox: string;
  received_at: Date;
  creditor: string | null;
  invoice_date: Date | null;
  amount: string | null; // numeric returned as string by `postgres`
  currency: string | null;
  folder_code: string | null;
  folder_label: string | null;
  final_name: string | null;
  drive_path: string | null;
  status: Invoice["status"];
  excel_row_matched: number | null;
  attachment: Invoice["attachment"]; // JSONB → parsed
  account_currency: string | null;
  retry_count?: number | null;
  last_error?: string | null;
  last_processed_at?: Date | null;
};
const mapInvoice = (r: RawInvoice): Invoice => ({
  id: r.id,
  subject: r.subject,
  fromEmail: r.from_email,
  mailbox: r.mailbox,
  receivedAt: r.received_at.toISOString(),
  creditor: r.creditor,
  invoiceDate: r.invoice_date ? r.invoice_date.toISOString().slice(0, 10) : null,
  amount: r.amount != null ? Number(r.amount) : null,
  currency: r.currency,
  folderCode: r.folder_code,
  folderLabel: r.folder_label,
  finalName: r.final_name,
  drivePath: r.drive_path,
  status: r.status,
  excelRowMatched: r.excel_row_matched,
  attachment: r.attachment ?? null,
  accountCurrency: ((r.account_currency ?? "USD") as Invoice["accountCurrency"]),
  retryCount: r.retry_count ?? 0,
  lastError: r.last_error ?? null,
  lastProcessedAt: r.last_processed_at ? r.last_processed_at.toISOString() : null,
});

type RawRevenue = {
  id: string;
  business_id: string;
  month: string;
  processor: string;
  currency: string;
  captured_amount: string;
  fees: string;
  rolling_reserve_percent: string;
  rolling_reserve_months: number;
  released_at: Date | null;
  validated_at: Date | null;
  notes: string | null;
  country_breakdown: CountryRevenue[];
  country_file_name: string | null;
  tx_counts: Partial<TxCounts> | null;
  fee_rates: Partial<FeeRates> | null;
};
const mapRevenue = (r: RawRevenue): Revenue => ({
  id: r.id,
  businessId: r.business_id,
  month: r.month,
  processor: r.processor,
  currency: r.currency,
  capturedAmount: Number(r.captured_amount),
  fees: Number(r.fees),
  rollingReservePercent: Number(r.rolling_reserve_percent),
  rollingReserveMonths: r.rolling_reserve_months,
  releasedAt: r.released_at ? r.released_at.toISOString() : null,
  validatedAt: r.validated_at ? r.validated_at.toISOString() : null,
  notes: r.notes ?? undefined,
  countryBreakdown: r.country_breakdown ?? [],
  countryFileName: r.country_file_name,
  txCounts: { ...EMPTY_TX_COUNTS, ...(r.tx_counts ?? {}) },
  feeRates: { ...DEFAULT_FEE_RATES, ...(r.fee_rates ?? {}) },
});

// ---------- public API ----------

export async function getAllState() {
  await ensureSeeded();
  const sql = client();
  // IMPORTANT : on N'INCLUT PAS attachment_b64 (le PDF entier en base64).
  // mapInvoice ne s'en sert pas, mais Postgres l'enverrait quand même sur
  // le réseau Supabase → Vercel à chaque appel = ~250 KB × N factures par
  // page load = explosion de l'egress (250 GB/mois facilement). Le PDF est
  // chargé à la demande via getInvoiceWithAttachment(id) quand l'utilisateur
  // clique "Aperçu PDF" sur une ligne spécifique.
  const [bizRows, mbRows, mapRows, invRows, revRows, driveRow] = await Promise.all([
    sql<RawBusiness[]>`SELECT * FROM businesses ORDER BY name`,
    sql<RawMailbox[]>`SELECT * FROM mailboxes ORDER BY email`,
    sql<RawMapping[]>`SELECT * FROM folder_mappings`,
    sql<RawInvoice[]>`
      SELECT id, subject, from_email, mailbox, received_at, creditor,
             invoice_date, amount, currency, folder_code, folder_label,
             final_name, drive_path, status, excel_row_matched, attachment,
             account_currency, retry_count, last_error, last_processed_at
      FROM invoices ORDER BY received_at DESC
    `,
    sql<RawRevenue[]>`SELECT * FROM revenues ORDER BY month DESC, business_id`,
    sql<{ provider: string | null; connected: boolean; root_path: string | null }[]>`
      SELECT provider, connected, root_path FROM drive_config WHERE id = 1
    `,
  ]);
  const drive: DriveConfig = driveRow[0]
    ? {
        provider: (driveRow[0].provider as DriveConfig["provider"]) ?? null,
        connected: driveRow[0].connected,
        rootPath: driveRow[0].root_path,
      }
    : { provider: null, connected: false, rootPath: null };

  return {
    businesses: bizRows.map(mapBusiness),
    mailboxes: mbRows.map(mapMailbox),
    mappings: mapRows.map(mapMapping),
    invoices: invRows.map(mapInvoice),
    revenues: revRows.map(mapRevenue),
    drive,
  };
}

// ---- Revenues ----
export async function createRevenue(r: Revenue): Promise<Revenue> {
  const sql = client();
  await ensureSeeded();
  await sql`
    INSERT INTO revenues (
      id, business_id, month, processor, currency,
      captured_amount, fees, rolling_reserve_percent, rolling_reserve_months,
      released_at, validated_at, notes, country_breakdown, country_file_name,
      tx_counts, fee_rates
    ) VALUES (
      ${r.id}, ${r.businessId}, ${r.month}, ${r.processor}, ${r.currency},
      ${r.capturedAmount}, ${r.fees}, ${r.rollingReservePercent}, ${r.rollingReserveMonths},
      ${r.releasedAt}, ${r.validatedAt}, ${r.notes ?? null},
      ${sql.json(r.countryBreakdown ?? [])}, ${r.countryFileName},
      ${sql.json(r.txCounts ?? EMPTY_TX_COUNTS)},
      ${sql.json(r.feeRates ?? DEFAULT_FEE_RATES)}
    )
  `;
  return r;
}

export async function updateRevenue(id: string, patch: Partial<Revenue>): Promise<Revenue | null> {
  const sql = client();
  const [current] = await sql<RawRevenue[]>`SELECT * FROM revenues WHERE id = ${id}`;
  if (!current) return null;
  const merged: Revenue = { ...mapRevenue(current), ...patch, id };
  await sql`
    UPDATE revenues SET
      business_id = ${merged.businessId},
      month = ${merged.month},
      processor = ${merged.processor},
      currency = ${merged.currency},
      captured_amount = ${merged.capturedAmount},
      fees = ${merged.fees},
      rolling_reserve_percent = ${merged.rollingReservePercent},
      rolling_reserve_months = ${merged.rollingReserveMonths},
      released_at = ${merged.releasedAt},
      validated_at = ${merged.validatedAt},
      notes = ${merged.notes ?? null},
      country_breakdown = ${sql.json(merged.countryBreakdown ?? [])},
      country_file_name = ${merged.countryFileName},
      tx_counts = ${sql.json(merged.txCounts ?? EMPTY_TX_COUNTS)},
      fee_rates = ${sql.json(merged.feeRates ?? DEFAULT_FEE_RATES)}
    WHERE id = ${id}
  `;
  return merged;
}

export async function deleteRevenue(id: string) {
  await client()`DELETE FROM revenues WHERE id = ${id}`;
}

// ---- Mailboxes ----
export async function createMailbox(m: Mailbox): Promise<Mailbox> {
  await client()`
    INSERT INTO mailboxes (id, email, provider, connected, invoices_found, last_sync)
    VALUES (${m.id}, ${m.email}, ${m.provider}, ${m.connected}, ${m.invoicesFound}, ${m.lastSync})
  `;
  return m;
}
export async function updateMailbox(id: string, patch: Partial<Mailbox>): Promise<Mailbox | null> {
  const sql = client();
  const [current] = await sql<RawMailbox[]>`SELECT * FROM mailboxes WHERE id = ${id}`;
  if (!current) return null;
  const merged: Mailbox = { ...mapMailbox(current), ...patch, id };
  await sql`
    UPDATE mailboxes SET
      email = ${merged.email},
      provider = ${merged.provider},
      connected = ${merged.connected},
      invoices_found = ${merged.invoicesFound},
      last_sync = ${merged.lastSync},
      sync_enabled = ${merged.syncEnabled}
    WHERE id = ${id}
  `;
  return merged;
}
export async function deleteMailbox(id: string) {
  await client()`DELETE FROM mailboxes WHERE id = ${id}`;
}

// ---- Mailbox OAuth tokens (server-only) ----
export type MailboxOAuthTokens = {
  refreshToken: string;
  accessToken: string;
  expiresAt: string; // ISO
  scope: string;
  userEmail: string;
};
export async function saveMailboxOAuth(id: string, t: MailboxOAuthTokens) {
  const sql = client();
  await sql`
    UPDATE mailboxes SET
      oauth_refresh_token = ${t.refreshToken},
      oauth_access_token = ${t.accessToken},
      oauth_expires_at = ${t.expiresAt},
      oauth_scope = ${t.scope},
      oauth_user_email = ${t.userEmail},
      connected = TRUE
    WHERE id = ${id}
  `;
}
export async function clearMailboxOAuth(id: string) {
  const sql = client();
  await sql`
    UPDATE mailboxes SET
      oauth_refresh_token = NULL,
      oauth_access_token = NULL,
      oauth_expires_at = NULL,
      oauth_scope = NULL,
      oauth_user_email = NULL,
      connected = FALSE
    WHERE id = ${id}
  `;
}
export async function getMailboxWithTokens(id: string): Promise<{
  email: string;
  refreshToken: string | null;
  accessToken: string | null;
  expiresAt: Date | null;
} | null> {
  const sql = client();
  const [row] = await sql<{
    email: string;
    oauth_refresh_token: string | null;
    oauth_access_token: string | null;
    oauth_expires_at: Date | null;
  }[]>`
    SELECT email, oauth_refresh_token, oauth_access_token, oauth_expires_at
    FROM mailboxes WHERE id = ${id}
  `;
  if (!row) return null;
  return {
    email: row.email,
    refreshToken: row.oauth_refresh_token,
    accessToken: row.oauth_access_token,
    expiresAt: row.oauth_expires_at,
  };
}

// ---- OAuth credentials par mailbox (server-only) ----
export async function setMailboxOAuthCredentials(
  id: string,
  clientId: string | null,
  clientSecret: string | null,
) {
  const sql = client();
  if (clientSecret !== null) {
    await sql`
      UPDATE mailboxes
      SET oauth_client_id = ${clientId}, oauth_client_secret = ${clientSecret}
      WHERE id = ${id}
    `;
  } else {
    // Met à jour seulement l'id (préserve le secret existant).
    await sql`
      UPDATE mailboxes
      SET oauth_client_id = ${clientId}
      WHERE id = ${id}
    `;
  }
}

export async function getMailboxOAuthCredentials(
  id: string,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const sql = client();
  const [row] = await sql<{
    oauth_client_id: string | null;
    oauth_client_secret: string | null;
  }[]>`
    SELECT oauth_client_id, oauth_client_secret
    FROM mailboxes WHERE id = ${id}
  `;
  if (!row?.oauth_client_id || !row?.oauth_client_secret) return null;
  return {
    clientId: row.oauth_client_id.trim(),
    clientSecret: row.oauth_client_secret.trim(),
  };
}

// ---- Sync (server-only) ----

export async function getMailboxesForSync(
  filterIds?: string[],
): Promise<Array<{
  id: string;
  email: string;
  oauth_refresh_token: string;
  oauth_access_token: string | null;
  oauth_expires_at: Date | null;
  oauth_client_id: string;
  oauth_client_secret: string;
}>> {
  const sql = client();
  if (filterIds && filterIds.length > 0) {
    return await sql<{
      id: string;
      email: string;
      oauth_refresh_token: string;
      oauth_access_token: string | null;
      oauth_expires_at: Date | null;
      oauth_client_id: string;
      oauth_client_secret: string;
    }[]>`
      SELECT id, email, oauth_refresh_token, oauth_access_token,
             oauth_expires_at, oauth_client_id, oauth_client_secret
      FROM mailboxes
      WHERE connected = TRUE
        AND oauth_refresh_token IS NOT NULL
        AND oauth_client_id IS NOT NULL
        AND oauth_client_secret IS NOT NULL
        AND id = ANY(${filterIds})
    `;
  }
  return await sql<{
    id: string;
    email: string;
    oauth_refresh_token: string;
    oauth_access_token: string | null;
    oauth_expires_at: Date | null;
    oauth_client_id: string;
    oauth_client_secret: string;
  }[]>`
    SELECT id, email, oauth_refresh_token, oauth_access_token,
           oauth_expires_at, oauth_client_id, oauth_client_secret
    FROM mailboxes
    WHERE connected = TRUE
      AND sync_enabled = TRUE
      AND oauth_refresh_token IS NOT NULL
      AND oauth_client_id IS NOT NULL
      AND oauth_client_secret IS NOT NULL
  `;
}

export async function updateMailboxAccessToken(
  id: string,
  accessToken: string,
  expiresAt: string,
) {
  await client()`
    UPDATE mailboxes
    SET oauth_access_token = ${accessToken}, oauth_expires_at = ${expiresAt}
    WHERE id = ${id}
  `;
}

export async function updateMailboxLastSync(id: string) {
  await client()`UPDATE mailboxes SET last_sync = now() WHERE id = ${id}`;
}

export async function incrementMailboxInvoicesFound(id: string, n: number) {
  await client()`
    UPDATE mailboxes SET invoices_found = invoices_found + ${n} WHERE id = ${id}
  `;
}

export async function existingMessageIds(
  mailboxId: string,
  sourceMessageIds: string[],
): Promise<Set<string>> {
  if (sourceMessageIds.length === 0) return new Set();
  const rows = await client()<{ source_message_id: string }[]>`
    SELECT DISTINCT source_message_id FROM invoices
    WHERE mailbox_id = ${mailboxId}
      AND source_message_id = ANY(${sourceMessageIds})
  `;
  return new Set(rows.map((r) => r.source_message_id));
}

export async function invoiceExistsForMessage(
  mailboxId: string,
  sourceMessageId: string,
): Promise<boolean> {
  const sql = client();
  const [row] = await sql<{ id: string }[]>`
    SELECT id FROM invoices
    WHERE mailbox_id = ${mailboxId}
      AND source_message_id = ${sourceMessageId}
    LIMIT 1
  `;
  return !!row;
}

export type IncomingInvoice = {
  id: string;
  mailboxId: string;
  sourceMessageId: string;
  subject: string;
  fromEmail: string;
  mailbox: string;
  receivedAt: string;
  attachmentName: string;
  attachmentBytes: number;
  attachmentB64: string;
  accountCurrency?: string; // par défaut USD si non précisé
};

export async function insertIncomingInvoice(inv: IncomingInvoice) {
  const sql = client();
  await sql`
    INSERT INTO invoices (
      id, mailbox_id, source_message_id, subject, from_email, mailbox,
      received_at, creditor, invoice_date, amount, currency,
      folder_code, folder_label, final_name, drive_path,
      status, excel_row_matched, attachment, attachment_b64, account_currency
    ) VALUES (
      ${inv.id}, ${inv.mailboxId}, ${inv.sourceMessageId},
      ${inv.subject}, ${inv.fromEmail}, ${inv.mailbox}, ${inv.receivedAt},
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'analyzing', NULL,
      ${sql.json({ name: inv.attachmentName, sizeBytes: inv.attachmentBytes, pages: 1 })},
      ${inv.attachmentB64},
      ${inv.accountCurrency ?? "USD"}
    )
    ON CONFLICT DO NOTHING
  `;
}

// --- Sync runs ---

export type SyncRunRow = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: "cron" | "manual";
  results: unknown[];
  totalAdded: number;
  totalSkipped: number;
  error: string | null;
};

export async function createSyncRun(
  id: string,
  trigger: "cron" | "manual",
): Promise<void> {
  await client()`
    INSERT INTO sync_runs (id, trigger, started_at)
    VALUES (${id}, ${trigger}, now())
  `;
}

export async function finishSyncRun(
  id: string,
  results: unknown[],
  totalAdded: number,
  totalSkipped: number,
  error: string | null,
): Promise<void> {
  const sql = client();
  await sql`
    UPDATE sync_runs
    SET finished_at = now(),
        results = ${JSON.stringify(results)}::jsonb,
        total_added = ${totalAdded},
        total_skipped = ${totalSkipped},
        error = ${error}
    WHERE id = ${id}
  `;
}

export async function getRecentSyncRuns(limit = 10): Promise<SyncRunRow[]> {
  const sql = client();
  const rows = await sql<{
    id: string;
    started_at: Date;
    finished_at: Date | null;
    trigger: "cron" | "manual";
    results: unknown[];
    total_added: number;
    total_skipped: number;
    error: string | null;
  }[]>`
    SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ${limit}
  `;
  return rows.map((r) => ({
    id: r.id,
    startedAt: r.started_at.toISOString(),
    finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    trigger: r.trigger,
    results: r.results ?? [],
    totalAdded: r.total_added,
    totalSkipped: r.total_skipped,
    error: r.error,
  }));
}

// ---- App settings (key/value) ----
export async function getSetting(key: string): Promise<string | null> {
  const sql = client();
  const [row] = await sql<{ value: string }[]>`
    SELECT value FROM app_settings WHERE key = ${key}
  `;
  return row?.value ?? null;
}
export async function setSetting(key: string, value: string) {
  const sql = client();
  await sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (${key}, ${value}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `;
}

// ---- Mappings ----
// ---- Creditor classification cache (LLM fallback) ----

export function normalizeCreditor(c: string): string {
  return c
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[éèê]/g, "e")
    .replace(/[àâ]/g, "a")
    .replace(/[ç]/g, "c");
}

export async function getCreditorClassification(
  creditor: string,
): Promise<{ mappingId: string; classifiedBy: string } | null> {
  const sql = client();
  const rows = await sql<{
    folder_mapping_id: string;
    classified_by: string;
  }[]>`
    SELECT folder_mapping_id, classified_by
    FROM creditor_classifications
    WHERE creditor = ${normalizeCreditor(creditor)}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  return {
    mappingId: rows[0].folder_mapping_id,
    classifiedBy: rows[0].classified_by,
  };
}

export async function saveCreditorClassification(opts: {
  creditor: string;
  mappingId: string;
  classifiedBy: "llm" | "manual";
  confidence?: number | null;
  reasoning?: string | null;
}): Promise<void> {
  const sql = client();
  await sql`
    INSERT INTO creditor_classifications (
      creditor, folder_mapping_id, classified_by, confidence, reasoning
    ) VALUES (
      ${normalizeCreditor(opts.creditor)}, ${opts.mappingId},
      ${opts.classifiedBy}, ${opts.confidence ?? null}, ${opts.reasoning ?? null}
    )
    ON CONFLICT (creditor) DO UPDATE SET
      folder_mapping_id = EXCLUDED.folder_mapping_id,
      classified_by     = EXCLUDED.classified_by,
      confidence        = EXCLUDED.confidence,
      reasoning         = EXCLUDED.reasoning,
      classified_at     = now()
  `;
}

export async function getAllMappings(): Promise<FolderMapping[]> {
  await ensureSeeded();
  const sql = client();
  const rows = await sql<RawMapping[]>`SELECT * FROM folder_mappings`;
  return rows.map(mapMapping);
}

export async function createMapping(m: FolderMapping): Promise<FolderMapping> {
  await client()`
    INSERT INTO folder_mappings (id, creditor_pattern, folder_code, folder_label, notes)
    VALUES (${m.id}, ${m.creditorPattern}, ${m.folderCode}, ${m.folderLabel}, ${m.notes ?? null})
  `;
  return m;
}
export async function updateMapping(id: string, patch: Partial<FolderMapping>): Promise<FolderMapping | null> {
  const sql = client();
  const [current] = await sql<RawMapping[]>`SELECT * FROM folder_mappings WHERE id = ${id}`;
  if (!current) return null;
  const merged: FolderMapping = { ...mapMapping(current), ...patch, id };
  await sql`
    UPDATE folder_mappings SET
      creditor_pattern = ${merged.creditorPattern},
      folder_code = ${merged.folderCode},
      folder_label = ${merged.folderLabel},
      notes = ${merged.notes ?? null}
    WHERE id = ${id}
  `;
  return merged;
}
export async function deleteMapping(id: string) {
  await client()`DELETE FROM folder_mappings WHERE id = ${id}`;
}

// ---- Invoices ----
/**
 * Incrémente retry_count, stocke last_error et timestampe last_processed_at
 * en une seule requête. Renvoie le nouveau compteur (0 si l'UPDATE échoue,
 * typiquement parce que la colonne n'existe pas — migration pas appliquée).
 */
export async function recordInvoiceFailure(
  id: string,
  error: string,
): Promise<number> {
  const sql = client();
  const rows = await sql<{ retry_count: number }[]>`
    UPDATE invoices
    SET retry_count = retry_count + 1,
        last_error = ${error.slice(0, 1000)},
        last_processed_at = now()
    WHERE id = ${id}
    RETURNING retry_count
  `;
  return rows[0]?.retry_count ?? 0;
}

/** Trace un essai avec succès : timestamp + clear last_error. */
export async function recordInvoiceProcessed(id: string): Promise<void> {
  const sql = client();
  await sql`
    UPDATE invoices
    SET last_processed_at = now(), last_error = NULL
    WHERE id = ${id}
  `;
}

/** Remet le compteur à zéro et efface l'erreur — quand l'utilisateur clique Re-traiter. */
export async function resetInvoiceRetryCount(id: string): Promise<void> {
  const sql = client();
  await sql`
    UPDATE invoices
    SET retry_count = 0, last_error = NULL
    WHERE id = ${id}
  `;
}

export async function getInvoiceRetryCount(id: string): Promise<number> {
  const sql = client();
  const rows = await sql<{ retry_count: number }[]>`
    SELECT retry_count FROM invoices WHERE id = ${id}
  `;
  return rows[0]?.retry_count ?? 0;
}

/**
 * Liste les IDs des factures actuellement en status="analyzing" —
 * typiquement bloquées par un timeout Vercel mi-pipeline.
 */
export async function getStuckAnalyzingInvoiceIds(): Promise<string[]> {
  const sql = client();
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM invoices
    WHERE status = 'analyzing'
    ORDER BY received_at ASC
  `;
  return rows.map((r) => r.id);
}

/**
 * Liste les n° de ligne Excel déjà revendiqués dans un mois donné pour
 * un account currency donné. Inclut :
 *   - les factures status='matched' (= rapprochées définitivement)
 *   - les brouillons /import status='renamed' avec un excel_row_matched
 *     non-null (= drafts qui ont déjà une ligne proposée)
 *
 * Sert au matcher pour éviter de proposer la même ligne à 2 PDFs distincts
 * (cas : 2 reçus Runpod 28/01, lignes 14 et 15 — sans ce filtre, les deux
 * tombent sur la 14 et l'UI les marque comme doublons).
 *
 * Le paramètre excludeInvoiceId permet d'ignorer la facture en cours de
 * traitement (pour qu'elle ne s'exclue pas elle-même).
 */
export async function getOccupiedExcelRows(opts: {
  invoiceMonth: string; // YYYY-MM
  accountCurrency: string;
  excludeInvoiceId?: string;
}): Promise<Set<number>> {
  const sql = client();
  const excludeId = opts.excludeInvoiceId ?? "";
  // invoice_date est un type `date` PostgreSQL — on NE PEUT PAS faire LIKE
  // dessus (erreur "operator does not exist: date ~~ unknown"). On scope
  // au mois via to_char qui renvoie un text formaté.
  const rows = await sql<{ row: number }[]>`
    SELECT excel_row_matched AS row
    FROM invoices
    WHERE excel_row_matched IS NOT NULL
      AND account_currency = ${opts.accountCurrency}
      AND invoice_date IS NOT NULL
      AND to_char(invoice_date, 'YYYY-MM') = ${opts.invoiceMonth}
      AND id != ${excludeId}
      AND status IN ('matched', 'renamed')
  `;
  return new Set(rows.map((r) => r.row).filter((n): n is number => n != null));
}

/**
 * Trouve les autres factures matchées à la même ligne Excel (mois + compte).
 * Utilisé pour détecter les doublons facture/reçu qui pointent vers une
 * même opération bancaire.
 */
export async function findInvoicesMatchingRow(opts: {
  excludeId: string;
  accountCurrency: string;
  rowIndex: number;
  /** Mois de la facture (YYYY-MM). Chaque mois a son propre fichier Excel,
   *  donc la ligne #N de janvier ≠ ligne #N de février. Le dédupe DOIT
   *  scoper à un mois précis sinon on confond des factures totalement
   *  différentes qui se trouvent au même n° de ligne dans 2 mois distincts. */
  invoiceMonth: string;
}): Promise<{ id: string; receivedAt: string; finalName: string | null }[]> {
  const sql = client();
  // invoice_date est de type `date` PostgreSQL — pas de LIKE. On scope au
  // mois via to_char qui renvoie un text formaté.
  const rows = await sql<{
    id: string;
    received_at: Date;
    final_name: string | null;
  }[]>`
    SELECT id, received_at, final_name FROM invoices
    WHERE excel_row_matched = ${opts.rowIndex}
      AND account_currency = ${opts.accountCurrency}
      AND id != ${opts.excludeId}
      AND status = 'matched'
      AND invoice_date IS NOT NULL
      AND to_char(invoice_date, 'YYYY-MM') = ${opts.invoiceMonth}
  `;
  return rows.map((r) => ({
    id: r.id,
    receivedAt: r.received_at.toISOString(),
    finalName: r.final_name,
  }));
}

/** Liste les IDs de toutes les factures actuellement en status="manual". */
export async function getManualInvoiceIds(): Promise<string[]> {
  const sql = client();
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM invoices
    WHERE status = 'manual'
    ORDER BY received_at ASC
  `;
  return rows.map((r) => r.id);
}

/**
 * Liste les IDs des brouillons /import (mailbox='Ajout manuel') qui sont
 * encore en status renamed/manual, sur une plage de mois donnée. Si
 * fromMonth/toMonth sont omis, retourne TOUS les drafts (sans borne).
 * Sert au bouton "Ré-analyser tout" — permet d'appliquer le nouveau
 * matching (multi-passes, exclusion des lignes prises, etc.) à des drafts
 * historiques sans avoir à les réuploader un par un.
 */
export async function getManualDraftIdsBetween(opts: {
  fromMonth?: string; // YYYY-MM inclus ; omis = pas de borne basse
  toMonth?: string; // YYYY-MM inclus ; omis = pas de borne haute
}): Promise<string[]> {
  const sql = client();
  // On borne à des valeurs extrêmes quand non fournies (plutôt que de
  // construire deux queries) — plus simple, même perf.
  const from = opts.fromMonth ?? "0000-01";
  const to = opts.toMonth ?? "9999-12";
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM invoices
    WHERE mailbox = 'Ajout manuel'
      AND status IN ('renamed', 'manual')
      AND invoice_date IS NOT NULL
      AND to_char(invoice_date, 'YYYY-MM') >= ${from}
      AND to_char(invoice_date, 'YYYY-MM') <= ${to}
    ORDER BY invoice_date ASC
  `;
  return rows.map((r) => r.id);
}

/**
 * Récupère une facture avec sa pièce jointe (base64) pour aperçu PDF
 * ou re-traitement. Retourne null si l'id n'existe pas.
 */
export async function getInvoiceWithAttachment(id: string): Promise<{
  invoice: Invoice;
  attachmentB64: string | null;
  fromEmail: string;
  subject: string;
} | null> {
  const sql = client();
  const rows = await sql<(RawInvoice & {
    attachment_b64: string | null;
  })[]>`SELECT * FROM invoices WHERE id = ${id} LIMIT 1`;
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    invoice: mapInvoice(r),
    attachmentB64: r.attachment_b64,
    fromEmail: r.from_email,
    subject: r.subject,
  };
}

/** Supprime une seule facture. */
export async function getInvoiceStatus(id: string): Promise<string | null> {
  const [row] = await client()<{ status: string }[]>`
    SELECT status FROM invoices WHERE id = ${id}
  `;
  return row?.status ?? null;
}

export async function deleteInvoice(id: string): Promise<boolean> {
  const sql = client();
  const rows = await sql<{ id: string }[]>`
    DELETE FROM invoices WHERE id = ${id} RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Supprime toutes les factures (toutes statuts, tous mois confondus).
 * Ne touche pas aux mailboxes, mappings, businesses, revenues, Drive, etc.
 */
export async function deleteAllInvoices(): Promise<number> {
  const sql = client();
  const result = await sql`DELETE FROM invoices`;
  return result.count ?? 0;
}

/**
 * Supprime UNIQUEMENT les brouillons issus de "Ajout manuel" qui ne sont
 * pas encore rapprochés (status renamed/manual). Filtre strict et explicite
 * sur mailbox = 'Ajout manuel' — aucune autre boîte mail / aucun autre
 * statut n'est touché. Les factures validées (status='matched'), les
 * brouillons Gmail (mailbox ≠ 'Ajout manuel'), tout ce qui est en cours
 * d'analyse, etc. restent intacts.
 *
 * Retourne le nombre de lignes effacées + la liste des IDs (pour audit /
 * confirmation côté UI).
 */
export async function deleteManualDraftInvoices(): Promise<{
  count: number;
  ids: string[];
}> {
  const sql = client();
  const rows = await sql<{ id: string }[]>`
    DELETE FROM invoices
    WHERE mailbox = 'Ajout manuel'
      AND status IN ('renamed', 'manual')
    RETURNING id
  `;
  return { count: rows.length, ids: rows.map((r) => r.id) };
}

/** Compte (sans supprimer) les brouillons "Ajout manuel" éligibles à
 *  un bulk-delete — utilisé pour afficher un nombre dans la confirmation. */
export async function countManualDraftInvoices(): Promise<number> {
  const sql = client();
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM invoices
    WHERE mailbox = 'Ajout manuel'
      AND status IN ('renamed', 'manual')
  `;
  return n;
}

export async function updateInvoice(id: string, patch: Partial<Invoice>): Promise<Invoice | null> {
  const sql = client();
  // Pareil que getAllState : on N'INCLUT PAS attachment_b64. Le merge se fait
  // sur les métadonnées, on n'a pas besoin du PDF entier en base64.
  // updateInvoice est appelée ~3-4×/PDF en upload — multiplie l'egress sinon.
  const [current] = await sql<RawInvoice[]>`
    SELECT id, subject, from_email, mailbox, received_at, creditor,
           invoice_date, amount, currency, folder_code, folder_label,
           final_name, drive_path, status, excel_row_matched, attachment,
           account_currency, retry_count, last_error, last_processed_at
    FROM invoices WHERE id = ${id}
  `;
  if (!current) return null;
  const merged: Invoice = { ...mapInvoice(current), ...patch, id };
  await sql`
    UPDATE invoices SET
      subject = ${merged.subject},
      from_email = ${merged.fromEmail},
      mailbox = ${merged.mailbox},
      received_at = ${merged.receivedAt},
      creditor = ${merged.creditor},
      invoice_date = ${merged.invoiceDate},
      amount = ${merged.amount},
      currency = ${merged.currency},
      folder_code = ${merged.folderCode},
      folder_label = ${merged.folderLabel},
      final_name = ${merged.finalName},
      drive_path = ${merged.drivePath},
      status = ${merged.status},
      excel_row_matched = ${merged.excelRowMatched},
      attachment = ${merged.attachment ? sql.json(merged.attachment) : null},
      account_currency = ${merged.accountCurrency ?? "USD"}
    WHERE id = ${id}
  `;
  return merged;
}

// ---- Businesses ----
export async function createBusiness(b: Business): Promise<Business> {
  await client()`
    INSERT INTO businesses (id, name, color, processor)
    VALUES (${b.id}, ${b.name}, ${b.color}, ${b.processor})
  `;
  return b;
}
export async function updateBusiness(id: string, patch: Partial<Business>): Promise<Business | null> {
  const sql = client();
  const [current] = await sql<RawBusiness[]>`SELECT * FROM businesses WHERE id = ${id}`;
  if (!current) return null;
  const merged: Business = { ...current, ...patch, id };
  await sql`
    UPDATE businesses SET
      name = ${merged.name},
      color = ${merged.color},
      processor = ${merged.processor}
    WHERE id = ${id}
  `;
  return merged;
}
export async function deleteBusiness(id: string) {
  await client()`DELETE FROM businesses WHERE id = ${id}`;
}

// ---- Drive ----

export type DriveCredentials = { clientId: string; clientSecret: string };
export type DriveOAuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  userEmail: string;
  scope: string;
};

export async function setDriveCredentials(c: DriveCredentials) {
  const sql = client();
  await sql`
    UPDATE drive_config SET
      oauth_client_id = ${c.clientId},
      oauth_client_secret = ${c.clientSecret}
    WHERE id = 1
  `;
}

export async function getDriveCredentials(): Promise<DriveCredentials | null> {
  const sql = client();
  const rows = await sql<{ oauth_client_id: string | null; oauth_client_secret: string | null }[]>`
    SELECT oauth_client_id, oauth_client_secret FROM drive_config WHERE id = 1
  `;
  if (!rows[0]?.oauth_client_id || !rows[0]?.oauth_client_secret) return null;
  return {
    clientId: rows[0].oauth_client_id,
    clientSecret: rows[0].oauth_client_secret,
  };
}

export async function saveDriveOAuth(t: DriveOAuthTokens) {
  const sql = client();
  await sql`
    UPDATE drive_config SET
      oauth_access_token  = ${t.accessToken},
      oauth_refresh_token = ${t.refreshToken},
      oauth_expires_at    = ${t.expiresAt},
      oauth_user_email    = ${t.userEmail},
      oauth_scope         = ${t.scope},
      provider            = 'google',
      connected           = TRUE
    WHERE id = 1
  `;
}

export async function clearDriveOAuth() {
  const sql = client();
  await sql`
    UPDATE drive_config SET
      oauth_access_token = NULL,
      oauth_refresh_token = NULL,
      oauth_expires_at = NULL,
      oauth_user_email = NULL,
      oauth_scope = NULL,
      connected = FALSE,
      root_folder_id = NULL
    WHERE id = 1
  `;
}

export type DriveOAuthState = {
  connected: boolean;
  hasCredentials: boolean;
  userEmail: string | null;
  rootFolderId: string | null;
  rootFolderName: string;
  expiresAt: string | null;
  scope: string | null;
};

export async function getDriveOAuthState(): Promise<DriveOAuthState> {
  const sql = client();
  const rows = await sql<{
    connected: boolean;
    oauth_client_id: string | null;
    oauth_client_secret: string | null;
    oauth_user_email: string | null;
    oauth_expires_at: Date | null;
    oauth_scope: string | null;
    root_folder_id: string | null;
    root_folder_name: string | null;
  }[]>`
    SELECT connected, oauth_client_id, oauth_client_secret, oauth_user_email,
           oauth_expires_at, oauth_scope, root_folder_id, root_folder_name
    FROM drive_config WHERE id = 1
  `;
  const r = rows[0];
  return {
    connected: !!r?.connected,
    hasCredentials: !!(r?.oauth_client_id && r?.oauth_client_secret),
    userEmail: r?.oauth_user_email ?? null,
    rootFolderId: r?.root_folder_id ?? null,
    rootFolderName: r?.root_folder_name ?? "Comptabilité",
    expiresAt: r?.oauth_expires_at ? r.oauth_expires_at.toISOString() : null,
    scope: r?.oauth_scope ?? null,
  };
}

export async function getDriveWithTokens(): Promise<{
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  accessToken: string | null;
  expiresAt: Date | null;
  rootFolderId: string | null;
  rootFolderName: string;
} | null> {
  const sql = client();
  const rows = await sql<{
    oauth_client_id: string | null;
    oauth_client_secret: string | null;
    oauth_refresh_token: string | null;
    oauth_access_token: string | null;
    oauth_expires_at: Date | null;
    root_folder_id: string | null;
    root_folder_name: string | null;
  }[]>`
    SELECT oauth_client_id, oauth_client_secret, oauth_refresh_token,
           oauth_access_token, oauth_expires_at, root_folder_id, root_folder_name
    FROM drive_config WHERE id = 1
  `;
  const r = rows[0];
  if (!r?.oauth_client_id || !r?.oauth_client_secret || !r?.oauth_refresh_token) {
    return null;
  }
  return {
    clientId: r.oauth_client_id,
    clientSecret: r.oauth_client_secret,
    refreshToken: r.oauth_refresh_token,
    accessToken: r.oauth_access_token,
    expiresAt: r.oauth_expires_at,
    rootFolderId: r.root_folder_id,
    rootFolderName: r.root_folder_name ?? "Comptabilité",
  };
}

export async function updateDriveAccessToken(
  accessToken: string,
  expiresAt: string,
) {
  const sql = client();
  await sql`
    UPDATE drive_config SET
      oauth_access_token = ${accessToken},
      oauth_expires_at = ${expiresAt}
    WHERE id = 1
  `;
}

export async function setDriveRootFolderId(rootFolderId: string | null) {
  const sql = client();
  await sql`UPDATE drive_config SET root_folder_id = ${rootFolderId} WHERE id = 1`;
}

export async function updateDrive(patch: Partial<DriveConfig>): Promise<DriveConfig> {
  const sql = client();
  const [cur] = await sql<{ provider: string | null; connected: boolean; root_path: string | null }[]>`
    SELECT provider, connected, root_path FROM drive_config WHERE id = 1
  `;
  const current: DriveConfig = cur
    ? {
        provider: (cur.provider as DriveConfig["provider"]) ?? null,
        connected: cur.connected,
        rootPath: cur.root_path,
      }
    : { provider: null, connected: false, rootPath: null };
  const merged: DriveConfig = { ...current, ...patch };
  await sql`
    UPDATE drive_config SET
      provider = ${merged.provider},
      connected = ${merged.connected},
      root_path = ${merged.rootPath}
    WHERE id = 1
  `;
  return merged;
}

// ---- Excel sheets (1 par mois) ----
export type StoredExcelSheet = {
  month: string;
  accountCurrency: string;
  fileName: string;
  headers: string[];
  rows: (string | number | null)[][];
  uploadedAt: string;
};

type RawExcelSheet = {
  month: string;
  account_currency: string;
  file_name: string;
  headers: string[];
  rows: (string | number | null)[][];
  uploaded_at: Date;
};
const mapExcelSheet = (r: RawExcelSheet): StoredExcelSheet => ({
  month: r.month,
  accountCurrency: r.account_currency ?? "USD",
  fileName: r.file_name,
  headers: r.headers,
  rows: r.rows,
  uploadedAt: r.uploaded_at.toISOString(),
});

export async function getExcelSheet(
  month: string,
  accountCurrency: string,
): Promise<StoredExcelSheet | null> {
  const sql = client();
  const rows = await sql<RawExcelSheet[]>`
    SELECT month, account_currency, file_name, headers, rows, uploaded_at
    FROM excel_sheets
    WHERE month = ${month} AND account_currency = ${accountCurrency}
  `;
  return rows[0] ? mapExcelSheet(rows[0]) : null;
}

export async function saveExcelSheet(
  s: Omit<StoredExcelSheet, "uploadedAt">,
): Promise<StoredExcelSheet> {
  const sql = client();
  await sql`
    INSERT INTO excel_sheets (month, account_currency, file_name, headers, rows, uploaded_at)
    VALUES (${s.month}, ${s.accountCurrency}, ${s.fileName}, ${sql.json(s.headers)}, ${sql.json(s.rows)}, now())
    ON CONFLICT (month, account_currency) DO UPDATE SET
      file_name = EXCLUDED.file_name,
      headers = EXCLUDED.headers,
      rows = EXCLUDED.rows,
      uploaded_at = now()
  `;
  return { ...s, uploadedAt: new Date().toISOString() };
}

export async function deleteExcelSheet(month: string, accountCurrency: string) {
  await client()`
    DELETE FROM excel_sheets
    WHERE month = ${month} AND account_currency = ${accountCurrency}
  `;
}

export async function listExcelSheets(opts: {
  sinceMonth?: string;
}): Promise<StoredExcelSheet[]> {
  const sql = client();
  const rows = opts.sinceMonth
    ? await sql<RawExcelSheet[]>`
        SELECT month, account_currency, file_name, headers, rows, uploaded_at
        FROM excel_sheets
        WHERE month >= ${opts.sinceMonth}
        ORDER BY month ASC, account_currency ASC
      `
    : await sql<RawExcelSheet[]>`
        SELECT month, account_currency, file_name, headers, rows, uploaded_at
        FROM excel_sheets
        ORDER BY month ASC, account_currency ASC
      `;
  return rows.map(mapExcelSheet);
}

// ---- Row assignments (Gauthier / Robin / Jacqueline / À créer) ----
export type RowAssignee = "gauthier" | "robin" | "jacqueline" | "a_creer";

/** Surcharges saisies avant la création de la facture, sur une ligne du
 *  relevé (aucune facture n'existe encore à ce stade). */
export type RowSelfOverride = {
  amount: number | null;
  description: string | null;
  logoB64: string | null;
  logoMime: string | null;
  logoDisabled: boolean;
  /** Nom qui figurera sur la facture (à la place du libellé bancaire). */
  issuerName: string | null;
  /** Mise en page choisie ("classic" | "minimal" | "band" | "serif"). */
  template: string | null;
};

export const EMPTY_ROW_OVERRIDE: RowSelfOverride = {
  amount: null,
  description: null,
  logoB64: null,
  logoMime: null,
  logoDisabled: false,
  issuerName: null,
  template: null,
};

export function mapRowSelfOverride(raw: unknown): RowSelfOverride {
  if (!raw || typeof raw !== "object") return { ...EMPTY_ROW_OVERRIDE };
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);
  const num = typeof o.amount === "number" && Number.isFinite(o.amount) ? o.amount : null;
  return {
    amount: num,
    description: str(o.description),
    logoB64: str(o.logoB64),
    logoMime: str(o.logoMime),
    logoDisabled: o.logoDisabled === true,
    issuerName: str(o.issuerName),
    template: str(o.template),
  };
}

export type RowAssignment = {
  month: string;
  accountCurrency: string;
  rowNumber: number;
  assignee: RowAssignee;
  creditorKey: string | null;
  assignedBy: string | null;
  assignedAt: string;
  autoCascaded: boolean;
  problem: boolean;
  selfInvoice: RowSelfOverride;
};

type RawRowAssignment = {
  month: string;
  account_currency: string;
  row_number: number;
  assignee: string;
  creditor_key: string | null;
  assigned_by: string | null;
  assigned_at: Date;
  auto_cascaded: boolean;
  problem: boolean;
  self_invoice?: unknown;
};

const mapRowAssignment = (r: RawRowAssignment): RowAssignment => ({
  month: r.month,
  accountCurrency: r.account_currency,
  rowNumber: r.row_number,
  assignee: r.assignee as RowAssignee,
  creditorKey: r.creditor_key,
  assignedBy: r.assigned_by,
  assignedAt: r.assigned_at.toISOString(),
  autoCascaded: r.auto_cascaded,
  problem: r.problem,
  selfInvoice: mapRowSelfOverride(r.self_invoice),
});

export async function getRowAssignmentsForSheet(
  month: string,
  accountCurrency: string,
): Promise<RowAssignment[]> {
  // La colonne self_invoice est créée à la volée : on s'assure qu'elle
  // existe avant de la sélectionner.
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<RawRowAssignment[]>`
    SELECT month, account_currency, row_number, assignee, creditor_key,
           assigned_by, assigned_at, auto_cascaded, problem, self_invoice
    FROM row_assignments
    WHERE month = ${month} AND account_currency = ${accountCurrency}
  `;
  return rows.map(mapRowAssignment);
}

/** Lignes de relevé qui ont une facture validée (mois, devise, ligne, fournisseur). */
export async function listMatchedRowKeys(): Promise<
  { month: string; accountCurrency: string; row: number; creditor: string | null }[]
> {
  const sql = client();
  const rows = await sql<
    { month: string; account_currency: string | null; row: number; creditor: string | null }[]
  >`
    SELECT to_char(invoice_date, 'YYYY-MM') AS month, account_currency,
           excel_row_matched AS row, creditor
    FROM invoices
    WHERE status = 'matched'
      AND excel_row_matched IS NOT NULL AND invoice_date IS NOT NULL
  `;
  return rows.map((r) => ({
    month: r.month,
    accountCurrency: r.account_currency ?? "USD",
    row: r.row,
    creditor: r.creditor,
  }));
}

export async function listAllRowAssignments(opts: {
  assignee?: RowAssignee;
}): Promise<RowAssignment[]> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = opts.assignee
    ? await sql<RawRowAssignment[]>`
        SELECT month, account_currency, row_number, assignee, creditor_key,
               assigned_by, assigned_at, auto_cascaded, problem, self_invoice
        FROM row_assignments
        WHERE assignee = ${opts.assignee}
        ORDER BY month DESC, account_currency ASC, row_number ASC
      `
    : await sql<RawRowAssignment[]>`
        SELECT month, account_currency, row_number, assignee, creditor_key,
               assigned_by, assigned_at, auto_cascaded, problem, self_invoice
        FROM row_assignments
        ORDER BY month DESC, account_currency ASC, row_number ASC
      `;
  return rows.map(mapRowAssignment);
}

export async function upsertRowAssignment(a: {
  month: string;
  accountCurrency: string;
  rowNumber: number;
  assignee: RowAssignee;
  creditorKey: string | null;
  assignedBy: string | null;
  autoCascaded?: boolean;
}): Promise<void> {
  const sql = client();
  await sql`
    INSERT INTO row_assignments
      (month, account_currency, row_number, assignee, creditor_key,
       assigned_by, assigned_at, auto_cascaded)
    VALUES
      (${a.month}, ${a.accountCurrency}, ${a.rowNumber}, ${a.assignee},
       ${a.creditorKey}, ${a.assignedBy}, now(), ${a.autoCascaded ?? false})
    ON CONFLICT (month, account_currency, row_number) DO UPDATE SET
      assignee      = EXCLUDED.assignee,
      creditor_key  = COALESCE(EXCLUDED.creditor_key, row_assignments.creditor_key),
      assigned_by   = EXCLUDED.assigned_by,
      assigned_at   = now(),
      auto_cascaded = EXCLUDED.auto_cascaded
  `;
}

export async function insertAutoRowAssignmentIfAbsent(a: {
  month: string;
  accountCurrency: string;
  rowNumber: number;
  assignee: RowAssignee;
  creditorKey: string | null;
  assignedBy: string | null;
}): Promise<boolean> {
  const sql = client();
  const inserted = await sql<{ month: string }[]>`
    INSERT INTO row_assignments
      (month, account_currency, row_number, assignee, creditor_key,
       assigned_by, assigned_at, auto_cascaded)
    VALUES
      (${a.month}, ${a.accountCurrency}, ${a.rowNumber}, ${a.assignee},
       ${a.creditorKey}, ${a.assignedBy}, now(), TRUE)
    ON CONFLICT (month, account_currency, row_number) DO NOTHING
    RETURNING month
  `;
  return inserted.length > 0;
}

export async function deleteAssignmentsFor(assignee: RowAssignee): Promise<number> {
  const deleted = await client()<{ month: string }[]>`
    DELETE FROM row_assignments WHERE assignee = ${assignee} RETURNING month
  `;
  return deleted.length;
}

// Change la personne sans toucher aux marques (problème, auto).
export async function reassignRow(a: {
  month: string;
  accountCurrency: string;
  rowNumber: number;
  assignee: RowAssignee;
  assignedBy: string | null;
}): Promise<void> {
  await client()`
    UPDATE row_assignments
    SET assignee = ${a.assignee}, assigned_by = ${a.assignedBy}, assigned_at = now()
    WHERE month = ${a.month}
      AND account_currency = ${a.accountCurrency}
      AND row_number = ${a.rowNumber}
  `;
}

export async function setRowAssignmentProblem(
  month: string,
  accountCurrency: string,
  rowNumber: number,
  problem: boolean,
): Promise<boolean> {
  const updated = await client()<{ month: string }[]>`
    UPDATE row_assignments SET problem = ${problem}
    WHERE month = ${month}
      AND account_currency = ${accountCurrency}
      AND row_number = ${rowNumber}
    RETURNING month
  `;
  return updated.length > 0;
}

export async function deleteRowAssignment(
  month: string,
  accountCurrency: string,
  rowNumber: number,
): Promise<void> {
  await client()`
    DELETE FROM row_assignments
    WHERE month = ${month}
      AND account_currency = ${accountCurrency}
      AND row_number = ${rowNumber}
  `;
}

// ---- Reset (dev) ----
export async function resetDatabase() {
  const sql = client();
  await sql.begin(async (tx) => {
    await tx`DELETE FROM revenues`;
    await tx`DELETE FROM invoices`;
    await tx`DELETE FROM folder_mappings`;
    await tx`DELETE FROM mailboxes`;
    await tx`DELETE FROM businesses`;
    await tx`UPDATE drive_config SET provider=NULL, connected=FALSE, root_path=NULL WHERE id = 1`;
  });
  _seeded = false;
  await ensureSeeded();
}

export async function dbInfo() {
  const sql = client();
  const [{ b }] = await sql<{ b: number }[]>`SELECT COUNT(*)::int AS b FROM businesses`;
  const [{ mb }] = await sql<{ mb: number }[]>`SELECT COUNT(*)::int AS mb FROM mailboxes`;
  const [{ map }] = await sql<{ map: number }[]>`SELECT COUNT(*)::int AS map FROM folder_mappings`;
  const [{ inv }] = await sql<{ inv: number }[]>`SELECT COUNT(*)::int AS inv FROM invoices`;
  const [{ rev }] = await sql<{ rev: number }[]>`SELECT COUNT(*)::int AS rev FROM revenues`;
  // Get DB size
  let sizeBytes = 0;
  try {
    const [{ size }] = await sql<{ size: number }[]>`
      SELECT pg_database_size(current_database())::int AS size
    `;
    sizeBytes = size;
  } catch {}
  const masked = connectionString.replace(/:[^:@/]+@/, ":****@");
  return {
    file: masked,
    sizeBytes,
    counts: { businesses: b, mailboxes: mb, mappings: map, invoices: inv, revenues: rev },
  };
}

// ---- Factures « à créer » : surcharges par facture + défauts par débiteur ----
//
// `invoices.self_invoice` (JSONB) porte les surcharges d'une facture
// reconstituée : description, logo, clé débiteur, domaine.
// `merchant_defaults` porte ce qui est repris par défaut pour un débiteur
// (logo + description) quand une nouvelle ligne du même marchand apparaît.

let _selfSchemaReady = false;

async function ensureSelfInvoiceSchema(): Promise<void> {
  if (_selfSchemaReady) return;
  const sql = client();
  // DDL au premier appel de chaque instance : deux invocations simultanées
  // peuvent se marcher dessus (IF NOT EXISTS n'est pas atomique sous Postgres).
  // On log et on continue — la table existe déjà dans ce cas.
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS merchant_defaults (
        creditor_key   TEXT PRIMARY KEY,
        creditor_name  TEXT,
        description    TEXT,
        logo_b64       TEXT,
        logo_mime      TEXT,
        logo_disabled  BOOLEAN NOT NULL DEFAULT FALSE,
        template       TEXT,
        issuer_name    TEXT,
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE merchant_defaults ADD COLUMN IF NOT EXISTS logo_disabled BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`ALTER TABLE merchant_defaults ADD COLUMN IF NOT EXISTS template TEXT`;
    await sql`ALTER TABLE merchant_defaults ADD COLUMN IF NOT EXISTS issuer_name TEXT`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS self_invoice JSONB`;
  } catch (e) {
    console.warn("[db] ensureSelfInvoiceSchema:", (e as Error).message);
  }
  // Surcharges saisies avant création, portées par la ligne de relevé.
  try {
    await sql`ALTER TABLE row_assignments ADD COLUMN IF NOT EXISTS self_invoice JSONB`;
  } catch (e) {
    console.warn("[db] row_assignments.self_invoice:", (e as Error).message);
  }
  _selfSchemaReady = true;
}

export async function getRowSelfOverride(
  month: string,
  accountCurrency: string,
  rowNumber: number,
): Promise<RowSelfOverride> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<{ self_invoice: unknown }[]>`
    SELECT self_invoice FROM row_assignments
    WHERE month = ${month} AND account_currency = ${accountCurrency}
      AND row_number = ${rowNumber}
  `;
  return mapRowSelfOverride(rows[0]?.self_invoice);
}

/** Écrit (ou efface, avec null/undefined) les surcharges d'une ligne. */
export async function setRowSelfOverride(
  month: string,
  accountCurrency: string,
  rowNumber: number,
  patch: Partial<RowSelfOverride>,
): Promise<RowSelfOverride> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  const current = await getRowSelfOverride(month, accountCurrency, rowNumber);
  const next: RowSelfOverride = { ...current, ...patch };
  await sql`
    UPDATE row_assignments SET self_invoice = ${sql.json(next)}
    WHERE month = ${month} AND account_currency = ${accountCurrency}
      AND row_number = ${rowNumber}
  `;
  return next;
}

export type SelfInvoiceMeta = {
  creditorKey: string | null;
  label: string | null;
  domain: string | null;
  description: string | null;
  logoB64: string | null;
  logoMime: string | null;
  /** true = pas de logo du tout (l'utilisateur l'a retiré). */
  logoDisabled: boolean;
  /** true = le dernier PDF généré porte effectivement un logo. */
  logoPresent: boolean;
  /** Mise en page du PDF. */
  template: string | null;
};

const EMPTY_META: SelfInvoiceMeta = {
  creditorKey: null,
  label: null,
  domain: null,
  description: null,
  logoB64: null,
  logoMime: null,
  logoDisabled: false,
  logoPresent: false,
  template: null,
};

function mapSelfMeta(raw: unknown): SelfInvoiceMeta {
  if (!raw || typeof raw !== "object") return { ...EMPTY_META };
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);
  return {
    creditorKey: str(o.creditorKey),
    label: str(o.label),
    domain: str(o.domain),
    description: str(o.description),
    logoB64: str(o.logoB64),
    logoMime: str(o.logoMime),
    logoDisabled: o.logoDisabled === true,
    logoPresent: o.logoPresent === true,
    template: str(o.template),
  };
}

export async function getSelfInvoiceMeta(id: string): Promise<SelfInvoiceMeta> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<{ self_invoice: unknown }[]>`
    SELECT self_invoice FROM invoices WHERE id = ${id}
  `;
  return mapSelfMeta(rows[0]?.self_invoice);
}

export async function setSelfInvoiceMeta(
  id: string,
  meta: SelfInvoiceMeta,
): Promise<void> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  await sql`
    UPDATE invoices SET self_invoice = ${sql.json(meta)} WHERE id = ${id}
  `;
}

export type MerchantDefault = {
  creditorKey: string;
  creditorName: string | null;
  description: string | null;
  logoB64: string | null;
  logoMime: string | null;
  logoDisabled: boolean;
  /** Mise en page du débiteur — la même pour toutes ses factures. */
  template: string | null;
  /** Nom imprimé sur la facture (peut différer du libellé bancaire). */
  issuerName: string | null;
};

export async function getMerchantDefault(
  creditorKey: string,
): Promise<MerchantDefault | null> {
  if (!creditorKey) return null;
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<
    {
      creditor_key: string;
      creditor_name: string | null;
      description: string | null;
      logo_b64: string | null;
      logo_mime: string | null;
      logo_disabled: boolean;
      template: string | null;
      issuer_name: string | null;
    }[]
  >`
    SELECT creditor_key, creditor_name, description, logo_b64, logo_mime,
           logo_disabled, template, issuer_name
    FROM merchant_defaults WHERE creditor_key = ${creditorKey}
  `;
  const r = rows[0];
  if (!r) return null;
  return {
    creditorKey: r.creditor_key,
    creditorName: r.creditor_name,
    description: r.description,
    logoB64: r.logo_b64,
    logoMime: r.logo_mime,
    logoDisabled: r.logo_disabled === true,
    template: r.template,
    issuerName: r.issuer_name,
  };
}

/** Enregistre (ou met à jour) le modèle d'un débiteur. Les champs laissés
 *  à null sont conservés tels quels : on ne veut pas effacer un logo en
 *  changeant juste la description. */
export async function upsertMerchantDefault(d: {
  creditorKey: string;
  creditorName?: string | null;
  description?: string | null;
  logoB64?: string | null;
  logoMime?: string | null;
  logoDisabled?: boolean;
  template?: string | null;
  issuerName?: string | null;
}): Promise<void> {
  if (!d.creditorKey) return;
  await ensureSelfInvoiceSchema();
  const sql = client();
  const existing = await getMerchantDefault(d.creditorKey);
  const description = d.description !== undefined ? d.description : existing?.description ?? null;
  const logoB64 = d.logoB64 !== undefined ? d.logoB64 : existing?.logoB64 ?? null;
  const logoMime = d.logoMime !== undefined ? d.logoMime : existing?.logoMime ?? null;
  const logoDisabled =
    d.logoDisabled !== undefined ? d.logoDisabled : existing?.logoDisabled ?? false;
  const template = d.template !== undefined ? d.template : existing?.template ?? null;
  const issuerName =
    d.issuerName !== undefined ? d.issuerName : existing?.issuerName ?? null;
  await sql`
    INSERT INTO merchant_defaults (creditor_key, creditor_name, description, logo_b64, logo_mime, logo_disabled, template, issuer_name, updated_at)
    VALUES (${d.creditorKey}, ${d.creditorName ?? existing?.creditorName ?? null},
            ${description}, ${logoB64}, ${logoMime}, ${logoDisabled}, ${template},
            ${issuerName}, now())
    ON CONFLICT (creditor_key) DO UPDATE SET
      creditor_name = EXCLUDED.creditor_name,
      description   = EXCLUDED.description,
      logo_b64      = EXCLUDED.logo_b64,
      logo_mime     = EXCLUDED.logo_mime,
      logo_disabled = EXCLUDED.logo_disabled,
      template      = EXCLUDED.template,
      issuer_name   = EXCLUDED.issuer_name,
      updated_at    = now()
  `;
}

export type SelfInvoiceRow = {
  id: string;
  creditor: string | null;
  amount: number | null;
  currency: string | null;
  invoiceDate: string | null;
  accountCurrency: string;
  excelRowMatched: number | null;
  finalName: string | null;
  folderCode: string | null;
  drivePath: string | null;
  status: string;
  number: string | null;
  description: string | null;
  hasLogo: boolean;
  creditorKey: string | null;
  label: string | null;
  template: string | null;
};

/** Factures reconstituées, les plus récentes d'abord. */
export async function listSelfInvoices(limit = 200): Promise<SelfInvoiceRow[]> {
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<
    {
      id: string;
      creditor: string | null;
      amount: string | null;
      currency: string | null;
      invoice_date: Date | null;
      account_currency: string | null;
      excel_row_matched: number | null;
      final_name: string | null;
      folder_code: string | null;
      drive_path: string | null;
      status: string;
      attachment: { name?: string } | null;
      self_invoice: unknown;
    }[]
  >`
    SELECT id, creditor, amount, currency, invoice_date, account_currency,
           excel_row_matched, final_name, folder_code, drive_path, status, attachment,
           self_invoice
    FROM invoices
    WHERE mailbox_id = 'self-billed'
    ORDER BY invoice_date DESC NULLS LAST, id DESC
    LIMIT ${limit}
  `;

  return rows.map((r) => {
    const meta = mapSelfMeta(r.self_invoice);
    // Factures créées avant l'ajout de `self_invoice` : on recalcule la clé
    // depuis le créditeur pour qu'elles restent éditables et regroupables.
    const rawKey = meta.creditorKey ?? meta.label ?? r.creditor ?? "";
    const creditorKey = rawKey ? merchantKey(rawKey) : null;
    return {
      id: r.id,
      creditor: r.creditor,
      amount: r.amount != null ? Number(r.amount) : null,
      currency: r.currency,
      invoiceDate: r.invoice_date ? r.invoice_date.toISOString().slice(0, 10) : null,
      accountCurrency: r.account_currency ?? "USD",
      excelRowMatched: r.excel_row_matched,
      finalName: r.final_name,
      folderCode: r.folder_code,
      drivePath: r.drive_path,
      status: r.status,
      number: r.attachment?.name ? r.attachment.name.replace(/\.pdf$/i, "") : null,
      description: meta.description,
      hasLogo: meta.logoPresent,
      creditorKey,
      label: meta.label,
      template: meta.template,
    };
  });
}

/** Remplace le PDF stocké d'une facture (après régénération). */
export async function replaceInvoiceAttachment(
  id: string,
  att: { b64: string; sizeBytes: number; name: string; pages: number },
): Promise<void> {
  const sql = client();
  await sql`
    UPDATE invoices SET
      attachment_b64 = ${att.b64},
      attachment = ${sql.json({ name: att.name, sizeBytes: att.sizeBytes, pages: att.pages })}
    WHERE id = ${id}
  `;
}

export type DebtorInvoiceDefaults = {
  description: string | null;
  invoiceDate: string | null;
  template: string | null;
  logoB64: string | null;
  logoMime: string | null;
  logoDisabled: boolean;
  domain: string | null;
  /** Numéro de la facture (« INV-202610-020 »). */
  number: string | null;
};

/**
 * Dernière facture reconstituée d'un débiteur : sert de référence quand
 * `merchant_defaults` n'a jamais été rempli (factures créées avant, ou
 * créées une par une sans « appliquer aux autres »).
 */
export async function getDebtorInvoiceDefaults(
  creditorKey: string,
): Promise<DebtorInvoiceDefaults | null> {
  if (!creditorKey) return null;
  await ensureSelfInvoiceSchema();
  const sql = client();
  const rows = await sql<
    {
      invoice_date: Date | null;
      creditor: string | null;
      self_invoice: unknown;
      attachment: { name?: string } | null;
    }[]
  >`
    SELECT invoice_date, creditor, self_invoice, attachment
    FROM invoices
    WHERE mailbox_id = 'self-billed'
      AND self_invoice IS NOT NULL
      AND (
        self_invoice->>'creditorKey' = ${creditorKey}
        OR (self_invoice->>'creditorKey' IS NULL AND lower(creditor) = ${creditorKey})
      )
    ORDER BY invoice_date DESC NULLS LAST, id DESC
    LIMIT 1
  `;
  const r = rows[0];
  if (!r) return null;
  const meta = mapSelfMeta(r.self_invoice);
  return {
    description: meta.description,
    invoiceDate: r.invoice_date ? r.invoice_date.toISOString().slice(0, 10) : null,
    template: meta.template,
    logoB64: meta.logoB64,
    logoMime: meta.logoMime,
    logoDisabled: meta.logoDisabled,
    domain: meta.domain,
    number: r.attachment?.name ? r.attachment.name.replace(/\.pdf$/i, "") : null,
  };
}

/** Lignes du relevé couvertes par un brouillon (facture générée, non envoyée). */
export async function listDraftRowKeys(): Promise<
  { id: string; month: string; accountCurrency: string; row: number }[]
> {
  const sql = client();
  const rows = await sql<
    { id: string; month: string; account_currency: string | null; row: number }[]
  >`
    SELECT id, to_char(invoice_date, 'YYYY-MM') AS month, account_currency,
           excel_row_matched AS row
    FROM invoices
    WHERE status = 'draft' AND excel_row_matched IS NOT NULL AND invoice_date IS NOT NULL
  `;
  return rows.map((r) => ({
    id: r.id,
    month: r.month,
    accountCurrency: r.account_currency ?? "USD",
    row: r.row,
  }));
}

// ─── Factures renommées : qui les a ajoutées, qui les a validées ─────────────

let _renamedReviewSchemaReady = false;

/** Colonnes de suivi des « Facture (renommée) », créées au premier appel. */
async function ensureRenamedReviewSchema(): Promise<void> {
  if (_renamedReviewSchemaReady) return;
  const sql = client();
  try {
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS uploaded_by TEXT`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_by TEXT`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS check_status TEXT`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS check_notes TEXT`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ`;
    await sql`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS check_forced_by TEXT`;
  } catch (e) {
    // Deux instances en même temps : la colonne existe déjà, on continue.
    console.warn("ensureRenamedReviewSchema", (e as Error).message);
  }
  _renamedReviewSchemaReady = true;
}

export async function setInvoiceUploadedBy(id: string, email: string | null): Promise<void> {
  if (!email) return;
  await ensureRenamedReviewSchema();
  await client()`UPDATE invoices SET uploaded_by = ${email} WHERE id = ${id}`;
}

export type RenamedInvoice = {
  id: string;
  fileName: string;
  addedAt: string;
  uploadedBy: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  status: string;
  creditor: string | null;
  amount: number | null;
  currency: string | null;
  invoiceDate: string | null;
  folderCode: string | null;
  finalName: string | null;
  drivePath: string | null;
  accountCurrency: string | null;
  row: number | null;
  /** Double contrôle facture ↔ ligne : ok, problem, error, forced (classée malgré un problème), null = pas contrôlée. */
  checkStatus: string | null;
  checkProblems: string[];
  checkInvoice: { issuer: string | null; date: string | null; total: number | null; currency: string | null } | null;
  checkedAt: string | null;
  checkForcedBy: string | null;
};

/** Toutes les factures déposées par « Facture (renommée) », les plus récentes d'abord. */
export async function listRenamedInvoices(): Promise<RenamedInvoice[]> {
  await ensureRenamedReviewSchema();
  const rows = await client()<
    {
      id: string; subject: string | null; received_at: Date | string; uploaded_by: string | null;
      reviewed_by: string | null; reviewed_at: Date | string | null; status: string;
      creditor: string | null; amount: string | number | null; currency: string | null;
      invoice_date: string | null; folder_code: string | null; final_name: string | null;
      drive_path: string | null; account_currency: string | null; excel_row_matched: number | null;
      check_status: string | null; check_notes: string | null; checked_at: Date | string | null;
      check_forced_by: string | null;
    }[]
  >`
    SELECT id, subject, received_at, uploaded_by, reviewed_by, reviewed_at, status,
           creditor, amount, currency, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date,
           folder_code, final_name, drive_path, account_currency, excel_row_matched,
           check_status, check_notes, checked_at, check_forced_by
    FROM invoices
    WHERE mailbox_id = 'manual' AND from_email = 'manual@local'
      AND status <> 'archived'
    ORDER BY received_at DESC
  `;
  const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());
  return rows.map((r) => ({
    id: r.id,
    fileName: r.subject ?? r.id,
    addedAt: iso(r.received_at)!,
    uploadedBy: r.uploaded_by,
    reviewedBy: r.reviewed_by,
    reviewedAt: iso(r.reviewed_at),
    status: r.status,
    creditor: r.creditor,
    amount: r.amount == null ? null : Number(r.amount),
    currency: r.currency,
    invoiceDate: r.invoice_date,
    folderCode: r.folder_code,
    finalName: r.final_name,
    drivePath: r.drive_path,
    accountCurrency: r.account_currency,
    row: r.excel_row_matched,
    checkStatus: r.check_status,
    ...parseCheckNotes(r.check_notes),
    checkedAt: iso(r.checked_at),
    checkForcedBy: r.check_forced_by,
  }));
}

function parseCheckNotes(raw: string | null): Pick<RenamedInvoice, "checkProblems" | "checkInvoice"> {
  if (!raw) return { checkProblems: [], checkInvoice: null };
  try {
    const d = JSON.parse(raw) as { problems?: string[]; invoice?: RenamedInvoice["checkInvoice"] };
    return { checkProblems: d.problems ?? [], checkInvoice: d.invoice ?? null };
  } catch {
    return { checkProblems: [], checkInvoice: null };
  }
}

/** Enregistre le résultat du double contrôle d'une facture renommée. */
export async function saveInvoiceCheck(
  id: string,
  check: { status: string; problems: string[]; invoice: unknown; forcedBy?: string | null },
): Promise<void> {
  await ensureRenamedReviewSchema();
  const notes = JSON.stringify({ problems: check.problems, invoice: check.invoice });
  await client()`
    UPDATE invoices
    SET check_status = ${check.status}, check_notes = ${notes}, checked_at = now(),
        check_forced_by = COALESCE(${check.forcedBy ?? null}, check_forced_by)
    WHERE id = ${id}
  `;
}

/** Statut d'une facture renommée bloquée → forcée : on ne change que le statut du contrôle. */
export async function markInvoiceCheckForced(id: string, email: string): Promise<void> {
  await ensureRenamedReviewSchema();
  await client()`
    UPDATE invoices SET check_status = 'forced', check_forced_by = ${email} WHERE id = ${id}
  `;
}

/** Valide (email) ou retire la validation (null) de factures renommées. Renvoie le nombre modifié. */
export async function setRenamedInvoicesReviewed(
  ids: string[],
  email: string | null,
  opts: { onlyIfUnreviewed?: boolean } = {},
): Promise<number> {
  if (ids.length === 0) return 0;
  await ensureRenamedReviewSchema();
  const sql = client();
  const res = email
    ? await sql`
        UPDATE invoices SET reviewed_by = ${email}, reviewed_at = now()
        WHERE id = ANY(${ids}) AND mailbox_id = 'manual' AND from_email = 'manual@local'
          AND (${!opts.onlyIfUnreviewed} OR reviewed_at IS NULL)
      `
    : await sql`
        UPDATE invoices SET reviewed_by = NULL, reviewed_at = NULL
        WHERE id = ANY(${ids}) AND mailbox_id = 'manual' AND from_email = 'manual@local'
      `;
  return res.count;
}
