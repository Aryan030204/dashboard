import { useMemo, useState } from "react";
import { Autocomplete, Button, TextField } from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import { DataTable, Pager, Panel } from "../../components/datum/index.js";
import { DASH, formatCount, formatRate, sortTableRows, stateTotals, tableRows } from "./tierWiseFormat.js";

const PAGE_SIZES = [10, 25, 50];

const csvCell = (value) => {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// The table under the map: one row per state, or, with a state picked in its own dropdown, that state's cities.
// It follows the Tier filter (through `rows`) but not the page's State and City filters, and it never changes them.
export default function TierWiseTable({ rows, names, atcMode, money, fileTag }) {
  const [sort, setSort] = useState({ key: "orders", direction: "desc" });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const [picked, setPicked] = useState(null);

  // only states that have data under the current filters can be picked
  const options = useMemo(
    () => Object.keys(stateTotals(rows)).sort((a, b) => (names[a] || a).localeCompare(names[b] || b)),
    [rows, names],
  );
  const pickedState = picked && options.includes(picked) ? picked : null;
  const stateName = pickedState ? names[pickedState] || pickedState : null;
  const table = useMemo(() => tableRows(rows, { state: pickedState }, names), [rows, pickedState, names]);

  const atcKey = atcMode === "rate" ? "atcRate" : "atcSessions";
  const sorted = useMemo(() => sortTableRows(table.rows, sort.key, sort.direction), [table.rows, sort]);
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const current = Math.min(page, pages - 1);
  const shown = sorted.slice(current * pageSize, current * pageSize + pageSize);

  const cells = {
    sessions: (row) => formatCount(row.sessions),
    [atcKey]: (row) => (atcMode === "rate" ? (row.atcRate === null ? DASH : formatRate(row.atcRate)) : formatCount(row.atcSessions)),
    orders: (row) => formatCount(row.orders),
    cvr: (row) => (row.cvr === null ? DASH : formatRate(row.cvr)),
    grossRevenue: (row) => (row.grossRevenue === null ? DASH : money(row.grossRevenue)),
  };
  const columns = [
    { key: "name", header: table.level === "state" ? "State" : "City", sortable: true, render: (row) => row.name },
    { key: "sessions", header: "Sessions", align: "right", sortable: true, render: cells.sessions },
    { key: atcKey, header: atcMode === "rate" ? "ATC rate" : "ATC sessions", align: "right", sortable: true, render: cells[atcKey] },
    { key: "orders", header: "Orders", align: "right", sortable: true, render: cells.orders },
    { key: "cvr", header: "CVR", align: "right", sortable: true, render: cells.cvr },
    { key: "grossRevenue", header: "Gross revenue", align: "right", sortable: true, render: cells.grossRevenue },
  ];

  const onSort = (key) => {
    setSort((prev) => ({ key, direction: prev.key === key && prev.direction === "desc" ? "asc" : "desc" }));
    setPage(0);
  };

  const exportCsv = () => {
    const lines = [
      columns.map((column) => column.header).join(","),
      ...sorted.map((row) => columns.map((column) => csvCell(column.render(row))).join(",")),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `tier-wise-${[fileTag, pickedState].filter(Boolean).join("-").toLowerCase()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const first = sorted.length ? current * pageSize + 1 : 0;
  return (
    <Panel
      flush
      title={table.level === "state" ? "States" : `Cities in ${stateName}`}
      subtitle={table.level === "state" ? "Pick a state to see its cities." : "Cities of the picked state."}
      actions={
        <>
          <Autocomplete
            size="small"
            className="tw-table-state"
            options={options}
            value={pickedState}
            onChange={(_, code) => {
              setPicked(code);
              setPage(0);
            }}
            getOptionLabel={(code) => names[code] || code}
            renderInput={(params) => <TextField {...params} label="State" placeholder="All states" />}
          />
          <Button size="small" variant="outlined" startIcon={<DownloadIcon />} onClick={exportCsv} disabled={!sorted.length}>
            Export CSV
          </Button>
        </>
      }
      footer={
        <Pager
          className="tw-pager"
          label={`${first}–${Math.min(sorted.length, (current + 1) * pageSize)} of ${sorted.length}`}
          prevDisabled={current === 0}
          nextDisabled={current >= pages - 1}
          onPrev={() => setPage(current - 1)}
          onNext={() => setPage(current + 1)}
          leading={
            <label className="tw-pagesize">
              Rows
              <select
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  setPage(0);
                }}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      }
    >
      <DataTable
        dense
        ariaLabel={table.level === "state" ? "States" : `Cities in ${stateName}`}
        columns={columns}
        rows={shown}
        getRowKey={(row) => row.id}
        sort={sort}
        onSort={onSort}
        emptyLabel="Nothing to show for these filters"
      />
    </Panel>
  );
}
