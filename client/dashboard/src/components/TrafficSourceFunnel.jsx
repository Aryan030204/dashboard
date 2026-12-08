import { Skeleton } from '@mui/material';
import ChangeBadge from './ChangeBadge.jsx';
import { percentChange } from '../lib/percentChange.js';
import { useDashboardTrafficSourceFunnelData } from '../features/dashboard/widgetDataHooks.js';

const nfFull = new Intl.NumberFormat('en-IN');
const rate = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);
const formatRate = (value) => (value === null ? '–' : `${value.toFixed(2)}%`);

function FunnelRow({ label, color, row, strong = false }) {
    const atcRate = rate(row.atc_sessions, row.sessions);
    const cvr = rate(row.orders, row.sessions);
    const weight = { fontWeight: strong ? 700 : 600 };
    return (
        <tr>
            <td>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, ...(strong ? weight : null) }}>
                    {color ? <i className="dz-sw" style={{ background: color }} /> : null}
                    {label}
                </span>
            </td>
            <td className="is-r">
                <b style={weight}>{nfFull.format(row.sessions)}</b>
                <ChangeBadge value={percentChange(row.sessions, row.prev_sessions)} />
            </td>
            <td className="is-r">
                <b style={weight}>{nfFull.format(row.atc_sessions)}</b>
                <span className="dz-muted" style={{ marginLeft: 6, fontSize: 11.5 }}>{formatRate(atcRate)}</span>
                <ChangeBadge value={percentChange(row.atc_sessions, row.prev_atc_sessions)} />
            </td>
            <td className="is-r">
                <b style={weight}>{nfFull.format(row.orders)}</b>
                <ChangeBadge value={percentChange(row.orders, row.prev_orders)} />
            </td>
            <td className="is-r">
                <b style={weight}>{formatRate(cvr)}</b>
                <ChangeBadge value={cvr === null ? null : percentChange(cvr, rate(row.prev_orders, row.prev_sessions))} />
            </td>
        </tr>
    );
}

const COUNT_KEYS = ['sessions', 'atc_sessions', 'orders', 'prev_sessions', 'prev_atc_sessions', 'prev_orders'];

export default function TrafficSourceFunnel({ query, mappingRules, customBuckets }) {
    const { loading, data } = useDashboardTrafficSourceFunnelData({ query, mappingRules, customBuckets });

    if (loading) return <Skeleton variant="rounded" width="100%" height={200} />;

    // Custom buckets with no traffic or orders in either window stay out, as in the split.
    const buckets = (data && !data.error ? data.buckets : []).filter(
        (b) => b.builtIn || COUNT_KEYS.some((key) => b[key] > 0),
    );
    const total = Object.fromEntries(COUNT_KEYS.map((key) => [key, buckets.reduce((sum, b) => sum + b[key], 0)]));

    if (!data || data.error) return <div className="dz-tbl-empty" style={{ margin: 0 }}>Could not load the funnel.</div>;
    if (!total.sessions && !total.orders) {
        return <div className="dz-tbl-empty" style={{ margin: 0 }}>No traffic data for this selection.</div>;
    }

    return (
        <div style={{ overflowX: 'auto' }}>
            <table className="dz-tbl dz-num" style={{ width: '100%', minWidth: 520 }}>
                <thead>
                    <tr>
                        <th>Source group</th>
                        <th className="is-r">Sessions</th>
                        <th className="is-r">ATC sessions</th>
                        <th className="is-r">Orders</th>
                        <th className="is-r">CVR</th>
                    </tr>
                </thead>
                <tbody>
                    {buckets.map((b) => (
                        <FunnelRow key={b.id} label={b.label} color={b.color} row={b} />
                    ))}
                    <FunnelRow label="Total" row={total} strong />
                </tbody>
            </table>
        </div>
    );
}
