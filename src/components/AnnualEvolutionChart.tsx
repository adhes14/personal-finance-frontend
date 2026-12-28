import { useMemo, useState } from 'react';
import type { MonthlyEvolutionPoint } from '../domain/dashboard';
import { formatAmount } from '../domain/decimal';

type SeriesFilter = 'both' | 'income' | 'expense';

interface AnnualEvolutionChartProps {
  data: MonthlyEvolutionPoint[];
  baseCurrency: string;
  year: number;
  highlightedMonths?: number[];
}

export function AnnualEvolutionChart({
  data,
  baseCurrency,
  year,
  highlightedMonths = [],
}: AnnualEvolutionChartProps) {
  const [seriesFilter, setSeriesFilter] = useState<SeriesFilter>('both');
  const [hoveredMonth, setHoveredMonth] = useState<number | null>(null);

  const highlightSet = useMemo(() => new Set(highlightedMonths), [highlightedMonths]);

  const maxValue = useMemo(() => {
    let max = 0;
    for (const p of data) {
      if (seriesFilter !== 'expense') {
        max = Math.max(max, p.plannedIncome, p.actualIncome);
      }
      if (seriesFilter !== 'income') {
        max = Math.max(max, p.plannedExpense, p.actualExpense);
      }
    }
    if (max <= 0) return 100;
    // Nice ceiling with ~12% headroom
    return max * 1.12;
  }, [data, seriesFilter]);

  const chartWidth = 860;
  const chartHeight = 250;
  const padLeft = 64;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 34;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const groupW = plotW / 12;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const activePoint = hoveredMonth !== null ? data.find((p) => p.month === hoveredMonth) : null;

  const hasAnyData = data.some(
    (p) =>
      p.plannedIncome > 0 || p.actualIncome > 0 || p.plannedExpense > 0 || p.actualExpense > 0,
  );

  function formatCompact(val: number): string {
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
    if (val >= 1_000) return `${(val / 1_000).toFixed(val >= 10_000 ? 0 : 1)}k`;
    return `${Math.round(val)}`;
  }

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Annual Evolution ({year})
          </h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Month-by-month Planned vs. Actual comparison in {baseCurrency}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/70 p-1 text-xs">
          {(
            [
              ['both', 'Income & Expenses'],
              ['income', 'Income'],
              ['expense', 'Expenses'],
            ] as Array<[SeriesFilter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setSeriesFilter(value)}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                seriesFilter === value
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-inset ring-emerald-500/40'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="mb-3 flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
        {seriesFilter !== 'expense' && (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/30 ring-1 ring-emerald-400/50" />
              Planned Income
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
              Actual Income
            </span>
          </>
        )}
        {seriesFilter !== 'income' && (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-rose-500/30 ring-1 ring-rose-400/50" />
              Planned Expense
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" />
              Actual Expense
            </span>
          </>
        )}
      </div>

      {!hasAnyData ? (
        <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
          Add annual plans or log transactions in {year} to populate the 12-month chart.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <svg
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="h-auto w-full min-w-[600px]"
              role="img"
              aria-label={`Annual evolution chart comparing planned and actual income and expenses for ${year}`}
            >
              {/* Horizontal gridlines */}
              {yTicks.map((t) => {
                const y = padTop + plotH * (1 - t);
                const val = maxValue * t;
                return (
                  <g key={t}>
                    <line
                      x1={padLeft}
                      x2={chartWidth - padRight}
                      y1={y}
                      y2={y}
                      stroke="rgb(51 65 85 / 0.45)"
                      strokeDasharray={t === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 4}
                      textAnchor="end"
                      className="fill-slate-500 font-mono text-[10px]"
                    >
                      {formatCompact(val)}
                    </text>
                  </g>
                );
              })}

              {/* Bars */}
              {data.map((point, idx) => {
                const groupX = padLeft + idx * groupW;
                const isHighlighted = highlightSet.has(point.month);
                const isHovered = hoveredMonth === point.month;

                const bars: Array<{
                  key: string;
                  value: number;
                  className: string;
                }> = [];

                if (seriesFilter !== 'expense') {
                  bars.push({
                    key: 'pi',
                    value: point.plannedIncome,
                    className: 'fill-emerald-500/30 stroke-emerald-400/60',
                  });
                  bars.push({
                    key: 'ai',
                    value: point.actualIncome,
                    className: 'fill-emerald-400',
                  });
                }
                if (seriesFilter !== 'income') {
                  bars.push({
                    key: 'pe',
                    value: point.plannedExpense,
                    className: 'fill-rose-500/30 stroke-rose-400/60',
                  });
                  bars.push({
                    key: 'ae',
                    value: point.actualExpense,
                    className: 'fill-rose-400',
                  });
                }

                const innerW = groupW - 14;
                const gap = 2;
                const barW = Math.max(4, (innerW - gap * (bars.length - 1)) / bars.length);
                const startX = groupX + 7;

                return (
                  <g
                    key={point.month}
                    tabIndex={0}
                    role="button"
                    aria-label={`${point.label} ${year}: Income actual ${formatAmount(
                      point.actualIncome,
                      2,
                      baseCurrency,
                    )} vs planned ${formatAmount(point.plannedIncome, 2, baseCurrency)}; Expense actual ${formatAmount(
                      point.actualExpense,
                      2,
                      baseCurrency,
                    )} vs planned ${formatAmount(point.plannedExpense, 2, baseCurrency)}`}
                    onMouseEnter={() => setHoveredMonth(point.month)}
                    onMouseLeave={() => setHoveredMonth(null)}
                    onFocus={() => setHoveredMonth(point.month)}
                    onBlur={() => setHoveredMonth(null)}
                    className="cursor-pointer outline-none"
                  >
                    <rect
                      x={groupX + 2}
                      y={padTop - 4}
                      width={groupW - 4}
                      height={plotH + 8}
                      rx={6}
                      className={
                        isHovered
                          ? 'fill-slate-800/70'
                          : isHighlighted
                            ? 'fill-emerald-500/5'
                            : 'fill-transparent'
                      }
                    />
                    {bars.map((bar, bIdx) => {
                      const h = Math.max(
                        bar.value > 0 ? 2 : 0,
                        (Math.max(0, bar.value) / maxValue) * plotH,
                      );
                      const y = padTop + plotH - h;
                      const x = startX + bIdx * (barW + gap);
                      return (
                        <rect
                          key={bar.key}
                          x={x}
                          y={y}
                          width={barW}
                          height={h}
                          rx={2}
                          strokeWidth={bar.key.startsWith('p') ? 0.8 : 0}
                          className={bar.className}
                        />
                      );
                    })}
                    <text
                      x={groupX + groupW / 2}
                      y={chartHeight - 10}
                      textAnchor="middle"
                      className={`text-[11px] font-medium ${
                        isHovered || isHighlighted ? 'fill-slate-100' : 'fill-slate-400'
                      }`}
                    >
                      {point.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Interactive detail readout */}
          <div className="flex min-h-[38px] flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-950/60 px-3.5 py-2 text-xs">
            {activePoint ? (
              <>
                <span className="font-semibold text-slate-100">
                  {activePoint.label} {year}
                </span>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
                  <span className="text-emerald-300">
                    Inc: {formatAmount(activePoint.actualIncome, 2, baseCurrency)} /{' '}
                    <span className="text-slate-400">
                      {formatAmount(activePoint.plannedIncome, 2)}
                    </span>
                  </span>
                  <span className="text-rose-300">
                    Exp: {formatAmount(activePoint.actualExpense, 2, baseCurrency)} /{' '}
                    <span className="text-slate-400">
                      {formatAmount(activePoint.plannedExpense, 2)}
                    </span>
                  </span>
                  <span
                    className={
                      activePoint.actualNet >= 0 ? 'text-sky-300' : 'text-amber-300'
                    }
                  >
                    Net: {formatAmount(activePoint.actualNet, 2, baseCurrency)}
                  </span>
                </div>
              </>
            ) : (
              <span className="text-slate-500">
                Hover or focus any month bar to inspect Planned vs. Actual values.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
