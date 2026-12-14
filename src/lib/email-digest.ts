import "server-only";

/**
 * Month-end email digest.
 *
 * Owner's ask: "at the end of the month, send the expense list and related
 * things to the e-mail configured in the settings".
 *
 *   - The recipient lives in Settings (app_settings), with BACKUP_EMAIL_TO as
 *     the fallback so an existing deployment keeps working unchanged.
 *   - Delivery is Resend's REST API — the same one-fetch path the monthly
 *     backup already uses (RESEND_API_KEY + BACKUP_EMAIL_FROM stay env vars).
 *   - The body carries the highlights (total, tags, top categories, members,
 *     biggest expense, year-to-date). The full list is the attached canonical
 *     7-column CSV, so it round-trips back through /api/import.
 *   - Automatic sends are idempotent per month (app_settings marker) and are
 *     fired by the month-end run of /api/cron/digest.
 */
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { format, parse } from "date-fns";
import { db } from "@/db";
import { getAppSetting, setAppSetting } from "@/db/app-settings-mutations";
import { categories, transactions } from "@/db/schema";
import { formatINR, rupeesToPaise } from "@/lib/money";
import { DIGEST_SENT_KEY_PREFIX, getDigestData, monthPeriod } from "@/lib/digest";
import { buildMonthCsv } from "@/lib/backup-delivery";
import { backupFilename } from "@/lib/export-format";
import { monthKeySchema } from "@/lib/validations";

export const EMAIL_DIGEST_TO_KEY = "email_digest_to";
export const EMAIL_DIGEST_ENABLED_KEY = "email_digest_enabled";
const SENT_KEY_PREFIX = "email_digest_sent:";

export interface EmailDigestConfig {
  /** Address saved in Settings, or null when unset. */
  to: string | null;
  /** Automatic month-end email enabled. */
  enabled: boolean;
  /** BACKUP_EMAIL_TO fallback from the environment, if any. */
  envTo: string | null;
  /** Resend sender + key present — without them nothing can be delivered. */
  ready: boolean;
}

export async function getEmailDigestConfig(): Promise<EmailDigestConfig> {
  const [to, enabled] = await Promise.all([
    getAppSetting(db, EMAIL_DIGEST_TO_KEY),
    getAppSetting(db, EMAIL_DIGEST_ENABLED_KEY),
  ]);
  return {
    to,
    enabled: enabled === "1",
    envTo: process.env.BACKUP_EMAIL_TO ?? null,
    ready: Boolean(process.env.RESEND_API_KEY && process.env.BACKUP_EMAIL_FROM),
  };
}

export async function setEmailDigestConfig(to: string, enabled: boolean): Promise<void> {
  await setAppSetting(db, EMAIL_DIGEST_TO_KEY, to);
  await setAppSetting(db, EMAIL_DIGEST_ENABLED_KEY, enabled ? "1" : "0");
}

/** Settings address wins; the env var is only a fallback. */
function resolveRecipient(config: EmailDigestConfig): string | null {
  return config.to || config.envTo;
}

function monthLabel(month: string): string {
  return format(parse(`${month}-01`, "yyyy-MM-dd", new Date()), "MMMM yyyy");
}

function monthBounds(monthKey: string): { start: string; end: string } {
  const month = monthKeySchema.parse(monthKey);
  const [y, m] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, "0")}` };
}

/** Per-month sums since 1 January of that year, for the year-to-date line. */
async function yearToDatePaise(year: number, end: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
    .from(transactions)
    .where(and(gte(transactions.date, `${year}-01-01`), lte(transactions.date, end)));
  return rupeesToPaise(row?.total ?? "0");
}

async function largestExpense(start: string, end: string) {
  const [row] = await db
    .select({
      amount: transactions.amount,
      note: transactions.note,
      categoryName: categories.name,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(and(gte(transactions.date, start), lte(transactions.date, end)))
    .orderBy(desc(transactions.amount))
    .limit(1);
  return row ? { paise: rupeesToPaise(row.amount), note: row.note, categoryName: row.categoryName } : null;
}

export interface MonthEndEmailInput {
  month: string;
  label: string;
  totalPaise: number;
  count: number;
  recurringPaise: number;
  lifestylePaise: number;
  oneTimePaise: number;
  categories: { name: string; paise: number }[];
  members: { name: string; paise: number }[];
  largest: { paise: number; note: string | null; categoryName: string | null } | null;
  ytdPaise: number;
  rows: number;
  truncated: boolean;
}

/**
 * Plain-text body: totals and highlights only. The entries themselves are in
 * the attachment, so a busy month cannot make an unreadable email.
 */
export function buildMonthEndEmailText(input: MonthEndEmailInput): string {
  const year = input.month.slice(0, 4);
  const lastMonthLabel = format(parse(`${input.month}-01`, "yyyy-MM-dd", new Date()), "MMM");
  const lines = [
    `Family Ledger · ${input.label}`,
    "",
    `Total spent: ${formatINR(input.totalPaise)} · ${input.count} ${input.count === 1 ? "entry" : "entries"}`,
    `Year to date (Jan–${lastMonthLabel} ${year}): ${formatINR(input.ytdPaise)}`,
    "",
    "By tag",
    `• Lifestyle: ${formatINR(input.lifestylePaise)}`,
    `• Bills: ${formatINR(input.recurringPaise)}`,
    `• One-time: ${formatINR(input.oneTimePaise)}`,
  ];

  if (input.categories.length > 0) {
    lines.push("", "Top categories");
    for (const category of input.categories) lines.push(`• ${category.name}: ${formatINR(category.paise)}`);
  }
  if (input.members.length > 0) {
    lines.push("", "By member");
    for (const member of input.members) lines.push(`• ${member.name}: ${formatINR(member.paise)}`);
  }
  if (input.largest) {
    const detail = input.largest.note || input.largest.categoryName || "Uncategorized";
    lines.push("", `Biggest single expense: ${formatINR(input.largest.paise)} — ${detail}`);
  }

  lines.push(
    "",
    `Attached: ${input.rows} ${input.rows === 1 ? "entry" : "entries"} as a CSV in the app's 7-column format, so it can be imported straight back.`,
  );
  if (input.truncated) {
    lines.push("The CSV hit the export row cap, so this month's file is incomplete.");
  }
  return lines.join("\n");
}

async function sendViaResend(input: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  filename: string;
  csv: string;
}): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: input.from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
        attachments: [{ filename: input.filename, content: Buffer.from(input.csv, "utf8").toString("base64") }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("Month-end email failed", response.status, detail);
      return { ok: false, detail: detail || `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    console.error("Month-end email threw", error);
    return { ok: false, detail: "Request failed" };
  }
}

export interface MonthEndEmailResult {
  ok: boolean;
  status?: number;
  error?: string;
  month: string;
  rows?: number;
  to?: string;
  detail?: string;
}

/**
 * Build and deliver one month's email. Idempotent per month unless `force`
 * (the manual "send now" button is an explicit intent to re-send).
 */
export async function sendMonthEndEmail(
  month: string,
  options: { force?: boolean } = {},
): Promise<MonthEndEmailResult> {
  const parsed = monthKeySchema.safeParse(month);
  if (!parsed.success) return { ok: false, status: 400, error: "Invalid month", month };
  const key = parsed.data;
  const label = monthLabel(key);

  const config = await getEmailDigestConfig();
  const to = resolveRecipient(config);
  if (!to) {
    return { ok: false, status: 503, error: "Set an email address in Settings first", month: key };
  }
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.BACKUP_EMAIL_FROM;
  if (!apiKey || !from) {
    return { ok: false, status: 503, error: "Email delivery is not configured (set RESEND_API_KEY + BACKUP_EMAIL_FROM)", month: key };
  }

  const sentKey = `${SENT_KEY_PREFIX}${key}`;
  if (!options.force && (await getAppSetting(db, sentKey))) {
    return { ok: true, month: key, detail: "already_sent" };
  }

  const { start, end } = monthBounds(key);
  const [{ csv, rows, truncated }, digest, largest, ytdPaise] = await Promise.all([
    buildMonthCsv(key),
    getDigestData(start, end),
    largestExpense(start, end),
    yearToDatePaise(Number(key.slice(0, 4)), end),
  ]);

  const text = buildMonthEndEmailText({
    month: key,
    label,
    totalPaise: digest.totalPaise,
    count: digest.count,
    recurringPaise: digest.recurringPaise,
    lifestylePaise: digest.lifestylePaise,
    oneTimePaise: digest.oneTimePaise,
    categories: digest.categories,
    members: digest.members,
    largest,
    ytdPaise,
    rows,
    truncated,
  });
  const total = rows === 0 ? "no entries" : `${rows} ${rows === 1 ? "entry" : "entries"} · ${formatINR(digest.totalPaise)}`;
  const subject = `Family Ledger · ${label} — ${total}`;

  const sent = await sendViaResend({
    apiKey,
    from,
    to,
    subject,
    text,
    filename: backupFilename(key, "csv"),
    csv,
  });
  if (!sent.ok) {
    return { ok: false, status: 502, error: "Email delivery failed", detail: sent.detail, month: key, to };
  }

  await setAppSetting(db, sentKey, new Date().toISOString());
  // Same history surface as the other channels, so "last sent" shows email too
  // (the period key is the full-month one, exactly like the month-end digest).
  await setAppSetting(db, `${DIGEST_SENT_KEY_PREFIX}email:${monthPeriod(key).key}`, new Date().toISOString());

  return { ok: true, month: key, rows, to };
}
