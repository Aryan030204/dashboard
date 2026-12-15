// ISO 4217 List One, 2026-09-17. Currency codes with defined minor units, excluding funds.
// https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html
const codes = `
AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF
BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY
COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD
FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR
ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW
KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK
MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR
NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF
SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP
SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU
UZS VED VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW
ZWG
`.trim().split(/\s+/);

// Names for currencies that older browser locale data may omit.
const fallbackNames = {
  "SLE": "Leone",
  "VED": "Bolívar Soberano",
  "VES": "Bolívar Soberano",
  "XCG": "Caribbean Guilder",
  "ZWG": "Zimbabwe Gold"
};
const names = new Intl.DisplayNames(["en"], { type: "currency", fallback: "none" });

export const currencyOptions = codes.map((code) => ({
  code,
  label: `${names.of(code) ?? fallbackNames[code] ?? code} (${code})`,
})).sort((a, b) => a.label.localeCompare(b.label, "en"));
