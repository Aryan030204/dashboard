// The 36 states and union territories. The codes are the ones the dashboard's map uses
// (client/dashboard/scripts/build-india-map.mjs); `other` lists further spellings the source tables may hold.
const STATES = [
  { code: "AN", name: "Andaman & Nicobar Islands", other: ["Andaman and Nicobar"] },
  { code: "AP", name: "Andhra Pradesh" },
  { code: "AR", name: "Arunachal Pradesh" },
  { code: "AS", name: "Assam" },
  { code: "BR", name: "Bihar" },
  { code: "CH", name: "Chandigarh" },
  { code: "CG", name: "Chhattisgarh", other: ["Chattisgarh", "CT"] },
  { code: "DH", name: "Dadra & Nagar Haveli and Daman & Diu", other: ["Dadra and Nagar Haveli", "Daman and Diu", "DN", "DD"] },
  { code: "DL", name: "Delhi", other: ["New Delhi", "NCT of Delhi", "National Capital Territory of Delhi"] },
  { code: "GA", name: "Goa" },
  { code: "GJ", name: "Gujarat" },
  { code: "HR", name: "Haryana" },
  { code: "HP", name: "Himachal Pradesh" },
  { code: "JK", name: "Jammu & Kashmir" },
  { code: "JH", name: "Jharkhand" },
  { code: "KA", name: "Karnataka" },
  { code: "KL", name: "Kerala" },
  { code: "LA", name: "Ladakh" },
  { code: "LD", name: "Lakshadweep" },
  { code: "MP", name: "Madhya Pradesh" },
  { code: "MH", name: "Maharashtra" },
  { code: "MN", name: "Manipur" },
  { code: "ML", name: "Meghalaya" },
  { code: "MZ", name: "Mizoram" },
  { code: "NL", name: "Nagaland" },
  { code: "OD", name: "Odisha", other: ["Orissa", "OR"] },
  { code: "PY", name: "Puducherry", other: ["Pondicherry"] },
  { code: "PB", name: "Punjab" },
  { code: "RJ", name: "Rajasthan" },
  { code: "SK", name: "Sikkim" },
  { code: "TN", name: "Tamil Nadu" },
  { code: "TG", name: "Telangana", other: ["TS"] },
  { code: "TR", name: "Tripura" },
  { code: "UP", name: "Uttar Pradesh" },
  { code: "UK", name: "Uttarakhand", other: ["Uttaranchal", "UT"] },
  { code: "WB", name: "West Bengal" },
];

// "Jammu and Kashmir", "JAMMU & KASHMIR" and "jammu&kashmir" are one spelling.
const lookupKey = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z]/g, "");

const BY_SPELLING = new Map(
  STATES.flatMap((state) => [state.name, state.code, ...(state.other || [])].map((spelling) => [lookupKey(spelling), state])),
);

// The state or union territory a value stands for, or null when it is none of them.
function matchState(value) {
  return BY_SPELLING.get(lookupKey(value)) || null;
}

module.exports = { STATES, matchState };
