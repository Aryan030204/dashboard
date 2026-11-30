// One-time generator of the Tier-Wise map data. Run again only to refresh the boundaries.
//
//   node scripts/build-india-map.mjs <states.topo.json> <districts.topo.json>
//
// Source: https://github.com/yashveeeeeeer/india-geodata (docs/maps/data), built from the Government of India's
// Local Government Directory boundaries, released as CC0. All 36 states and union territories, with India's official
// outline (the whole of Jammu & Kashmir and Ladakh).
//
// Writes src/pages/TierWise/indiaMap.js (state shapes) and indiaDistricts.js (district centre points).
import { readFileSync, writeFileSync } from "node:fs";

const WIDTH = 600;
const PADDING = 4;
const TOLERANCE = 0.5; // map units; borders closer than this to a straight line are straightened

const CODES = {
  "Andaman & Nicobar Islands": "AN", "Andhra Pradesh": "AP", "Arunachal Pradesh": "AR", Assam: "AS", Bihar: "BR",
  Chandigarh: "CH", Chhattisgarh: "CG", "Dadra & Nagar Haveli and Daman & Diu": "DH", Delhi: "DL", Goa: "GA",
  Gujarat: "GJ", "Himachal Pradesh": "HP", Haryana: "HR", Jharkhand: "JH", "Jammu & Kashmir": "JK", Karnataka: "KA",
  Kerala: "KL", Ladakh: "LA", Lakshadweep: "LD", Maharashtra: "MH", Meghalaya: "ML", Manipur: "MN",
  "Madhya Pradesh": "MP", Mizoram: "MZ", Nagaland: "NL", Odisha: "OD", Punjab: "PB", Puducherry: "PY",
  Rajasthan: "RJ", Sikkim: "SK", Telangana: "TG", "Tamil Nadu": "TN", Tripura: "TR", "Uttar Pradesh": "UP",
  Uttarakhand: "UK", "West Bengal": "WB",
};

// Common city or old spellings -> the district that holds it (both written as lookup keys).
const ALIASES = {
  AP: { vizag: "visakhapatanam", visakhapatnam: "visakhapatanam", nellore: "spsrnellore", kadapa: "ysr", cuddapah: "ysr", vijayawada: "ntr", anantapuramu: "anantapur" },
  DL: { delhi: "newdelhi" },
  GA: { panaji: "northgoa", panjim: "northgoa", margao: "southgoa", vascodagama: "southgoa" },
  GJ: { ahmedabad: "ahmadabad", baroda: "vadodara", kutch: "kachchh", mehsana: "mahesana", banaskantha: "banaskantha", dahod: "dohad" },
  HR: { gurgaon: "gurugram", mewat: "nuh" },
  KA: { bangalore: "bengaluruurban", bengaluru: "bengaluruurban", bangaloreurban: "bengaluruurban", bangalorerural: "bengalururural", mysore: "mysuru", mangalore: "dakshinakannada", mangaluru: "dakshinakannada", belgaum: "belagavi", bellary: "ballari", gulbarga: "kalaburagi", shimoga: "shivamogga", tumkur: "tumakuru", hubli: "dharwad", bijapur: "vijayapura", chikmagalur: "chikkamagaluru" },
  KL: { kochi: "ernakulam", cochin: "ernakulam", trivandrum: "thiruvananthapuram", calicut: "kozhikode", trichur: "thrissur", quilon: "kollam", alleppey: "alappuzha" },
  MH: { bombay: "mumbai", navimumbai: "thane", ahmadnagar: "ahmednagar", ahilyanagar: "ahmednagar", chhatrapatisambhajinagar: "aurangabad", dharashiv: "osmanabad" },
  TG: { warangalurban: "hanumakonda", secunderabad: "hyderabad", rangareddi: "rangareddy", medchal: "medchalmalkajgiri" },
  TN: { trichy: "tiruchirappalli", ooty: "thenilgiris", nilgiris: "thenilgiris", thoothukudi: "tuticorin", kanyakumari: "kanniyakumari", tanjore: "thanjavur", kancheepuram: "kanchipuram", tiruvallur: "thiruvallur", tiruvarur: "thiruvarur", thirunelveli: "tirunelveli", virudunagar: "virudhunagar" },
  UP: { noida: "gautambuddhanagar", greaternoida: "gautambuddhanagar", allahabad: "prayagraj", kanpur: "kanpurnagar", faizabad: "ayodhya", benares: "varanasi" },
  WB: { calcutta: "kolkata", north24parganas: "24paraganasnorth", south24parganas: "24paraganassouth", burdwan: "purbabardhaman", siliguri: "darjeeling", hugli: "hooghly", haora: "howrah" },
};

const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

function decode(file) {
  const topology = JSON.parse(readFileSync(file, "utf8"));
  const { scale, translate } = topology.transform;
  const arcs = topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  return { arcs, geometries: Object.values(topology.objects)[0].geometries };
}

const states = decode(process.argv[2]);
const districts = decode(process.argv[3]);

// Equirectangular projection, scaled for the middle latitude of India so shapes keep their proportions.
const all = states.arcs.flat();
const lonMin = Math.min(...all.map((p) => p[0]));
const lonMax = Math.max(...all.map((p) => p[0]));
const latMin = Math.min(...all.map((p) => p[1]));
const latMax = Math.max(...all.map((p) => p[1]));
const squeeze = Math.cos((22 * Math.PI) / 180);
const unit = (WIDTH - 2 * PADDING) / ((lonMax - lonMin) * squeeze);
const HEIGHT = Math.ceil((latMax - latMin) * unit + 2 * PADDING);
const project = ([lon, lat]) => [PADDING + (lon - lonMin) * squeeze * unit, PADDING + (latMax - lat) * unit];

function distanceToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// Douglas-Peucker. Arcs are shared by neighbouring states, so simplifying per arc leaves no gaps between them.
function simplify(points) {
  if (points.length <= 3) return points;
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = from + 1; i < to; i += 1) {
      const distance = distanceToSegment(points[i], points[from], points[to]);
      if (distance > worst) {
        worst = distance;
        at = i;
      }
    }
    if (worst > TOLERANCE) {
      keep.add(at);
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

const rings = (geometry) => (geometry.type === "Polygon" ? geometry.arcs : geometry.arcs.flat());

function ringPoints(arcs, ring) {
  const out = [];
  for (const index of ring) {
    const arc = index < 0 ? [...arcs[~index]].reverse() : arcs[index];
    out.push(...(out.length ? arc.slice(1) : arc));
  }
  return out;
}

function areaAndCentre(points) {
  let area = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const cross = points[i][0] * points[i + 1][1] - points[i + 1][0] * points[i][1];
    area += cross;
    x += (points[i][0] + points[i + 1][0]) * cross;
    y += (points[i][1] + points[i + 1][1]) * cross;
  }
  return area ? { area: Math.abs(area / 2), centre: [x / (3 * area), y / (3 * area)] } : { area: 0, centre: points[0] };
}

const round = (value) => Math.round(value * 10) / 10;

const simplified = states.arcs.map((arc) => simplify(arc.map(project)));

const shapes = states.geometries.map((geometry) => {
  const code = CODES[geometry.properties.name];
  if (!code) throw new Error(`unknown state: ${geometry.properties.name}`);
  const full = rings(geometry).map((ring) => ringPoints(states.arcs, ring).map(project));
  const largest = full.reduce((best, points, i) => (areaAndCentre(points).area > areaAndCentre(full[best]).area ? i : best), 0);
  const paths = rings(geometry).map((ring, i) => {
    let points = ringPoints(simplified, ring);
    // a small island must not vanish in simplification
    if (points.length < 4) points = full[i];
    const text = [];
    for (const [px, py] of points) {
      const pair = `${round(px)} ${round(py)}`;
      if (pair !== text[text.length - 1]) text.push(pair);
    }
    return text.length > 2 || i === largest ? `M${text.join("L")}Z` : "";
  });
  const xs = full.flat().map((p) => p[0]);
  const ys = full.flat().map((p) => p[1]);
  const { area, centre } = areaAndCentre(full[largest]);
  return {
    code,
    d: paths.join(""),
    centre: centre.map(round),
    // too small to see or tap at phone width: the map adds a round marker
    small: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 12 || code === "LD",
    area,
  };
});
if (shapes.length !== 36 || new Set(shapes.map((s) => s.code)).size !== 36) throw new Error("expected 36 states and UTs");
shapes.sort((a, b) => b.area - a.area); // small ones are drawn last, on top

const points = {};
for (const geometry of districts.geometries) {
  const code = CODES[geometry.properties.state];
  if (!code) throw new Error(`unknown state: ${geometry.properties.state}`);
  const best = rings(geometry)
    .map((ring) => areaAndCentre(ringPoints(districts.arcs, ring).map(project)))
    .reduce((a, b) => (b.area > a.area ? b : a));
  (points[code] ||= {})[key(geometry.properties.name)] = best.centre.map(round);
}
const aliases = {};
for (const [code, names] of Object.entries(ALIASES)) {
  for (const [alias, district] of Object.entries(names)) {
    if (alias === district) continue;
    if (!points[code]?.[district]) throw new Error(`alias target missing: ${code} ${district}`);
    (aliases[code] ||= {})[alias] = district;
  }
}

const header = "// Generated by scripts/build-india-map.mjs (Local Government Directory boundaries, CC0). Do not edit by hand.\n";
const out = (name) => new URL(`../src/pages/TierWise/${name}`, import.meta.url);
writeFileSync(
  out("indiaMap.js"),
  `${header}export const MAP_VIEWBOX = "0 0 ${WIDTH} ${HEIGHT}";\nexport const MAP_STATES = ${JSON.stringify(shapes.map(({ area, ...shape }) => shape))};\n`,
);
writeFileSync(
  out("indiaDistricts.js"),
  `${header}export const DISTRICT_POINTS = ${JSON.stringify(points)};\nexport const DISTRICT_ALIASES = ${JSON.stringify(aliases)};\n`,
);
console.log(`viewBox 0 0 ${WIDTH} ${HEIGHT}, ${shapes.length} states/UTs, ${districts.geometries.length} districts`);
