import { Segmented } from './datum/index.js';
import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, memo } from 'react';
import { createPortal } from 'react-dom';
import { Skeleton } from '@mui/material';
import { Doughnut } from 'react-chartjs-2';
import { Chart as ChartJS, ArcElement, Tooltip as ChartTooltip } from 'chart.js';
import dayjs from 'dayjs';
import { useDashboardTrafficSourceSplitData } from "../features/dashboard/widgetDataHooks.js";
import TrafficSourceFunnel from './TrafficSourceFunnel.jsx';

ChartJS.register(ArcElement, ChartTooltip);

const nfPct1 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const nfCompact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const nfFull = new Intl.NumberFormat('en-IN');
const TOOLTIP_SOURCES = 15;
const EMPTY = [];

// Hover card for one bucket: its total, change, and the traffic sources in it. Rendered by React (not innerHTML):
// source names come from visitors' utm parameters.
// x / y: the cursor in viewport coordinates. Drawn on <body> (position: fixed) so the panel never clips it; flips above
// the cursor when there is no room below.
function BucketTooltip({ bucket, metric, total, showChange, x, y }) {
    const value = Number(bucket[metric] || 0);
    const prev = Number(metric === 'sessions' ? bucket.prev_sessions : bucket.prev_atc_sessions) || 0;
    const change = metric === 'sessions' ? bucket.delta : bucket.atc_delta;
    const sources = [...(bucket.sources || [])]
        .filter((s) => Number(s[metric] || 0) > 0)
        .sort((a, b) => Number(b[metric] || 0) - Number(a[metric] || 0));
    const shown = sources.slice(0, TOOLTIP_SOURCES);
    const width = 230;
    const ref = useRef(null);
    const [height, setHeight] = useState(0);
    useLayoutEffect(() => {
        if (ref.current) setHeight(ref.current.offsetHeight);
    }, [bucket, metric]);
    const left = Math.max(8, Math.min(x - width / 2, window.innerWidth - width - 8));
    const below = y + 14;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, y - 14 - height) : below;
    return createPortal(
        <div
            ref={ref}
            role="tooltip"
            style={{
                position: 'fixed', left, top, width, zIndex: 1500, pointerEvents: 'none',
                background: 'var(--dz-panel)', color: 'var(--dz-text)',
                border: '1px solid var(--dz-line)', borderRadius: 10, padding: '10px 12px',
                boxShadow: '0 8px 24px rgba(0,0,0,0.16)', fontSize: 12,
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, marginBottom: 4 }}>
                <i className="dz-sw" style={{ background: bucket.color }} />
                {bucket.label}
            </div>
            <div className="dz-num">
                {nfFull.format(value)} ({nfPct1.format(total > 0 ? (value / total) * 100 : 0)}%)
            </div>
            {showChange ? (
                <div className="dz-num dz-muted" style={{ fontSize: 11, marginTop: 2 }}>
                    vs {nfCompact.format(prev)}{' '}
                    <span style={{ fontWeight: 600, color: change > 0 ? 'var(--dz-good)' : change < 0 ? 'var(--dz-bad)' : 'inherit' }}>
                        {change > 0 ? '+' : ''}{Math.round(change || 0)}%
                    </span>
                </div>
            ) : null}
            <div style={{ borderTop: '1px solid var(--dz-line)', margin: '8px 0 6px' }} />
            <div className="dz-muted" style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 4 }}>
                Sources · {metric === 'sessions' ? 'sessions' : 'ATC sessions'}
            </div>
            {shown.length === 0 ? (
                <div className="dz-muted" style={{ fontSize: 11 }}>No sources in this period.</div>
            ) : (
                shown.map((s) => (
                    <div key={s.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11.5, lineHeight: 1.6 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                        <span className="dz-num" style={{ fontWeight: 600 }}>{nfCompact.format(Number(s[metric] || 0))}</span>
                    </div>
                ))
            )}
            {sources.length > shown.length ? (
                <div className="dz-muted" style={{ fontSize: 11, marginTop: 2 }}>+{sources.length - shown.length} more</div>
            ) : null}
        </div>,
        document.body,
    );
}

export default memo(function TrafficSourceSplit({ query, mappingRules = EMPTY, customBuckets = EMPTY }) {
    const [view, setView] = useState('split'); // 'split' or 'funnel'
    const [metric, setMetric] = useState('sessions'); // 'sessions' or 'atc_sessions'
    // The funnel's tables have no product column.
    const hasProductFilter = [query?.product_id, query?.product_type].some((v) => (Array.isArray(v) ? v.length > 0 : !!v));
    const [hover, setHover] = useState(null); // { index, x, y, width } while a slice is hovered

    const { loading, data } = useDashboardTrafficSourceSplitData({ query, mappingRules, customBuckets });

    useEffect(() => {
        if (!hover) return undefined;
        const hide = () => setHover(null);
        window.addEventListener('scroll', hide, true);
        return () => window.removeEventListener('scroll', hide, true);
    }, [hover]);

    const validData = data && !data.error && Array.isArray(data.buckets);
    // Custom buckets with no traffic in either window stay out of the chart and legend.
    const buckets = useMemo(
        () => (validData ? data.buckets.filter((b) => b.builtIn || b.sessions > 0 || b.prev_sessions > 0) : EMPTY),
        [data, validData],
    );
    const values = buckets.map((b) => Number(b[metric] || 0));
    const total = values.reduce((sum, v) => sum + v, 0);
    const empty = total === 0;

    // Changes are shown only for a finished range: today is still filling up.
    const isToday = query?.end && dayjs(query.end).isSame(dayjs(), 'day');

    const comparisonRange = useMemo(() => {
        if (data?.prev_range) return data.prev_range;
        if (!query?.start || !query?.end) return null;
        const s = dayjs(query.start);
        const e = dayjs(query.end);
        const pEnd = s.subtract(1, 'day');
        const pStart = pEnd.subtract(e.diff(s, 'day'), 'day');
        return { start: pStart.format('YYYY-MM-DD'), end: pEnd.format('YYYY-MM-DD') };
    }, [data?.prev_range, query?.start, query?.end]);

    const chartData = useMemo(() => ({
        labels: buckets.map((b) => b.label),
        datasets: [{
            data: buckets.map((b) => Number(b[metric] || 0)),
            backgroundColor: buckets.map((b) => b.color),
            borderWidth: 0,
            hoverOffset: 6,
        }],
    }), [buckets, metric]);

    const externalTooltip = useCallback(({ chart, tooltip }) => {
        if (tooltip.opacity === 0 || !tooltip.dataPoints?.length) {
            setHover((prev) => (prev ? null : prev));
            return;
        }
        const index = tooltip.dataPoints[0].dataIndex;
        const box = chart.canvas.getBoundingClientRect();
        const x = Math.round(box.left + tooltip.caretX);
        const y = Math.round(box.top + tooltip.caretY);
        setHover((prev) => (prev && prev.index === index && prev.x === x && prev.y === y ? prev : { index, x, y }));
    }, []);

    const options = useMemo(() => ({
        responsive: true,
        maintainAspectRatio: false,
        cutout: '68%',
        interaction: { mode: 'nearest', intersect: true },
        plugins: {
            legend: { display: false },
            tooltip: { enabled: false, external: externalTooltip },
        },
        animation: { animateScale: true, animateRotate: true, duration: 700, easing: 'easeInOutQuart' },
    }), [externalTooltip]);

    const compareLabel = comparisonRange && query?.start && query?.end && !isToday
        ? (() => {
            const fmt = (s0, e0) => {
                const st = dayjs(s0);
                const en = dayjs(e0);
                return st.isSame(en, 'day') ? st.format('MMM D') : `${st.format('MMM D')} - ${en.format('MMM D')}`;
            };
            return `${fmt(query.start, query.end)} vs ${fmt(comparisonRange.start, comparisonRange.end)}`;
        })()
        : null;
    const metricNoun = metric === 'sessions' ? 'sessions' : 'ATC sessions';
    const hovered = hover ? buckets[hover.index] : null;

    return (
        <section className="dz-panel" style={{ height: '100%' }}>
            <div className="dz-ph">
                <div style={{ minWidth: 0 }}>
                    <h2 className="dz-pt">Traffic split</h2>
                    <p className="dz-ps">
                        {compareLabel || 'By source group'} · {view === 'split' ? 'hover a slice for its sources' : 'sessions to orders'}
                    </p>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                    <Segmented
                        ariaLabel="Traffic view"
                        value={view}
                        onChange={(next) => { setHover(null); setView(next); }}
                        options={[
                            { value: 'split', label: 'Split' },
                            { value: 'funnel', label: 'Funnel' },
                        ]}
                    />
                    {view === 'split' ? (
                        <Segmented
                            ariaLabel="Traffic metric"
                            value={metric}
                            onChange={(next) => { setHover(null); setMetric(next); }}
                            options={[
                                { value: 'sessions', label: 'Sessions' },
                                { value: 'atc_sessions', label: 'ATC sessions' },
                            ]}
                        />
                    ) : null}
                </div>
            </div>
            <div className="dz-pb">
                {view === 'funnel' ? (
                    hasProductFilter ? (
                        <div className="dz-tbl-empty" style={{ margin: 0 }}>Funnel is not available with a product filter.</div>
                    ) : (
                        <TrafficSourceFunnel query={query} mappingRules={mappingRules} customBuckets={customBuckets} />
                    )
                ) : loading ? (
                    <Skeleton variant="rounded" width="100%" height={200} />
                ) : !validData || empty ? (
                    <div className="dz-tbl-empty" style={{ margin: 0 }}>No traffic data for this selection.</div>
                ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 20 }}>
                        <div
                            style={{ position: 'relative', width: 200, height: 200, flex: '0 0 auto', margin: '0 auto' }}
                            onMouseLeave={() => setHover(null)}
                        >
                            <Doughnut
                                data={chartData}
                                options={options}
                                aria-label={buckets.map((b, i) => `${b.label} ${nfPct1.format((values[i] / total) * 100)}%`).join(', ')}
                                role="img"
                            />
                            {/* total in the middle of the ring */}
                            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
                                <span className="dz-num" style={{ fontSize: 24, fontWeight: 650, letterSpacing: '-0.02em' }}>{nfCompact.format(total)}</span>
                                <span className="dz-muted" style={{ fontSize: 11.5 }}>{metricNoun}</span>
                            </div>
                            {hovered ? (
                                <BucketTooltip
                                    bucket={hovered}
                                    metric={metric}
                                    total={total}
                                    showChange={!isToday}
                                    x={hover.x}
                                    y={hover.y}
                                />
                            ) : null}
                        </div>
                        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                            {buckets.map((b, i) => {
                                const change = isToday ? null : metric === 'sessions' ? b.delta : b.atc_delta;
                                const share = (values[i] / total) * 100;
                                return (
                                    <div
                                        key={b.id}
                                        className="dz-num"
                                        style={{
                                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                                            padding: '8px 0', borderBottom: '1px solid var(--dz-line)', fontSize: 13,
                                            opacity: hover && hover.index !== i ? 0.5 : 1, transition: 'opacity .15s',
                                        }}
                                    >
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                            <i className="dz-sw" style={{ background: b.color }} />
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.label}</span>
                                        </span>
                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                                            {typeof change === 'number' && Math.round(change) !== 0 ? (
                                                <span style={{ fontSize: 12, fontWeight: 600, color: change > 0 ? 'var(--dz-good)' : 'var(--dz-bad)' }}>
                                                    {change > 0 ? '↑' : '↓'} {Math.abs(Math.round(change))}%
                                                </span>
                                            ) : null}
                                            <b style={{ fontWeight: 600 }}>{nfCompact.format(values[i])}</b>
                                            <span className="dz-muted" style={{ width: 46, textAlign: 'right' }}>{nfPct1.format(share)}%</span>
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </section>
    );
});
