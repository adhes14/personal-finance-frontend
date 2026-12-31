import { getIntlLocale, t } from '../i18n';
import type { ExchangeRate } from '../types/domain';

export interface DecimalValidationOptions {
  allowNegative?: boolean;
  allowZero?: boolean;
}

export function clampPrecision(precision: number): number {
  if (!Number.isFinite(precision)) return 2;
  return Math.max(0, Math.min(8, Math.trunc(precision)));
}

/**
 * Validates a decimal string against sign, zero, and fractional digit constraints (0-8).
 * Returns an error message string if invalid, or null if valid.
 */
export function validateDecimalInput(
  raw: string,
  maxDecimals: number,
  options: DecimalValidationOptions = {},
): string | null {
  const { allowNegative = true, allowZero = true } = options;
  const rawTrimmed = raw.trim();
  if (!rawTrimmed) {
    return t('validation.invalidNumber');
  }

  if (rawTrimmed.includes(',')) {
    const validThousandsWithDot = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(rawTrimmed);
    if (!rawTrimmed.includes('.') || !validThousandsWithDot) {
      return t('validation.useDotForDecimals');
    }
  }

  const trimmed = rawTrimmed.replace(/,/g, '');

  const pattern = allowNegative ? /^-?\d+(?:\.\d+)?$/ : /^\d+(?:\.\d+)?$/;
  if (!pattern.test(trimmed)) {
    return allowNegative
      ? t('validation.digitsOptionalDecimal')
      : t('validation.nonNegativeNumber');
  }

  const maxDec = clampPrecision(maxDecimals);
  const parts = trimmed.split('.');
  const significantFrac = parts[1] ? parts[1].replace(/0+$/, '') : '';
  if (significantFrac.length > maxDec) {
    return maxDec === 0
      ? t('validation.wholeNumbersOnly')
      : t(maxDec === 1 ? 'validation.maxDecimalsOne' : 'validation.maxDecimalsMany', { max: maxDec });
  }

  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) {
    return t('validation.outOfRange');
  }
  if (!allowZero && numeric === 0) {
    return t('validation.mustBePositive');
  }
  if (!allowNegative && numeric < 0) {
    return t('validation.cannotBeNegative');
  }

  return null;
}

/**
 * Normalizes a validated decimal string to an exact fixed-scale string without
 * scientific notation, preserving precision up to 8 decimal places.
 */
export function normalizeDecimalString(raw: string, precision: number): string {
  const maxDec = clampPrecision(precision);
  const cleaned = raw.trim().replace(/,/g, '');
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) {
    return (0).toFixed(maxDec);
  }
  const normalized = Object.is(numeric, -0) ? 0 : numeric;
  return normalized.toFixed(maxDec);
}

/**
 * Formats a decimal value for editing inside an <input>, stripping insignificant
 * trailing fractional zeros (e.g. "5.00000000" -> "5", "5.50000000" -> "5.5",
 * "0.00150000" -> "0.0015") without silently rounding significant digits.
 */
export function formatDecimalForInput(
  raw: string | number | null | undefined,
  maxPrecision?: number,
): string {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw).trim().replace(/,/g, '');
  if (!cleaned) return '';

  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const isNegative = cleaned.startsWith('-');
    const unsigned = isNegative ? cleaned.slice(1) : cleaned;
    const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
    const intPart = intPartRaw.replace(/^0+(?=\d)/, '') || '0';
    const fracPart = fracPartRaw.replace(/0+$/, '');
    if (intPart === '0' && fracPart === '') return '0';
    const body = fracPart ? `${intPart}.${fracPart}` : intPart;
    return isNegative ? `-${body}` : body;
  }

  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return cleaned;
  if (numeric === 0 || Object.is(numeric, -0)) return '0';

  const maxDec = clampPrecision(maxPrecision ?? 8);
  return numeric.toFixed(maxDec).replace(/(\.\d*?[1-9])0+$/u, '$1').replace(/\.0+$/u, '');
}

/**
 * Formats a numeric string or number with grouping separators and exact precision
 * using the active UI locale.
 */
export function formatAmount(value: string | number, precision: number, unit?: string): string {
  const maxDec = clampPrecision(precision);
  const numeric = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  const safe = Number.isFinite(numeric) ? (Object.is(numeric, -0) ? 0 : numeric) : 0;

  const formatted = new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: maxDec,
    maximumFractionDigits: maxDec,
  }).format(safe);

  return unit ? `${formatted} ${unit.toUpperCase()}` : formatted;
}

export function formatRatePreview(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '—';
  const maxFrac = rate >= 100 ? 4 : rate >= 1 ? 6 : 8;
  return new Intl.NumberFormat(getIntlLocale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFrac,
  }).format(rate);
}

export interface ExchangeRateResolution {
  rate: number | null;
  source: 'identity' | 'direct' | 'inverse' | 'indirect' | 'missing';
  record?: ExchangeRate;
  path?: string[];
  records?: ExchangeRate[];
}

export interface ResolveExchangeRateOptions {
  maxHops?: number;
}

const DEFAULT_MAX_RATE_HOPS = 4;

interface DirectedEdge {
  from: string;
  to: string;
  rate: number;
  isInverse: boolean;
  record: ExchangeRate;
  effectiveMs: number;
  updatedMs: number;
}

interface PathCandidate {
  node: string;
  rate: number;
  path: string[];
  records: ExchangeRate[];
  minEffectiveMs: number;
  minUpdatedMs: number;
  inverseCount: number;
}

function compareDirectedEdgeFreshness(a: DirectedEdge, b: DirectedEdge): number {
  if (b.effectiveMs !== a.effectiveMs) return b.effectiveMs - a.effectiveMs;
  if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
  if (a.isInverse !== b.isInverse) return a.isInverse ? 1 : -1;
  return 0;
}

function comparePathCandidates(a: PathCandidate, b: PathCandidate): number {
  if (b.minEffectiveMs !== a.minEffectiveMs) return b.minEffectiveMs - a.minEffectiveMs;
  if (b.minUpdatedMs !== a.minUpdatedMs) return b.minUpdatedMs - a.minUpdatedMs;
  if (a.inverseCount !== b.inverseCount) return a.inverseCount - b.inverseCount;
  const keyA = a.path.join('->');
  const keyB = b.path.join('->');
  if (keyA < keyB) return -1;
  if (keyA > keyB) return 1;
  return 0;
}

function directedKey(from: string, to: string): string {
  return `${from}\0${to}`;
}

/**
 * Resolves the latest manual exchange rate from `fromUnit` to `toUnit`.
 * Priority:
 * 1. identity (`from === to`)
 * 2. 1-hop direct or inverse (latest by effective_date, updated_at, direct over inverse)
 * 3. Shortest indirect path (BFS up to `maxHops`, default 4), tie-broken by freshest
 *    oldest leg (`min(effective_date)`), `min(updated_at)`, fewest inversions, and path order.
 */
export function resolveExchangeRate(
  fromUnit: string,
  toUnit: string,
  rates: ExchangeRate[],
  options: ResolveExchangeRateOptions = {},
): ExchangeRateResolution {
  const from = fromUnit.trim().toUpperCase();
  const to = toUnit.trim().toUpperCase();

  if (!from || !to) {
    return { rate: null, source: 'missing' };
  }
  if (from === to) {
    return { rate: 1, source: 'identity', path: [from] };
  }

  const maxHops = Math.max(1, Math.trunc(options.maxHops ?? DEFAULT_MAX_RATE_HOPS));

  // Keep the latest valid direct record per oriented pair (A -> B).
  const latestDirect = new Map<string, DirectedEdge>();
  const neighbors = new Map<string, Set<string>>();

  const addNeighbor = (u: string, v: string) => {
    let set = neighbors.get(u);
    if (!set) {
      set = new Set<string>();
      neighbors.set(u, set);
    }
    set.add(v);
  };

  for (const r of rates) {
    if (r.deleted_at !== null) continue;
    const rf = r.from_unit.trim().toUpperCase();
    const rt = r.to_unit.trim().toUpperCase();
    if (!rf || !rt || rf === rt) continue;

    const value = Number(r.rate);
    if (!Number.isFinite(value) || value <= 0) continue;

    const effectiveMs = Date.parse(r.effective_date) || 0;
    const updatedMs = Date.parse(r.updated_at) || 0;

    const edge: DirectedEdge = {
      from: rf,
      to: rt,
      rate: value,
      isInverse: false,
      record: r,
      effectiveMs,
      updatedMs,
    };

    const key = directedKey(rf, rt);
    const existing = latestDirect.get(key);
    if (!existing || compareDirectedEdgeFreshness(edge, existing) < 0) {
      latestDirect.set(key, edge);
    }

    addNeighbor(rf, rt);
    addNeighbor(rt, rf);
  }

  const pickBestDirectedEdge = (u: string, v: string): DirectedEdge | null => {
    const forward = latestDirect.get(directedKey(u, v));
    const backward = latestDirect.get(directedKey(v, u));
    if (!forward && !backward) return null;

    let best: DirectedEdge | null = forward ?? null;
    if (backward) {
      const invRate = 1 / backward.rate;
      if (Number.isFinite(invRate) && invRate > 0) {
        const invEdge: DirectedEdge = {
          from: u,
          to: v,
          rate: invRate,
          isInverse: true,
          record: backward.record,
          effectiveMs: backward.effectiveMs,
          updatedMs: backward.updatedMs,
        };
        if (!best || compareDirectedEdgeFreshness(invEdge, best) < 0) {
          best = invEdge;
        }
      }
    }
    return best;
  };

  // Fast path: 1-hop direct or inverse always wins over indirect routes.
  const oneHop = pickBestDirectedEdge(from, to);
  if (oneHop) {
    return {
      rate: oneHop.rate,
      source: oneHop.isInverse ? 'inverse' : 'direct',
      record: oneHop.record,
      path: [from, to],
      records: [oneHop.record],
    };
  }

  if (maxHops < 2 || !neighbors.has(from) || !neighbors.has(to)) {
    return { rate: null, source: 'missing' };
  }

  // BFS by depth over simple paths to find all shortest paths (minimum hops).
  const minDepth = new Map<string, number>([[from, 0]]);
  let frontier: PathCandidate[] = [
    {
      node: from,
      rate: 1,
      path: [from],
      records: [],
      minEffectiveMs: Number.POSITIVE_INFINITY,
      minUpdatedMs: Number.POSITIVE_INFINITY,
      inverseCount: 0,
    },
  ];

  for (let depth = 1; depth <= maxHops && frontier.length > 0; depth++) {
    const nextFrontier: PathCandidate[] = [];
    const targetCandidates: PathCandidate[] = [];
    const discoveredAtThisDepth = new Set<string>();

    for (const current of frontier) {
      const adj = neighbors.get(current.node);
      if (!adj) continue;

      for (const nextNode of adj) {
        if (current.path.includes(nextNode)) continue;
        const knownDepth = minDepth.get(nextNode);
        if (knownDepth !== undefined && knownDepth < depth) continue;

        const edge = pickBestDirectedEdge(current.node, nextNode);
        if (!edge) continue;

        const nextRate = current.rate * edge.rate;
        if (!Number.isFinite(nextRate) || nextRate <= 0) continue;

        const candidate: PathCandidate = {
          node: nextNode,
          rate: nextRate,
          path: [...current.path, nextNode],
          records: [...current.records, edge.record],
          minEffectiveMs: Math.min(current.minEffectiveMs, edge.effectiveMs),
          minUpdatedMs: Math.min(current.minUpdatedMs, edge.updatedMs),
          inverseCount: current.inverseCount + (edge.isInverse ? 1 : 0),
        };

        if (nextNode === to) {
          targetCandidates.push(candidate);
        } else if (depth < maxHops) {
          discoveredAtThisDepth.add(nextNode);
          nextFrontier.push(candidate);
        }
      }
    }

    if (targetCandidates.length > 0) {
      targetCandidates.sort(comparePathCandidates);
      const best = targetCandidates[0];
      return {
        rate: best.rate,
        source: 'indirect',
        path: best.path,
        records: best.records,
      };
    }

    for (const node of discoveredAtThisDepth) {
      if (!minDepth.has(node)) {
        minDepth.set(node, depth);
      }
    }
    frontier = nextFrontier;
  }

  return { rate: null, source: 'missing' };
}

export interface BaseConversionResult {
  converted: number | null;
  rateUsed: number | null;
  source: ExchangeRateResolution['source'];
  missingRate: boolean;
}

export function convertToBaseCurrency(
  amount: string | number,
  fromUnit: string,
  baseCurrency: string,
  rates: ExchangeRate[],
): BaseConversionResult {
  const num = typeof amount === 'number' ? amount : Number(String(amount).replace(/,/g, ''));
  const resolved = resolveExchangeRate(fromUnit, baseCurrency, rates);

  if (resolved.rate === null || !Number.isFinite(num)) {
    return {
      converted: null,
      rateUsed: resolved.rate,
      source: resolved.source,
      missingRate: resolved.rate === null,
    };
  }

  return {
    converted: num * resolved.rate,
    rateUsed: resolved.rate,
    source: resolved.source,
    missingRate: false,
  };
}
