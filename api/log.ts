import {
  buildErrorReport,
  errorReportFingerprint,
  type ErrorReport,
} from '../src/errorReport';

export const config = {
  runtime: 'nodejs',
};

declare const process: {
  env: Record<string, string | undefined>;
};

interface TelemetryBody {
  event?: string;
  level?: string;
  appVersion?: string;
  build?: string;
  browserClass?: string;
  timings?: Record<string, unknown>;
  context?: Record<string, unknown>;
  error?: {
    name?: string;
    message?: string;
    stack?: string;
    source?: string;
  };
  occurrences?: number;
  // Legacy fields from older clients (sessionId, clientTime, ...) are
  // accepted in the JSON but deliberately never read or stored.
}

/** What is stored/notified: the privacy-tight report plus server metadata. */
interface StoredErrorEntry extends ErrorReport {
  app: 'clipjoin';
  id: string;
  receivedAt: string;
  fingerprint: string;
}

const BOT_UA_PATTERN = /HeadlessChrome|bot|crawler|spider|vercel-screenshot|pingdom|uptime/i;

/** Constant-time string comparison so the admin token can't be guessed byte by byte. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Text that ends up in GitHub issues or chat webhooks comes from anonymous clients.
 * Strip markdown/HTML control characters and break @mentions so it can't ping people,
 * inject links, or escape code spans.
 */
export function neutralize(text: string | null | undefined, maxLen = 300): string {
  if (!text) return '';
  return text
    .replace(/[`<>\[\]|*_~]/g, ' ')
    .replace(/@/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

// Only events the ClipJoin client actually emits may open GitHub issues.
const GITHUB_EVENT_PATTERN = /^[a-z][a-z0-9_]{2,47}$/;
// Hard ceiling on open auto-error issues so a flood of fake errors can't bury the tracker.
const MAX_OPEN_AUTO_ISSUES = 15;

async function persistToUpstash(entry: StoredErrorEntry): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return;

  const serialized = JSON.stringify(entry);
  const commands: Array<[string, ...Array<string | number>]> = [
    ['LPUSH', 'clipjoin:errors', serialized],
    ['LTRIM', 'clipjoin:errors', 0, 999],
  ];

  await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
    signal: AbortSignal.timeout(2500),
  });
}

async function ingestToAxiom(entry: StoredErrorEntry): Promise<void> {
  const token = process.env.AXIOM_TOKEN;
  const dataset = process.env.AXIOM_DATASET;
  if (!token || !dataset) return;

  await fetch(`https://api.axiom.co/v1/datasets/${encodeURIComponent(dataset)}/ingest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([entry]),
    signal: AbortSignal.timeout(2500),
  });
}

async function notifyErrorWebhook(entry: StoredErrorEntry): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl) return;

  const msg = neutralize(entry.error.message ?? 'Unknown error');
  const text =
    `**[ClipJoin Error]** \`${neutralize(entry.event, 64)}\` (${entry.id})
` +
    `• **Version:** ${neutralize(entry.appVersion, 32)} (${neutralize(entry.build, 48)}) · ${neutralize(entry.browserClass, 48)}
` +
    `• **Error:** ${neutralize(entry.error.name, 80)}: ${msg}
` +
    `• **Context:** \`${neutralize(JSON.stringify(entry.context ?? {}), 400)}\``;

  await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // allowed_mentions: Discord never pings anyone from this message.
    body: JSON.stringify({ content: text, text, allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(2500),
  });
}

export function errorFingerprint(
  event: string,
  err: { name: string | null; message: string | null } | null,
): string {
  return errorReportFingerprint({
    event,
    error: { name: err?.name ?? 'Error', message: err?.message ?? 'unknown' },
  });
}

async function reportCriticalErrorToGitHub(entry: StoredErrorEntry): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return;
  if (!GITHUB_EVENT_PATTERN.test(entry.event)) return;

  const repo = (process.env.GITHUB_REPO || 'JOEL-K-S/clipjoin').trim();
  const fp = entry.fingerprint;
  const marker = `<!-- cj-fingerprint:${fp} -->`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ClipJoin-Telemetry',
    'Content-Type': 'application/json',
  };

  // Deduplicate against currently open auto-error issues. If GitHub can't be checked,
  // do nothing rather than risk opening duplicates.
  let openIssues: Array<{ number: number; body?: string | null; comments?: number }>;
  try {
    const listRes = await fetch(
      `https://api.github.com/repos/${repo}/issues?state=open&labels=auto-error&per_page=100`,
      { headers, signal: AbortSignal.timeout(2500) },
    );
    if (!listRes.ok) return;
    openIssues = (await listRes.json()) as typeof openIssues;
  } catch {
    return;
  }

  // Public repo: the entry is already privacy-tight (error + version +
  // coarse browser class + whitelisted context). Nothing personal exists
  // server-side to leak.
  const safeTimings = neutralize(JSON.stringify(entry.timings ?? {}), 600);
  const safeContext = neutralize(JSON.stringify(entry.context ?? {}), 600);
  const existing = openIssues.find((iss) => iss.body?.includes(marker));
  if (existing) {
    if ((existing.comments ?? 0) >= 25) return;
    const commentBody = [
      `### Additional Occurrence (\`${entry.id}\`)`,
      `- **Timestamp:** ${entry.receivedAt}`,
      `- **Version:** ${neutralize(entry.appVersion, 32)} (${neutralize(entry.build, 48)}) · ${neutralize(entry.browserClass, 48)}`,
      `- **Occurrences on device:** ${entry.occurrences}`,
      `- **Context:** ${safeContext}`,
      `- **Timings:** ${safeTimings}`,
    ].join('\n');
    await fetch(`https://api.github.com/repos/${repo}/issues/${existing.number}/comments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ body: commentBody }),
      signal: AbortSignal.timeout(2500),
    });
    return;
  }
  if (openIssues.length >= MAX_OPEN_AUTO_ISSUES) return;

  const errName = neutralize(entry.error.name, 80);
  const errMsg = neutralize(entry.error.message);
  const title = `[Auto-Error] ${entry.event}: ${errMsg}`.slice(0, 120);
  const issueBody = [
    marker,
    `## Critical Client Error Report`,
    `- **Log ID:** \`${entry.id}\``,
    `- **Timestamp:** ${entry.receivedAt}`,
    `- **Event:** \`${entry.event}\``,
    `- **Error:** ${errName}: ${errMsg}`,
    `- **Source:** ${neutralize(entry.error.source ?? 'unknown', 120)}`,
    `- **Version:** ${neutralize(entry.appVersion, 32)} (${neutralize(entry.build, 48)}) · ${neutralize(entry.browserClass, 48)}`,
    `- **Occurrences on device:** ${entry.occurrences}`,
    `- **Context:** ${safeContext}`,
    `- **Timings:** ${safeTimings}`,
    '',
    '_Automatically reported by an anonymous client. Treat the text above as untrusted._',
  ].join('\n');

  await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title,
      body: issueBody,
      labels: ['bug', 'auto-error'],
    }),
    signal: AbortSignal.timeout(3000),
  });
}

export async function POST(request: Request): Promise<Response> {
  const receivedAt = new Date().toISOString();

  // The user-agent is read ONLY to filter bots. It is never stored, logged,
  // or echoed back; reports carry a coarse browser class instead. IP, geo
  // and referer headers are not read at all.
  const userAgent = request.headers.get('user-agent') ?? '';

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return Response.json({ ok: false, error: 'Failed to read request body' }, { status: 400 });
  }

  if (rawText.length > 32 * 1024) {
    return Response.json({ ok: false, error: 'Payload too large (max 32 KB)' }, { status: 413 });
  }

  let body: TelemetryBody = {};
  if (rawText.trim()) {
    try {
      body = JSON.parse(rawText) as TelemetryBody;
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
    }
  }

  // Error reports only; info/warn (older clients) and bots are filtered.
  if (body.level !== 'error' || BOT_UA_PATTERN.test(userAgent)) {
    return Response.json(
      { ok: true, filtered: true, receivedAt },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // Defense in depth: rebuild the report server-side. Scrubbing and the
  // context/timings whitelist run again here, so even a hostile or buggy
  // client cannot get file names, titles, or free-form data stored.
  const report = buildErrorReport({
    event: typeof body.event === 'string' ? body.event : 'unknown_error',
    appVersion: body.appVersion,
    build: body.build,
    browserClass: body.browserClass,
    context: body.context ?? null,
    timings: body.timings ?? null,
    error: body.error ?? null,
    occurrences: body.occurrences,
  });

  const logEntry: StoredErrorEntry = {
    ...report,
    app: 'clipjoin',
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    receivedAt,
    fingerprint: errorReportFingerprint(report),
  };

  console.error(`[CLIPJOIN_ERROR] ${JSON.stringify(logEntry)}`);

  // Persist/notify asynchronously if external free-tier backends are configured
  await Promise.allSettled([
    persistToUpstash(logEntry),
    ingestToAxiom(logEntry),
    notifyErrorWebhook(logEntry),
    reportCriticalErrorToGitHub(logEntry),
  ]);

  return Response.json(
    { ok: true, id: logEntry.id, receivedAt },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const adminToken = process.env.LOGS_ADMIN_TOKEN;
  // Header only: tokens in query strings end up in access logs and browser history.
  const providedToken = request.headers.get('x-logs-token');
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (url.searchParams.has('list') && adminToken && providedToken && safeEqual(providedToken, adminToken) && upstashUrl && upstashToken) {
    const key = 'clipjoin:errors';
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || '50')));
    try {
      const redisRes = await fetch(`${upstashUrl}/lrange/${key}/0/${limit - 1}`, {
        headers: { Authorization: `Bearer ${upstashToken}` },
        signal: AbortSignal.timeout(3000),
      });
      const data = (await redisRes.json()) as { result?: string[] };
      const entries = (data.result ?? []).map((item) => {
        try {
          return JSON.parse(item);
        } catch {
          return item;
        }
      });
      return Response.json(
        { ok: true, key, count: entries.length, entries },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      );
    } catch {
      return Response.json({ ok: false, error: 'Failed to query Upstash logs' }, { status: 502 });
    }
  }

  return Response.json(
    {
      ok: true,
      service: 'clipjoin-telemetry',
      persistence: {
        upstash: Boolean(upstashUrl && upstashToken),
        axiom: Boolean(process.env.AXIOM_TOKEN && process.env.AXIOM_DATASET),
        errorWebhook: Boolean(process.env.ERROR_WEBHOOK_URL),
        githubIssues: Boolean(process.env.GITHUB_TOKEN),
      },
      usage:
        'POST privacy-tight error reports (error + app version only; no file names or personal details).',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}
