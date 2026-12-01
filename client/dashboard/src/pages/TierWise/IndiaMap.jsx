import { memo, useState } from "react";
import { MAP_STATES, MAP_VIEWBOX } from "./indiaMap.js";
import { formatCount, formatMetric, formatRate, totals } from "./tierWiseFormat.js";

const [, , WIDTH, HEIGHT] = MAP_VIEWBOX.split(" ").map(Number);
const NOTHING = totals([]);

function HoverCard({ title, data, at, money, tier, tiers }) {
  const [x, y] = at;
  // Kept inside the map: it opens towards the middle.
  const style = {
    left: `${(x / WIDTH) * 100}%`,
    top: `${(y / HEIGHT) * 100}%`,
    transform: `translate(${x > WIDTH / 2 ? "calc(-100% - 12px)" : "12px"}, ${y > HEIGHT / 2 ? "-100%" : "0"})`,
  };
  return (
    <div className="tw-tip" style={style} role="status">
      <strong>{title}</strong>
      {tier ? <div><span>Tier</span><b>{tier}</b></div> : null}
      <div><span>Orders</span><b>{formatCount(data.orders)}</b></div>
      <div><span>Gross revenue</span><b>{formatMetric("grossRevenue", data.grossRevenue, money)}</b></div>
      <div><span>Sessions</span><b>{formatCount(data.sessions)}</b></div>
      <div><span>ATC sessions</span><b>{formatCount(data.atcSessions)}</b></div>
      <div><span>CVR</span><b>{formatRate(data.cvr)}</b></div>
      <div><span>ATC rate</span><b>{formatRate(data.atcRate)}</b></div>
      {tiers?.length ? (
        <section>
          <em>Orders by city tier</em>
          {tiers.map((item) => (
            <div key={item.label}><span>{item.label}</span><b>{formatCount(item.orders)}</b></div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

// `colors` shades the states by the picked KPI; a state without a colour has no data for it. `selected` is the code
// of the outlined state and `city` is { name, totals, point, tier } when one is chosen. `tiers` holds each state's
// orders by city tier. Hovering, focusing or tapping a
// state or the city dot opens its numbers.
function IndiaMap({ names, stats, tiers, colors, selected, city, money, onSelectState }) {
  const [active, setActive] = useState(null); // { code } of a state, or { city: true }
  const shape = selected ? MAP_STATES.find((item) => item.code === selected) : null;
  const hovered = active?.code ? MAP_STATES.find((item) => item.code === active.code) : null;
  const point = city?.point || null;

  const leave = (event) => {
    // a tap also "leaves" when the finger lifts; the card stays until something else is tapped
    if (event.pointerType === "mouse") setActive(null);
  };
  const choose = (code) => {
    setActive({ code });
    if (code !== selected) onSelectState(code);
  };

  return (
    <div className="tw-map">
      <svg viewBox={MAP_VIEWBOX} role="group" aria-label="Map of India">
        {MAP_STATES.map((item) => {
          const fill = colors[item.code];
          const events = {
            onClick: () => choose(item.code),
            onPointerEnter: () => setActive({ code: item.code }),
            onPointerLeave: leave,
          };
          return (
            <g key={item.code} className={fill ? "tw-state" : "tw-state is-empty"} style={fill ? { fill } : undefined}>
              <path
                d={item.d}
                fillRule="evenodd"
                tabIndex={0}
                role="button"
                aria-label={names[item.code] || item.code}
                aria-pressed={item.code === selected}
                onFocus={() => setActive({ code: item.code })}
                onBlur={() => setActive(null)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  choose(item.code);
                }}
                {...events}
              />
              {/* a selected tiny territory grows, so it stays visible around a city dot */}
              {item.small ? <circle cx={item.centre[0]} cy={item.centre[1]} r={item.code === selected ? 10 : 5} {...events} /> : null}
            </g>
          );
        })}
        {/* drawn after every state, so neighbours do not cover half of the outline */}
        {shape ? (
          <g className="tw-outline">
            <path d={shape.d} />
            {shape.small ? <circle cx={shape.centre[0]} cy={shape.centre[1]} r="10" /> : null}
          </g>
        ) : null}
        {point ? (
          <circle
            className="tw-city"
            cx={point[0]}
            cy={point[1]}
            r={shape?.small ? 4 : 6}
            tabIndex={0}
            role="img"
            aria-label={city.name}
            onClick={() => setActive({ city: true })}
            onPointerEnter={() => setActive({ city: true })}
            onPointerLeave={leave}
            onFocus={() => setActive({ city: true })}
            onBlur={() => setActive(null)}
          />
        ) : null}
      </svg>
      {active?.city && point ? <HoverCard title={city.name} data={city.totals} tier={city.tier} at={point} money={money} /> : null}
      {hovered ? <HoverCard title={names[hovered.code] || hovered.code} data={stats[hovered.code] || NOTHING} tiers={tiers[hovered.code]} at={hovered.centre} money={money} /> : null}
    </div>
  );
}

export default memo(IndiaMap);
