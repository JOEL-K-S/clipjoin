export const config = {
  runtime: 'nodejs',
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

function firstIp(headerVal: string | null): string | null {
  if (!headerVal) return null;
  const first = headerVal.split(',')[0]?.trim();
  return first || null;
}

function safeStr(val: unknown, maxLen = 400): string | null {
  if (typeof val !== 'string') return null;
  return val.length > maxLen ? `${val.slice(0, maxLen)}…` : val;
}

export async function POST(request: Request): Promise<Response> {
  const receivedAt = new Date().toISOString();
  const requestStart = Date.now();

  const forwardedFor = request.headers.get('x-forwarded-for');
  const realIp = request.headers.get('x-real-ip');
  const vercelForwarded = request.headers.get('x-vercel-forwarded-for');
  const ip = firstIp(forwardedFor) ?? firstIp(vercelForwarded) ?? realIp ?? 'unknown';

  const geo = {
    country: request.headers.get('x-vercel-ip-country') ?? null,
    region: request.headers.get('x-vercel-ip-country-region') ?? null,
    city: request.headers.get('x-vercel-ip-city') ?? null,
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

export async function GET(): Promise<Response> {
  return Response.json(
    {
      ok: true,
      service: 'clipjoin-telemetry',
      usage: 'POST telemetry JSON events to log errors, client IP/geo, and detailed timings.',
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}
