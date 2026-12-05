import { useMemo, useState } from "react";
import {
  Card,
  CardContent,
  Typography,
  Stack,
  Box,
  FormControl,
  Select,
  MenuItem,
  TextField,
  Button,
  Alert,
  Chip,
  IconButton,
  Divider,
  Skeleton,
  Tooltip,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import { saveTrafficSplitConfig } from "../lib/api.js";
import { CUSTOM_BUCKET_COLORS, trafficBuckets } from "../lib/trafficBuckets.js";

const MATCH_OPTIONS = [
  { value: "starts_with", label: "Starts with" },
  { value: "contains", label: "Contains" },
  { value: "equals", label: "Equals to" },
];

const MAX_CUSTOM_BUCKETS = 12;
const MAX_LABEL = 30;
// Where rules used to be kept, per browser, before they moved to the server.
const LEGACY_RULES_KEY_PREFIX = "traffic_split_rules_v1";

const normalize = (value) => String(value || "").trim().toLowerCase();
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function readLegacyRules(brandKey) {
  try {
    const brand = String(brandKey || "GLOBAL").trim().toUpperCase();
    const parsed = JSON.parse(localStorage.getItem(`${LEGACY_RULES_KEY_PREFIX}_${brand}`) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// A custom bucket's name, saved when the field loses focus or on Enter.
function BucketNameField({ bucket, disabled, onRename }) {
  const [draft, setDraft] = useState(bucket.label);
  const commit = () => {
    const next = draft.trim().replace(/\s+/g, " ");
    if (!next || next === bucket.label) {
      setDraft(bucket.label);
      return;
    }
    onRename(next);
  };
  return (
    <TextField
      size="small"
      value={draft}
      disabled={disabled}
      inputProps={{ maxLength: MAX_LABEL, "aria-label": `Name of bucket ${bucket.label}` }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(bucket.label);
      }}
      sx={{ flex: 1, minWidth: 120 }}
    />
  );
}

export default function TrafficSplitConfigPanel({ brandKey, config, onSaved }) {
  const [form, setForm] = useState({ matchType: "contains", pattern: "", bucket: "others" });
  const [newBucketName, setNewBucketName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const customBuckets = useMemo(() => config?.buckets || [], [config]);
  const rules = useMemo(() => config?.rules || [], [config]);
  const allBuckets = useMemo(() => trafficBuckets(customBuckets), [customBuckets]);
  const bucketLabel = (id) => allBuckets.find((b) => b.id === id)?.label || id;
  const legacyRules = useMemo(() => (config ? readLegacyRules(brandKey) : []), [brandKey, config]);

  const save = async (next) => {
    setSaving(true);
    setError("");
    const res = await saveTrafficSplitConfig(brandKey, next);
    setSaving(false);
    if (res.error) {
      setError(res.data?.error || "Could not save. Please try again.");
      return false;
    }
    onSaved?.({ buckets: res.data?.buckets || [], rules: res.data?.rules || [] });
    return true;
  };

  // ---- buckets
  const trimmedNewName = newBucketName.trim().replace(/\s+/g, " ");
  const nameTaken = allBuckets.some((b) => normalize(b.label) === normalize(trimmedNewName));
  const canAddBucket = !!trimmedNewName && !nameTaken && customBuckets.length < MAX_CUSTOM_BUCKETS && !saving;

  const addBucket = async () => {
    if (!canAddBucket) return;
    const used = new Set(customBuckets.map((b) => b.color));
    const color = CUSTOM_BUCKET_COLORS.find((c) => !used.has(c)) || CUSTOM_BUCKET_COLORS[customBuckets.length % CUSTOM_BUCKET_COLORS.length];
    const ok = await save({ buckets: [...customBuckets, { id: newId("b"), label: trimmedNewName, color }], rules });
    if (ok) setNewBucketName("");
  };

  const updateBucket = (id, patch) =>
    save({ buckets: customBuckets.map((b) => (b.id === id ? { ...b, ...patch } : b)), rules });

  const deleteBucket = (bucket) => {
    const using = rules.filter((r) => r.bucket === bucket.id);
    if (
      using.length > 0 &&
      !window.confirm(
        `${using.length} rule${using.length === 1 ? "" : "s"} send traffic to "${bucket.label}". Delete the bucket and ${using.length === 1 ? "that rule" : "those rules"}? Those sources go back to the default buckets.`,
      )
    ) {
      return;
    }
    if (form.bucket === bucket.id) setForm((prev) => ({ ...prev, bucket: "others" }));
    save({ buckets: customBuckets.filter((b) => b.id !== bucket.id), rules: rules.filter((r) => r.bucket !== bucket.id) });
  };

  // ---- rules
  const normalizedPattern = normalize(form.pattern);
  const conflict = useMemo(() => {
    if (!normalizedPattern) return null;
    const same = rules.find((r) => normalize(r?.matchType) === form.matchType && normalize(r?.pattern) === normalizedPattern);
    if (!same) return null;
    return same.bucket === form.bucket
      ? { type: "duplicate", message: "This exact matcher is already configured for the same bucket." }
      : {
          type: "conflict",
          message: `This match condition already sends traffic to ${allBuckets.find((b) => b.id === same.bucket)?.label || same.bucket}. Delete that rule first.`,
        };
  }, [allBuckets, rules, form.matchType, form.bucket, normalizedPattern]);
  const canSetRule = normalizedPattern.length > 0 && !conflict && !saving;

  const addRule = async () => {
    if (!canSetRule) return;
    const rule = { id: newId("r"), matchType: form.matchType, pattern: normalizedPattern, bucket: form.bucket };
    const ok = await save({ buckets: customBuckets, rules: [...rules, rule] });
    if (ok) setForm((prev) => ({ ...prev, pattern: "" }));
  };

  // Rules once kept in this browser: imported only when the brand has none on the server yet.
  const importLegacyRules = () => {
    const known = new Set(allBuckets.map((b) => b.id));
    const seen = new Set();
    const imported = legacyRules
      .map((r) => ({ id: String(r?.id || newId("r")).slice(0, 64), matchType: normalize(r?.matchType), pattern: normalize(r?.pattern), bucket: normalize(r?.bucket) }))
      .filter((r) => MATCH_OPTIONS.some((m) => m.value === r.matchType) && r.pattern && known.has(r.bucket))
      .filter((r) => {
        const key = `${r.matchType}:${r.pattern}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    save({ buckets: customBuckets, rules: imported });
  };

  if (!config) {
    return <Skeleton variant="rounded" height={260} />;
  }

  return (
    <Card elevation={0} sx={{ border: "1px solid", borderColor: "divider" }}>
      <CardContent sx={{ p: 2.5 }}>
        <Stack spacing={2}>
          <Box>
            <Typography variant="h6" fontWeight={700} sx={{ fontSize: "1.05rem" }}>
              Traffic Split Config {brandKey ? `· ${String(brandKey).toUpperCase()}` : ""}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Saved for this brand, for everyone who views it. Rules run first; sources no rule matches go to Meta, Google or Direct by name, else Others.
            </Typography>
          </Box>

          {error ? <Alert severity="error" onClose={() => setError("")}>{error}</Alert> : null}

          {legacyRules.length > 0 && rules.length === 0 ? (
            <Alert
              severity="info"
              action={
                <Button color="inherit" size="small" disabled={saving} onClick={importLegacyRules}>
                  Import
                </Button>
              }
            >
              {legacyRules.length} rule{legacyRules.length === 1 ? " is" : "s are"} saved in this browser only. Import them for this brand?
            </Alert>
          ) : null}

          {/* ---- buckets */}
          <Stack direction="row" alignItems="baseline" justifyContent="space-between">
            <Typography variant="subtitle2" fontWeight={700}>
              Buckets ({allBuckets.length})
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {customBuckets.length}/{MAX_CUSTOM_BUCKETS} custom
            </Typography>
          </Stack>

          <Stack spacing={1}>
            {allBuckets.map((bucket) =>
              bucket.builtIn ? (
                <Box key={bucket.id} sx={{ display: "flex", alignItems: "center", gap: 1, border: "1px solid", borderColor: "divider", borderRadius: 2, px: 1.25, py: 0.75 }}>
                  <Box sx={{ width: 14, height: 14, borderRadius: "4px", bgcolor: bucket.color, flexShrink: 0 }} />
                  <Typography variant="body2" sx={{ flex: 1 }}>{bucket.label}</Typography>
                  <Tooltip title="Default bucket: always there, cannot be changed">
                    <LockOutlinedIcon fontSize="small" sx={{ color: "text.disabled" }} />
                  </Tooltip>
                </Box>
              ) : (
                <Box key={bucket.id} sx={{ display: "flex", alignItems: "center", gap: 1, border: "1px solid", borderColor: "divider", borderRadius: 2, px: 1.25, py: 0.5 }}>
                  <Tooltip title="Colour">
                    <Box
                      component="input"
                      type="color"
                      value={bucket.color}
                      disabled={saving}
                      aria-label={`Colour of ${bucket.label}`}
                      onChange={(e) => updateBucket(bucket.id, { color: e.target.value })}
                      sx={{ width: 26, height: 26, p: 0, border: "none", background: "none", cursor: "pointer", flexShrink: 0 }}
                    />
                  </Tooltip>
                  <BucketNameField
                    key={bucket.label}
                    bucket={bucket}
                    disabled={saving}
                    onRename={(label) => updateBucket(bucket.id, { label })}
                  />
                  <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
                    {(() => {
                      const n = rules.filter((r) => r.bucket === bucket.id).length;
                      return `${n} rule${n === 1 ? "" : "s"}`;
                    })()}
                  </Typography>
                  <IconButton size="small" aria-label={`Delete bucket ${bucket.label}`} disabled={saving} onClick={() => deleteBucket(bucket)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Box>
              ),
            )}
          </Stack>

          <Stack direction={{ xs: "column", sm: "row" }} spacing={1.25}>
            <TextField
              size="small"
              fullWidth
              placeholder="New bucket name (e.g. Affiliates, WhatsApp)"
              value={newBucketName}
              inputProps={{ maxLength: MAX_LABEL }}
              onChange={(e) => setNewBucketName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addBucket();
              }}
              error={nameTaken}
              helperText={nameTaken ? "A bucket with this name already exists." : customBuckets.length >= MAX_CUSTOM_BUCKETS ? `At most ${MAX_CUSTOM_BUCKETS} custom buckets.` : " "}
            />
            <Button variant="outlined" onClick={addBucket} disabled={!canAddBucket} sx={{ minWidth: 130, alignSelf: "flex-start", height: 40, whiteSpace: "nowrap" }}>
              Add bucket
            </Button>
          </Stack>

          <Divider />

          {/* ---- rules */}
          <Typography variant="subtitle2" fontWeight={700}>
            Rules
          </Typography>
          <Stack direction={{ xs: "column", md: "row" }} spacing={1.25} alignItems="stretch">
            <FormControl size="small" sx={{ minWidth: { xs: "100%", md: 150 } }}>
              <Select value={form.matchType} onChange={(e) => setForm((prev) => ({ ...prev, matchType: e.target.value }))}>
                {MATCH_OPTIONS.map((opt) => (
                  <MenuItem key={opt.value} value={opt.value}>{opt.label}</MenuItem>
                ))}
              </Select>
            </FormControl>

            <TextField
              size="small"
              fullWidth
              placeholder="Source pattern (e.g. insta, google, direct)"
              value={form.pattern}
              onChange={(e) => setForm((prev) => ({ ...prev, pattern: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") addRule();
              }}
            />

            <FormControl size="small" sx={{ minWidth: { xs: "100%", md: 160 } }}>
              <Select
                value={allBuckets.some((b) => b.id === form.bucket) ? form.bucket : "others"}
                onChange={(e) => setForm((prev) => ({ ...prev, bucket: e.target.value }))}
              >
                {allBuckets.map((b) => (
                  <MenuItem key={b.id} value={b.id}>
                    <Box component="span" sx={{ display: "inline-block", width: 10, height: 10, borderRadius: "3px", bgcolor: b.color, mr: 1 }} />
                    {b.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            <Button variant="contained" onClick={addRule} disabled={!canSetRule} sx={{ minWidth: 96 }}>
              Set
            </Button>
          </Stack>

          {conflict && <Alert severity={conflict.type === "conflict" ? "error" : "warning"}>{conflict.message}</Alert>}

          <Stack direction="row" alignItems="center" justifyContent="space-between">
            <Typography variant="subtitle2" fontWeight={700}>
              Active Rules ({rules.length})
            </Typography>
            <Button
              size="small"
              color="inherit"
              disabled={!rules.length || saving}
              onClick={() => {
                if (window.confirm(`Delete all ${rules.length} rules for this brand?`)) save({ buckets: customBuckets, rules: [] });
              }}
            >
              Clear all
            </Button>
          </Stack>

          {!rules.length ? (
            <Typography variant="body2" color="text.secondary">
              No custom rules yet.
            </Typography>
          ) : (
            <Stack spacing={1}>
              {rules.map((rule) => (
                <Box
                  key={rule.id}
                  sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", border: "1px solid", borderColor: "divider", borderRadius: 2, px: 1, py: 0.75, gap: 1 }}
                >
                  <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap">
                    <Chip size="small" label={MATCH_OPTIONS.find((x) => x.value === rule.matchType)?.label || rule.matchType} />
                    <Chip size="small" variant="outlined" label={rule.pattern} />
                    <Typography variant="caption" color="text.secondary">{"->"}</Typography>
                    <Chip
                      size="small"
                      label={bucketLabel(rule.bucket)}
                      sx={{ bgcolor: allBuckets.find((b) => b.id === rule.bucket)?.color, color: "#fff", fontWeight: 600 }}
                    />
                  </Stack>
                  <IconButton
                    size="small"
                    aria-label={`Delete rule ${rule.pattern}`}
                    disabled={saving}
                    onClick={() => save({ buckets: customBuckets, rules: rules.filter((r) => r.id !== rule.id) })}
                  >
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Box>
              ))}
            </Stack>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
