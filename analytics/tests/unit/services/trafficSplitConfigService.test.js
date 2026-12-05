/* eslint-env jest */
const {
  validateTrafficSplitConfig,
  buildTrafficSplitConfigService,
  ConfigValidationError,
} = require("../../../services/trafficSplitConfigService");

const bucket = (over = {}) => ({ id: "affiliates", label: "Affiliates", color: "#7A5AF8", ...over });
const rule = (over = {}) => ({ id: "r1", matchType: "contains", pattern: "Cuelinks", bucket: "affiliates", ...over });

describe("validateTrafficSplitConfig", () => {
  test("keeps custom buckets and rules, tidied", () => {
    const out = validateTrafficSplitConfig({ buckets: [bucket({ label: "  Affiliates  " })], rules: [rule()] });
    expect(out).toEqual({
      buckets: [{ id: "affiliates", label: "Affiliates", color: "#7a5af8" }],
      rules: [{ id: "r1", matchType: "contains", pattern: "cuelinks", bucket: "affiliates" }],
    });
  });

  test("rules may point to the built-in buckets", () => {
    expect(validateTrafficSplitConfig({ rules: [rule({ bucket: "meta" })] }).rules[0].bucket).toBe("meta");
  });

  test.each([
    ["a built-in id", { buckets: [bucket({ id: "meta" })] }, /built-in/],
    ["a built-in name", { buckets: [bucket({ label: "google" })] }, /already exists/],
    ["two buckets with one name", { buckets: [bucket(), bucket({ id: "aff2" })] }, /already exists/],
    ["an empty name", { buckets: [bucket({ label: " " })] }, /1-30/],
    ["a long name", { buckets: [bucket({ label: "x".repeat(31) })] }, /1-30/],
    ["a bad colour", { buckets: [bucket({ color: "red" })] }, /Colour/],
    ["a rule to a missing bucket", { rules: [rule({ bucket: "gone" })] }, /does not exist/],
    ["an unknown match type", { rules: [rule({ bucket: "meta", matchType: "regex" })] }, /match type/],
    ["the same matcher twice", { rules: [rule({ bucket: "meta" }), rule({ id: "r2", bucket: "others", pattern: "CUELINKS" })] }, /twice/],
  ])("refuses %s", (_name, input, message) => {
    expect(() => validateTrafficSplitConfig(input)).toThrow(ConfigValidationError);
    expect(() => validateTrafficSplitConfig(input)).toThrow(message);
  });

  test("refuses more than 12 custom buckets", () => {
    const buckets = Array.from({ length: 13 }, (_, i) => bucket({ id: `b${i}`, label: `B${i}` }));
    expect(() => validateTrafficSplitConfig({ buckets })).toThrow(/At most 12/);
  });
});

describe("trafficSplitConfigService", () => {
  test("a brand with nothing saved gets an empty setup", async () => {
    const model = { findOne: jest.fn(() => ({ lean: async () => null })) };
    const service = buildTrafficSplitConfigService({ model });
    await expect(service.getConfig("TMC")).resolves.toEqual({ buckets: [], rules: [], updated_at: null, updated_by: null });
    expect(model.findOne).toHaveBeenCalledWith({ brand_key: "TMC" });
  });

  test("saving writes only the brand's own document, never an invalid one", async () => {
    const model = { findOneAndUpdate: jest.fn((_q, update) => ({ lean: async () => ({ ...update.$set }) })) };
    const service = buildTrafficSplitConfigService({ model });
    const saved = await service.saveConfig("TMC", { buckets: [bucket()], rules: [rule()] }, "admin@x");
    expect(model.findOneAndUpdate.mock.calls[0][0]).toEqual({ brand_key: "TMC" });
    expect(saved.buckets).toHaveLength(1);
    expect(saved.updated_by).toBe("admin@x");
    await expect(service.saveConfig("TMC", { rules: [rule({ bucket: "nope" })] })).rejects.toThrow(ConfigValidationError);
    expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
