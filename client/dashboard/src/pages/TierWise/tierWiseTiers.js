// City tiers of the Tier-Wise Data panel. No imports, so `node --test` can load this file.
// Each entry is one city of the business's tier lists, followed after "|" by other spellings of the same city that
// shipping addresses and session locations use. Names are compared ignoring case, spaces and punctuation.

export const TIERS = [1, 2, 3];

const TIER_CITIES = {
  1: `Ahmedabad|Ahmadabad; Bengaluru|Bangalore; Chennai|Madras; Gurgaon|Gurugram; Hyderabad; Kolkata|Calcutta;
    Mumbai|Bombay; New Delhi|Delhi; Pune|Poona`,

  2: `Agra; Ambala; Amravati|Amaravati; Amritsar; Ananthapur|Anantapur|Anantapuramu; Asansol; Belagavi|Belgaum;
    Bhavnagar; Bhiwandi; Bhopal; Bhubaneswar|Bhubaneshwar; Calicut|Kozhikode; Chandigarh; Coimbatore; Cuttack;
    Davangere|Davanagere; Dhanbad; Durg; Bhilai|Durg-Bhilai; Faridabad; Gandhinagar; Ghaziabad; Goa; Greater Noida;
    Guntur; Guwahati|Gauhati; Gwalior; Hisar|Hissar; Howrah; Hooghly|Howrah-Hooghly; Hubballi|Huballi|Hubli;
    Dharwad|Hubli Dharwad|Huballi Dharwad; Indore; Jabalpur; Jaipur; Jalandhar; Jalgaon; Jamnagar; Jamshedpur; Jodhpur;
    Kadapa|Cuddapah; Kakinada; Kalyan; Dombivli|Dombivali|Kalyan Dombivli; Kanpur; Karnal; Kochi|Cochin|Ernakulam;
    Kolhapur; Kota; Kurnool; Latur; Lucknow; Ludhiana; Madurai; Malegaon; Mangaluru|Mangalore;
    Mira Bhayandar|Mira Bhyander|Mira Road|Bhayandar; Mohali|SAS Nagar; Moradabad; Mysuru|Mysore; Nagpur; Nanded;
    Nashik|Nasik; Navi Mumbai; Nellore; Nizamabad; Noida; Panchkula; Patna; Prayagraj|Allahabad;
    Puducherry|Pondicherry; Raipur; Rajahmundry|Rajamahendravaram; Rajkot; Ranchi; Rohtak; Sagar; Salem; Sangli;
    Satara; Solapur|Sholapur; Sonipat|Sonepat; Surat; Thane; Thrissur|Trichur; Tirupati|Tirupathi;
    Trichy|Tiruchirappalli|Tiruchirapalli; Trivandrum|Thiruvananthapuram; Udaipur; Vadodara|Baroda;
    Varanasi|Banaras|Benares; Vijayawada; Visakhapatnam|Vishakhapatnam|Vizag; Warangal;
    Yamuna Nagar|Yamunanagar|Yamuna`,

  3: `Ahmednagar|Ahilyanagar; Akola; Aligarh; Alwar; Amalner; Ambajogai; Amreli; Anand; Baramati; Bardoli; Barshi;
    Bathinda|Bhatinda; Becharaji; Beed; Begusarai; Berhampur|Brahmapur; Bhadradri Kothagudam|Kothagudem|Kothagudam;
    Bhandara; Bharatpur; Bharuch; Bhimavaram; Bhusawal; Bidar; Bilaspur; Buldhana; Chalisgaon; Chandrapur; Chiplun;
    Dahod; Daund; Dharmapuri; Dhule; Eluru; Erode; Gadhinglaj; Gadwal; Gandhidham; Gaya; Godhra; Gondia; Gurdaspur;
    Hingoli; Hoshangabad|Narmadapuram; Hosur; Ichalkaranji; Indapur; Islampur; Jagityal|Jagtial; Jalna; Jaysingpur;
    Jhansi; Jharsuguda; Junagadh; Kachchh|Kutch; Kadi; Kagal; Kalol; Kamareddy; Karad; Karimnagar; Karwar; Khamgaon;
    Khammam; Kharar; Kopargaon; Shirdi|Kopargaon-Shirdi; Machilipatnam; Mahabubnagar|Mahbubnagar; Mahad; Malvan;
    Mancherial; Mathura; Mehsana|Mahesana; Modasa; Mundra; Muzaffarpur; Nadiad; Nalgonda; Nandyala|Nandyal;
    Narsipatnam; Navsari; Nilanga; Nirmal; North Bengal; Omerga; Ongole; Osmanabad|Dharashiv; Ozar; Pachora;
    Palakkad|Palghat; Palakollu; Palanpur; Palghar; Boisar|Palghar Boisar; Pandharpur; Parbhani; Patan; Phaltan;
    Pimpalgaon Baswant; Puri; Raigad; Raigarh; Ratnagiri; Ropar|Rupnagar; Sabarkantha; Sakri; Sambalpur; Sangrur;
    Sawantwadi; Shahada; Nandurbar|Shahada-Nandurbar; Shahapur; Murbad|Shahapur Murbad; Shirpur; Siddipet; Silvassa;
    Sindhudurg; Sinnar; Srikakulam; Tirunelveli; Tuni; Udgir; Udupi; Ujjain; Unjha; Uran; Dronagiri|Uran Dronagiri;
    Valsad; Vapi; Vijapur; Vijayapura|Bijapur; Visnagar; Vizianagaram; Vyara; Wanaparthy; Wani; Wardha; Washim;
    Yavatmal; Zirakpur`,
};

const lookupKey = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const TIER_BY_CITY = new Map(
  TIERS.flatMap((tier) =>
    TIER_CITIES[tier]
      .split(";")
      .flatMap((entry) => entry.split("|"))
      .map((name) => [lookupKey(name), tier]),
  ),
);

// Names that mean a listed city only in one state (Bihar has an Aurangabad of its own).
const TIER_BY_STATE_CITY = {
  MH: { aurangabad: 2, sambhajinagar: 2, chhatrapatisambhajinagar: 2, chsambhajinagar: 2, chsambhajinagaraurangabad: 2 },
};

// Delhi's addresses often name a part of the city ("West Delhi", "Rohini"), and "Goa" in the list is the whole state.
const TIER_BY_STATE = { DL: 1, GA: 2 };

// 1, 2 or 3 when the city is on one of the lists; null when it is on none.
export function listedTier(city, state = null) {
  const key = lookupKey(city);
  return TIER_BY_STATE[state] || TIER_BY_STATE_CITY[state]?.[key] || TIER_BY_CITY.get(key) || null;
}

// True when the city is on none of the three lists (it is then counted as Tier 3).
export const isUnlistedCity = (city, state = null) => listedTier(city, state) === null;

// 1, 2 or 3. A city on none of the lists (and a blank or "Unknown" one) counts as Tier 3.
export function cityTier(city, state = null) {
  return listedTier(city, state) || 3;
}

// The rows of one tier's cities, or every row when no tier is picked.
export function tierRows(rows = [], tier = null) {
  return tier ? rows.filter((row) => cityTier(row.city, row.state) === tier) : rows;
}

// Rows split by tier: one group per tier that has rows.
export function groupByTier(rows = []) {
  return TIERS
    .map((tier) => ({ tier, rows: rows.filter((row) => cityTier(row.city, row.state) === tier) }))
    .filter((group) => group.rows.length);
}

export const tierLabel = (tier) => (tier ? `Tier ${tier}` : "Not listed");
