import { useMemo, useState } from "react";
import { Skeleton } from "@mui/material";
import { ArrowDownRight, ArrowUpRight, Check, Crown, TrendingUp } from "lucide-react";
import { Card, DeltaChip, ProductImage, VerdictPill } from "./AdsBits.jsx";
import { deltaOf, productSignals, productVerdict } from "../adsModel.js";

const SIGNAL_META = {
  leader: { label: "Revenue leader", tone: "warn", Icon: Crown },
  star: { label: "Best ROAS", tone: "good", Icon: Check },
  profit: { label: "Profit driver", tone: "good", Icon: ArrowUpRight },
  bleeder: { label: "Biggest bleeder", tone: "bad", Icon: ArrowDownRight },
  rising: { label: "Rising fastest", tone: "info", Icon: TrendingUp },
};

const FILTERS = [
  { id: "all", label: "All products" },
  { id: "top", label: "Top performers" },
  { id: "bleeding", label: "Bleeding" },
  { id: "organic", label: "No direct spend" },
];

const PAGE = 8;

function toFraction(percent) {
  return percent === null || percent === undefined || !Number.isFinite(Number(percent)) ? null : Number(percent) / 100;
}

function x2(value) {
  return value === null || value === undefined ? "–" : `${value.toFixed(2)}×`;
}

function signalText(kind, product, money) {
  const roas = x2(product.roas);
  const salesDelta = deltaOf(product.change?.sales, 1);
  switch (kind) {
    case "leader":
      return { value: money(product.sales), sub: `${roas} ROAS${salesDelta ? `, ${salesDelta.text} vs last period` : ""}` };
    case "star":
      return { value: roas, sub: `On ${money(product.spend)} of spend. Room to scale` };
    case "profit":
      return {
        value: money(product.netProfit),
        sub:
          product.sales > 0
            ? `${Math.round((product.netProfit / product.sales) * 100)}% of its sales kept after ads`
            : "After product cost and ads",
      };
    case "bleeder":
      return {
        value: product.netProfit !== null && product.netProfit < 0 ? `−${money(-product.netProfit)}` : roas,
        sub: `${money(product.spend)} spent at ${roas} ROAS`,
      };
    case "rising":
      return {
        value: `${deltaOf(product.change?.units, 1)?.text || ""} units`,
        sub: `${(product.units || 0).toLocaleString("en-IN")} sold, ${roas} ROAS`,
      };
    default:
      return { value: "", sub: "" };
  }
}

function customersText(product) {
  if (product.customers === null || product.customers === undefined) return "–";
  const fresh = product.newCustomers || 0;
  const returning = product.returningCustomers || 0;
  return `${fresh.toLocaleString("en-IN")} new, ${returning.toLocaleString("en-IN")} returning`;
}

export default function AdsProducts({ data, loading, reference, money }) {
  const [filter, setFilter] = useState("all");
  const [showAll, setShowAll] = useState(false);

  // The API sends changes as percentages; the model works in fractions.
  const products = useMemo(
    () =>
      (data?.products || []).map((product) => ({
        ...product,
        change: {
          roas: toFraction(product.change?.roas),
          units: toFraction(product.change?.units),
          sales: toFraction(product.change?.sales),
        },
        verdict: productVerdict(product, reference),
      })),
    [data, reference],
  );
  const named = products.filter((p) => !p.unattributed);
  const unattributed = products.find((p) => p.unattributed);
  const signals = useMemo(() => productSignals(named, reference), [named, reference]);
  const counts = {
    all: named.length,
    top: named.filter((p) => p.verdict === "scale" || p.verdict === "keep").length,
    bleeding: named.filter((p) => p.verdict === "bleeding").length,
    organic: named.filter((p) => p.verdict === "organic").length,
  };
  const bleedTotal = named
    .filter((p) => p.netProfit !== null && p.netProfit < 0)
    .reduce((acc, p) => acc + -p.netProfit, 0);

  const list = useMemo(() => {
    const filtered = named.filter((p) => {
      if (filter === "top") return p.verdict === "scale" || p.verdict === "keep";
      if (filter === "bleeding") return p.verdict === "bleeding";
      if (filter === "organic") return p.verdict === "organic";
      return true;
    });
    const score = {
      top: (p) => p.netProfit ?? p.sales ?? 0,
      bleeding: (p) => -(p.netProfit ?? -p.spend),
      organic: (p) => p.sales ?? 0,
    }[filter] || ((p) => (p.sales || 0) + (p.spend || 0) * 0.001);
    return filtered.sort((a, b) => score(b) - score(a));
  }, [named, filter]);
  const visible = showAll ? list : list.slice(0, PAGE);
  const maxSales = Math.max(1, ...named.map((p) => p.sales || 0));
  const noSalesColumns = data && data.hasProductSales === false;

  return (
    <Card flush aria-labelledby="ads-products-title" id="ads-products">
      <div className="ads-card-head">
        <div>
          <h2 className="ads-h2" id="ads-products-title">
            Products from ads
          </h2>
          <p className="ads-sub">
            What your ads are selling and what is costing you. Sales are Shopify orders from ad traffic (UTM source); net
            profit is after product cost and ad spend.
          </p>
        </div>
        {bleedTotal > 0 ? <span className="ads-pill bad">{money(bleedTotal)} lost on bleeding products</span> : null}
      </div>

      {loading && !products.length ? (
        <div style={{ padding: "0 20px 20px" }}>
          <Skeleton variant="rounded" height={220} />
        </div>
      ) : !named.length ? (
        <div className="ads-empty">No product-level ad spend or sales in this range.</div>
      ) : (
        <>
          {signals.length ? (
            <div className="ads-signals">
              {signals.map(({ kind, product }) => {
                const meta = SIGNAL_META[kind];
                const text = signalText(kind, product, money);
                return (
                  <div className="ads-sig" key={kind}>
                    <ProductImage src={product.imageUrl} />
                    <div style={{ minWidth: 0 }}>
                      <span className={`ads-sig-kind ${meta.tone}`}>
                        <meta.Icon size={12} aria-hidden="true" />
                        {meta.label}
                      </span>
                      <div className="ads-sig-name" title={product.title}>
                        {product.title}
                      </div>
                      <div className="ads-sig-val">{text.value}</div>
                      <div className="ads-sig-sub">{text.sub}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="ads-subhead">
            <h3 className="ads-h3">Product-level ads</h3>
            <div className="ads-chips" role="group" aria-label="Filter products">
              {FILTERS.filter((f) => f.id === "all" || counts[f.id] > 0 || filter === f.id).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="ads-cbtn"
                  aria-pressed={filter === f.id}
                  onClick={() => {
                    setFilter(f.id);
                    setShowAll(false);
                  }}
                >
                  {f.label}
                  <span className="cnt">{counts[f.id]}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="ads-scrollx">
            <div className="ads-pr-row h">
              <span>Product</span>
              <span>Sales from ads</span>
              <span className="ads-r">Ad spend</span>
              <span className="ads-r">ROAS</span>
              <span className="ads-r">Net profit</span>
              <span className="ads-r">Units</span>
              <span>Customers</span>
              <span>Datum&apos;s call</span>
            </div>
            {visible.map((p) => (
              <div className="ads-pr-row" key={p.productId}>
                <div className="ads-p-name">
                  <ProductImage src={p.imageUrl} small />
                  <div style={{ minWidth: 0 }}>
                    <div className="ads-nm2" title={p.title}>
                      {p.productUrl ? (
                        <a href={p.productUrl} target="_blank" rel="noreferrer">
                          {p.title}
                        </a>
                      ) : (
                        p.title
                      )}
                    </div>
                    <div className="ads-mt">{p.productType || p.path || ""}</div>
                  </div>
                </div>
                <div className="ads-mini" style={{ gridTemplateColumns: "minmax(0, 1fr) 64px" }}>
                  <div className="ads-mtrack">
                    <div className="ads-mfill sales" style={{ width: `${((p.sales || 0) / maxSales) * 100}%` }} />
                  </div>
                  <span>{money(p.sales)}</span>
                </div>
                <div className="ads-c-num">{p.spend > 0 ? money(p.spend) : "–"}</div>
                <div className="ads-c-num">
                  <span>{x2(p.roas)}</span>
                  <DeltaChip size="xs" delta={deltaOf(p.change.roas, 1)} />
                </div>
                <div className="ads-c-num">
                  <span className={`ads-dv ${p.netProfit === null ? "" : p.netProfit < 0 ? "bad" : "good"}`}>
                    {p.netProfit === null ? "–" : `${p.netProfit < 0 ? "−" : ""}${money(Math.abs(p.netProfit))}`}
                  </span>
                  {p.grossProfit !== null ? (
                    <span className="ads-dl xs" title="Sales minus product cost, before ad spend">
                      before ads {money(p.grossProfit)}
                    </span>
                  ) : null}
                </div>
                <div className="ads-c-num">
                  <span>{p.units === null ? "–" : p.units.toLocaleString("en-IN")}</span>
                  <DeltaChip size="xs" delta={deltaOf(p.change.units, 1)} />
                </div>
                <div className="ads-cust">{customersText(p)}</div>
                <div>
                  <VerdictPill verdict={p.verdict} />
                </div>
              </div>
            ))}
            {filter === "all" && unattributed && (showAll || list.length <= PAGE) ? (
              <div className="ads-pr-row muted">
                <div className="ads-p-name">
                  <ProductImage small />
                  <div style={{ minWidth: 0 }}>
                    <div className="ads-nm2">Not tied to one product</div>
                    <div className="ads-mt">Collection, home page and search ads</div>
                  </div>
                </div>
                <span />
                <div className="ads-c-num">{money(unattributed.spend)}</div>
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            ) : null}
          </div>
          {list.length > PAGE ? (
            <div className="ads-more">
              <button type="button" className="ads-btn" onClick={() => setShowAll((v) => !v)}>
                {showAll ? `Show top ${PAGE}` : `View all ${list.length} products`}
              </button>
            </div>
          ) : null}
          {data?.totals?.attributedShare !== null && data?.totals?.attributedShare !== undefined ? (
            <p className="ads-note" style={{ padding: "10px 20px 16px", borderTop: "1px solid var(--dz-line)" }}>
              {data.totals.attributedShare}% of ad spend in this range is tied to a product (catalogue items, or the product
              an ad links to).
              {noSalesColumns
                ? " Units and customers appear once the pipeline's per-product sales columns are filled for these dates."
                : ""}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}
