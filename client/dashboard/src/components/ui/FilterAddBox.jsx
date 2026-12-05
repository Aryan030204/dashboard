import { ButtonBase, Typography } from "@mui/material";

// The dashed area of the table filter panels. The whole area is the button: with no filters it says so and opens the
// add form; with filters it is a slim "+ Add filter" row; while the form is open it closes it.
export default function FilterAddBox({ hasFilters, formOpen, onToggle }) {
  const compact = hasFilters || formOpen;
  return (
    <ButtonBase
      onClick={onToggle}
      aria-expanded={formOpen}
      sx={{
        width: "100%",
        display: "flex",
        flexDirection: "column",
        gap: 0.25,
        p: compact ? 1 : 3,
        my: compact ? 1 : 0,
        textAlign: "center",
        bgcolor: "action.hover",
        borderRadius: 2,
        border: "1px dashed",
        borderColor: "divider",
        transition: "border-color 0.15s ease, background-color 0.15s ease",
        "&:hover": { borderColor: "primary.main", bgcolor: "action.selected" },
        "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
      }}
    >
      {formOpen ? (
        <Typography variant="caption" color="text.secondary">
          Cancel
        </Typography>
      ) : hasFilters ? (
        <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
          + Add filter
        </Typography>
      ) : (
        <>
          <Typography variant="body2" color="text.secondary">
            No active filters
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Click to add one
          </Typography>
        </>
      )}
    </ButtonBase>
  );
}
