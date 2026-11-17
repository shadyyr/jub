"use client";

import { useEffect, useRef, useState } from "react";
import { num, parseYmd, shortDate } from "@/lib/format";

export type ChartPoint = { date: string; weight: number; reps: number; day: string };

const H = 190;
const PAD = { top: 12, right: 14, bottom: 26, left: 40 };

/** Single-series line: the heaviest set of each session over time. */
export function WeightChart({ points, label }: { points: ChartPoint[]; label: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const times = points.map((p) => parseYmd(p.date).getTime());
  const t0 = times[0];
  const t1 = times[times.length - 1];
  const lo = Math.min(...points.map((p) => p.weight));
  const hi = Math.max(...points.map((p) => p.weight));
  // Pad the range so a flat run is not drawn on the frame.
  const span = hi - lo || Math.max(10, hi * 0.1);
  const y0 = Math.max(0, lo - span * 0.25);
  const y1 = hi + span * 0.25;

  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + (t1 === t0 ? innerW / 2 : ((t - t0) / (t1 - t0)) * innerW);
  const y = (w: number) => PAD.top + (1 - (w - y0) / (y1 - y0)) * innerH;
  const ticks = [y0, (y0 + y1) / 2, y1];
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(times[i]).toFixed(1)},${y(p.weight).toFixed(1)}`).join("");

  function nearest(clientX: number) {
    const rect = wrap.current!.getBoundingClientRect();
    const px = clientX - rect.left;
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i;
    }
    setHover(best);
  }

  const h = hover != null ? points[hover] : null;

  return (
    <figure className="m-0">
      <figcaption className="mb-2 text-sm font-medium text-ink-2">{label}</figcaption>
      <div
        ref={wrap}
        className="relative touch-pan-y"
        style={{ height: H }}
        onPointerMove={(e) => nearest(e.clientX)}
        onPointerDown={(e) => nearest(e.clientX)}
        onPointerLeave={() => setHover(null)}
      >
        {width > 0 ? (
          <svg width={width} height={H} role="img" aria-label={`${label}. ${points.length} sessions, from ${num(points[0].weight, 2)} to ${num(points[points.length - 1].weight, 2)} pounds.`}>
            {ticks.map((t, i) => (
              <g key={i}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} />
                <text x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize={11} fill="var(--ink-2)" className="num">
                  {Math.round(t)}
                </text>
              </g>
            ))}
            <text x={PAD.left} y={H - 6} fontSize={11} fill="var(--ink-2)">
              {shortDate(points[0].date)}
            </text>
            {points.length > 1 ? (
              <text x={width - PAD.right} y={H - 6} textAnchor="end" fontSize={11} fill="var(--ink-2)">
                {shortDate(points[points.length - 1].date)}
              </text>
            ) : null}
            {h ? (
              <line x1={x(times[hover!])} x2={x(times[hover!])} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--line-strong)" strokeWidth={1} />
            ) : null}
            <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {points.map((p, i) => (
              <circle
                key={i}
                cx={x(times[i])}
                cy={y(p.weight)}
                r={hover === i ? 5.5 : points.length > 24 ? 0 : 4}
                fill="var(--accent)"
                stroke="var(--surface)"
                strokeWidth={2}
              />
            ))}
          </svg>
        ) : null}
        {h ? (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm whitespace-nowrap shadow-[0_4px_14px_rgb(0_0_0/0.14)]"
            style={{
              left: Math.min(Math.max(x(times[hover!]), 70), Math.max(70, width - 70)),
              transform: "translateX(-50%)",
            }}
          >
            <span className="num font-semibold">
              {num(h.weight, 2)} lb × {h.reps}
            </span>
            <span className="block text-xs text-ink-2">
              {h.day} · {shortDate(h.date)}
            </span>
          </div>
        ) : null}
      </div>
    </figure>
  );
}
