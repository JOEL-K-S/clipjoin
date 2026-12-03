export const config = {
  runtime: 'nodejs',
};

declare const process: {
  env: Record<string, string | undefined>;
};

interface TelemetryBody {
  event?: string;
  level?: 'info' | 'warn' | 'error';
  sessionId?: string;
  clientTime?: string;
  timings?: Record<string, unknown>;
  context?: Record<string, unknown>;
  error?: {
    name?: string;
    message?: string;
    stack?: string;
    source?: string;
  };
}

const BOT_UA_PATTERN = /HeadlessChrome|bot|crawler|spider|vercel-screenshot|pingdom|uptime/i;

function firstIp(headerVal: string | null): string | null {
  if (!headerVal) return null;
  const first = headerVal.split(',')[0]?.trim();
  return first || null;
}

function safeStr(val: unknown, maxLen = 400): string | null {
  if (typeof val !== 'string') return null;
  return val.length > maxLen ? `${val.slice(0, maxLen)}…` : val;
}

function decodeGeoValue(val: string | null): string | null {
  if (!val) return null;
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

async function persistToUpstash(entry: Record<string, unknown>, level: string): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return;

  const serialized = JSON.stringify(entry);
  const commands: Array<[string, ...Array<string | number>]> = [
    ['LPUSH', 'clipjoin:logs', serialized],
    ['LTRIM', 'clipjoin:logs', 0, 1999],
  ];
  if (level === 'error' || level === 'warn') {
    commands.push(['LPUSH', 'clipjoin:errors', serialized], ['LTRIM', 'clipjoin:errors', 0, 999]);
  }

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

async function ingestToAxiom(entry: Record<string, unknown>): Promise<void> {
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

async function notifyErrorWebhook(entry: {
  id: string;
  event: string;
  level: string;
  network: { ip: string; country: string | null; city: string | null };
  error: { name: string | null; message: string | null; source: string | null } | null;
  context: Record<string, unknown> | null;
}): Promise<void> {
  const webhookUrl = process.env.ERROR_WEBHOOK_URL;
  if (!webhookUrl || entry.level !== 'error') return;

  const loc = [entry.network.city, entry.network.country].filter(Boolean).join(', ') || 'Unknown';
  const msg = entry.error?.message ?? 'Unknown error';
  const text = `**[ClipJoin Error]** \`${entry.event}\` (${entry.id})\n• **IP/Geo:** \`${entry.network.ip}\` (${loc})\n• **Error:** ${entry.error?.name ?? 'Error'}: ${msg}\n• **Context:** \`${JSON.stringify(entry.context ?? {}).slice(0, 400)}\``;

  await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: text, text }),
    signal: AbortSignal.timeout(2500),
  });
}

function errorFingerprint(
  event: string,
  err: { name: string | null; message: string | null } | null,
): string {
  const normalizedMsg = (err?.message ?? 'unknown')
    .replace(/[0-9a-f]{8,}/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 140);
  const input = `${event}|${err?.name ?? 'Error'}|${normalizedMsg}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function reportCriticalErrorToGitHub(entry: {
  id: string;
  receivedAt: string;
  event: string;
  level: string;
  sessionId: string | null;
  network: { country: string | null; region: string | null; city: string | null; userAgent: string | null };
  timings: Record<string, unknown> | null;
  context: Record<string, unknown> | null;
  error: { name: string | null; message: string | null; stack: string | null; source: string | null } | null;
}): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  if (!token || entry.level !== 'error') return;

  const repo = (process.env.GITHUB_REPO || 'JOEL-K-S/clipjoin').trim();
  const fp = errorFingerprint(entry.event, entry.error);
  const marker = `<!-- cj-fingerprint:${fp} -->`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ClipJoin-Telemetry',
    'Content-Type': 'application/json',
  };

  const geoLabel =
    [entry.network.region, entry.network.country].filter(Boolean).join(', ') || 'Unknown';

  // Deduplicate against currently open auto-error issues
  try {
    const listRes = await fetch(
      `https://api.github.com/repos/${repo}/issues?state=open&labels=auto-error&per_page=30`,
      { headers, signal: AbortSignal.timeout(2500) },
    );
    if (listRes.ok) {
      const openIssues = (await listRes.json()) as Array<{
        number: number;
        body?: string | null;
        comments?: number;
      }>;
      const existing = openIssues.find((iss) => iss.body?.includes(marker));
      if (existing) {
        if ((existing.comments ?? 0) >= 25) return;
        const commentBody = [
          `### Additional Occurrence (\`${entry.id}\`)`,
          `- **Timestamp:** ${entry.receivedAt}`,
          `- **Region:** ${geoLabel} *(client IP omitted for privacy)*`,
          `- **Source:** \`${entry.error?.source ?? 'unknown'}\``,
          `- **Timings:** \`${JSON.stringify(entry.timings ?? {})}\``,
          `- **Context:** \`${JSON.stringify(entry.context ?? {}).slice(0, 800)}\``,
        ].join('\n');
        await fetch(`https://api.github.com/repos/${repo}/issues/${existing.number}/comments`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: commentBody }),
          signal: AbortSignal.timeout(2500),
        });
        return;
      }
    }
  } catch {
    // Fall through to creating an issue cleanly if list check fails
  }

  const errName = entry.error?.name ?? 'Error';
  const errMsg = entry.error?.message ?? 'Unknown error';
  const title = `[Auto-Error] ${entry.event}: ${errMsg}`.slice(0, 120);
  const issueBody = [
    marker,
    `## Critical Client Error Report`,
    `- **Log ID:** \`${entry.id}\` *(raw IP redacted in GitHub; check private Vercel/Upstash logs by ID)*`,
    `- **Timestamp:** ${entry.receivedAt}`,
    `- **Event:** \`${entry.event}\``,
    `- **Error:** \`${errName}: ${errMsg}\``,
    `- **Source:** \`${entry.error?.source ?? 'unknown'}\``,
    `- **Region / UA:** ${geoLabel} · \`${entry.network.userAgent ?? 'unknown'}\``,
    '',
    '### Timings',
    '```json',
    JSON.stringify(entry.timings ?? {}, null, 2),
    '```',
    '',
    '### Context',
    '```json',
    JSON.stringify(entry.context ?? {}, null, 2),
    '```',
    ...(entry.error?.stack
      ? ['', '### Stack Trace', '```', entry.error.stack.slice(0, 1500), '```']
      : []),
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
  const requestStart = Date.now();

  const forwardedFor = request.headers.get('x-forwarded-for');
  const realIp = request.headers.get('x-real-ip');
  const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
  const ip = firstIp(forwardedFor) ?? firstIp(vercelForwarded) ?? realIp ?? 'unknown';

  const geo = {
    country: decodeGeoValue(request.headers.get('x-vercel-ip-country')),
    region: decodeGeoValue(request.headers.get('x-vercel-ip-country-region')),
    city: decodeGeoValue(request.headers.get('x-vercel-ip-city')),
  };

  const userAgent = safeStr(request.headers.get('user-agent'), 280);
  const referer = safeStr(request.headers.get('referer'), 200);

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

  const event = safeStr(body.event, 64) ?? 'unknown';
  const level = body.level === 'error' || body.level === 'warn' ? body.level : 'info';

  // Skip automated headless crawlers from polluting server/external logs on idle pings
  if (userAgent && BOT_UA_PATTERN.test(userAgent) && level === 'info') {
    return Response.json(
      { ok: true, filtered: true, receivedAt, ip, geo },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const logEntry = {
    app: 'clipjoin',
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    receivedAt,
    serverLatencyMs: Date.now() - requestStart,
    event,
    level,
    sessionId: safeStr(body.sessionId, 64),
    clientTime: safeStr(body.clientTime, 64),
    network: {
      ip,
      xForwardedFor: safeStr(forwardedFor, 160),
      ...geo,
      userAgent,
      referer,
    },
    timings: body.timings ?? null,
    context: body.context ?? null,
    error: body.error
      ? {
          name: safeStr(body.error.name, 80),
          message: safeStr(body.error.message, 600),
          stack: safeStr(body.error.stack, 1800),
          source: safeStr(body.error.source, 120),
        }
      : null,
  };

  const line = JSON.stringify(logEntry);
  if (level === 'error') {
    console.error(`[CLIPJOIN_ERROR] ${line}`);
  } else if (level === 'warn') {
    console.warn(`[CLIPJOIN_WARN] ${line}`);
  } else {
    console.log(`[CLIPJOIN_LOG] ${line}`);
  }

  // Persist/notify asynchronously if external free-tier backends are configured
  await Promise.allSettled([
    persistToUpstash(logEntry, level),
    ingestToAxiom(logEntry),
    notifyErrorWebhook(logEntry),
    reportCriticalErrorToGitHub(logEntry),
  ]);

  return Response.json(
    {
      ok: true,
      id: logEntry.id,
      receivedAt,
      ip,
      geo,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const adminToken = process.env.LOGS_ADMIN_TOKEN;
  const providedToken = request.headers.get('x-logs-token') ?? url.searchParams.get('token');
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (url.searchParams.has('list') && adminToken && providedToken === adminToken && upstashUrl && upstashToken) {
    const key = url.searchParams.get('list') === 'errors' ? 'clipjoin:errors' : 'clipjoin:logs';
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
      usage: 'POST telemetry JSON events to log errors, client IP/geo, and detailed timings.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}
