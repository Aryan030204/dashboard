/* eslint-env jest */

// /dashboard/traffic-split-config: any signed-in user of the brand reads it, only admins change it, always for the
// brand the gateway resolved.
describe("traffic split config routes", () => {
  beforeEach(() => {
    jest.resetModules();
    delete process.env.GATEWAY_SHARED_SECRET;
  });

  function build() {
    const { buildDashboardRouter } = require("../../../modules/dashboard");
    const trafficSplitModel = {
      findOne: jest.fn(() => ({ lean: async () => null })),
      findOneAndUpdate: jest.fn((_q, update) => ({ lean: async () => ({ ...update.$set }) })),
    };
    return { router: buildDashboardRouter({ layoutModel: {}, trafficSplitModel }), trafficSplitModel };
  }

  function invoke(router, { method, url, headers = {}, body = {} }) {
    return new Promise((resolve, reject) => {
      const req = { method, url, originalUrl: url, headers, body, query: {}, get(n) { return this.headers[String(n).toLowerCase()]; } };
      const res = {
        statusCode: 200,
        body: null,
        setHeader() {},
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; resolve(this); return this; },
      };
      router.handle(req, res, (err) => (err ? reject(err) : resolve(res)));
    });
  }

  const user = { "x-user-id": "u1", "x-brand-key": "TMC", "x-role": "user", "x-permissions": "traffic_split" };
  const admin = { "x-user-id": "u2", "x-brand-key": "TMC", "x-role": "author", "x-email": "admin@example.com" };
  const body = { buckets: [{ id: "affiliates", label: "Affiliates", color: "#7a5af8" }], rules: [] };

  test("a brand user can read the setup", async () => {
    const { router, trafficSplitModel } = build();
    const res = await invoke(router, { method: "GET", url: "/traffic-split-config", headers: user });
    expect(res.statusCode).toBe(200);
    expect(res.body.buckets).toEqual([]);
    expect(trafficSplitModel.findOne).toHaveBeenCalledWith({ brand_key: "TMC" });
  });

  test("an unsigned caller cannot read it", async () => {
    const { router } = build();
    const res = await invoke(router, { method: "GET", url: "/traffic-split-config", headers: {} });
    expect(res.statusCode).toBe(401);
  });

  test("a brand user cannot change it", async () => {
    const { router, trafficSplitModel } = build();
    const res = await invoke(router, { method: "PUT", url: "/traffic-split-config", headers: user, body });
    expect(res.statusCode).toBe(403);
    expect(trafficSplitModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test("an admin saves it for the gateway's brand", async () => {
    const { router, trafficSplitModel } = build();
    const res = await invoke(router, { method: "PUT", url: "/traffic-split-config", headers: admin, body: { ...body, brand_key: "OTHER" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.buckets[0].label).toBe("Affiliates");
    expect(trafficSplitModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ brand_key: "TMC" });
  });

  test("an invalid setup is refused with the reason", async () => {
    const { router } = build();
    const res = await invoke(router, {
      method: "PUT",
      url: "/traffic-split-config",
      headers: admin,
      body: { rules: [{ matchType: "contains", pattern: "x", bucket: "missing" }] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/does not exist/);
  });
});
