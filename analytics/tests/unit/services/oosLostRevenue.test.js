/* eslint-env jest */

const { loadLostRevenueByVariant, lostRevenueFields } = require("../../../services/oosLostRevenueService");

const range = { start: "2026-11-02", end: "2026-11-03", timezone: "Asia/Kolkata" };
const row = (variant, started, ended, amount, status = "OK") => ({
  variant_id: variant,
  started_at: started,
  ended_at: ended,
  estimated_lost_revenue: amount,
  calculation_status: status,
});
const connection = (rows) => ({ query: jest.fn(async () => rows) });
const load = (rows) => loadLostRevenueByVariant({ conn: connection(rows), ...range });

describe("lost revenue", () => {
  test("asks for the range as UTC instants of the brand's days", async () => {
    const conn = connection([]);
    await loadLostRevenueByVariant({ conn, ...range });
    expect(conn.query.mock.calls[0][1].replacements).toEqual([
      "v1", "2026-11-03 18:30:00", "2026-11-01 18:30:00", "2026-11-01 18:30:00",
    ]);
  });

  test("counts only the share of a stock-out that is inside the range", async () => {
    const byVariant = await load([
      row("1", "2026-11-02 00:00:00", "2026-11-03 00:00:00", "240.00"),
      // 48 hours, of which the last 24 are before the range starts
      row("2", "2026-10-31 18:30:00", "2026-11-02 18:30:00", "1000.00"),
    ]);
    expect(byVariant.get("1").revenue).toBe(240);
    expect(byVariant.get("2").revenue).toBe(500);
  });

  test("keeps unestimated stock-outs apart and marks low confidence", async () => {
    const byVariant = await load([
      row("1", "2026-11-02 00:00:00", "2026-11-02 05:00:00", null, "INSUFFICIENT_DATA"),
      row("1", "2026-11-02 06:00:00", null, null, "INVALID_HISTORY"),
      row("2", "2026-11-02 00:00:00", "2026-11-03 00:00:00", "100", "LOW_CONFIDENCE"),
    ]);
    expect(lostRevenueFields(byVariant, ["1"])).toEqual({
      lost_revenue: null, lost_estimated_count: 0, lost_unestimated_count: 2, lost_low_confidence: false,
    });
    expect(lostRevenueFields(byVariant, ["1", "2", "3"])).toEqual({
      lost_revenue: 100, lost_estimated_count: 1, lost_unestimated_count: 2, lost_low_confidence: true,
    });
  });

  test("a brand without the table has no figures; other errors are errors", async () => {
    const missing = { original: { errno: 1146, message: "Table 'x.oos_lost_revenue_estimates' doesn't exist" } };
    const failing = (error) => ({ query: jest.fn(async () => { throw error; }) });
    await expect(loadLostRevenueByVariant({ conn: failing(missing), ...range })).resolves.toBeNull();
    const other = new Error("connection lost");
    await expect(loadLostRevenueByVariant({ conn: failing(other), ...range })).rejects.toBe(other);
  });
});
