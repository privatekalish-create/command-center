export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

function parseField(field: string, min: number, max: number, normalize7To0 = false): Set<number> {
  const result = new Set<number>();
  const parts = field.split(',');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) throw new Error(`Empty cron field segment in "${field}"`);
    const [rangePart, stepStr] = trimmed.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step "${stepStr}" in "${field}"`);
    }

    let start = min;
    let end = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number);
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) {
          throw new Error(`Invalid cron range "${rangePart}"`);
        }
        start = a;
        end = b;
      } else {
        const val = Number(rangePart);
        if (!Number.isInteger(val)) {
          throw new Error(`Invalid cron value "${rangePart}"`);
        }
        start = val;
        end = val;
      }
    }

    if (start < min || end > (normalize7To0 ? 7 : max)) {
      throw new Error(`Cron value out of bounds (${min}-${max}) in "${rangePart}"`);
    }

    for (let v = start; v <= end; v += step) {
      result.add(normalize7To0 && v === 7 ? 0 : v);
    }
  }
  return result;
}

export function parseCronExpression(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields (min hour dom mon dow), got ${fields.length}: "${expr}"`);
  }
  return {
    minutes: parseField(fields[0], 0, 59),
    hours: parseField(fields[1], 0, 23),
    daysOfMonth: parseField(fields[2], 1, 31),
    months: parseField(fields[3], 1, 12),
    daysOfWeek: parseField(fields[4], 0, 6, true),
  };
}

function getDatePartsInTz(date: Date, timezone = 'UTC'): {
  minute: number;
  hour: number;
  day: number;
  month: number;
  weekday: number;
} {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      hour12: false,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    const parts = fmt.formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const hourRaw = Number(get('hour'));
    return {
      minute: Number(get('minute')),
      hour: hourRaw === 24 ? 0 : hourRaw,
      day: Number(get('day')),
      month: Number(get('month')),
      weekday: wdMap[get('weekday')] ?? date.getUTCDay(),
    };
  } catch {
    return {
      minute: date.getUTCMinutes(),
      hour: date.getUTCHours(),
      day: date.getUTCDate(),
      month: date.getUTCMonth() + 1,
      weekday: date.getUTCDay(),
    };
  }
}

export function matchesCron(expr: string | ParsedCron, date: Date, timezone = 'UTC'): boolean {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  const p = getDatePartsInTz(date, timezone);
  return (
    parsed.minutes.has(p.minute) &&
    parsed.hours.has(p.hour) &&
    parsed.daysOfMonth.has(p.day) &&
    parsed.months.has(p.month) &&
    parsed.daysOfWeek.has(p.weekday)
  );
}

export function computeNextRun(expr: string, fromDate = new Date(), timezone = 'UTC'): string {
  const parsed = parseCronExpression(expr);
  const candidate = new Date(fromDate.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  // Scan up to 1 year (527,040 minutes)
  for (let i = 0; i < 527_040; i += 1) {
    if (matchesCron(parsed, candidate, timezone)) {
      return candidate.toISOString();
    }
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }
  throw new Error(`No matching run time found within 1 year for cron "${expr}"`);
}
