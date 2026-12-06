// Settings panel: import castings from the Complete Edition list — the
// full Showcase catalog (36,819 cars, 29,039 collapsed releases) —
// now fully in the catalog (the import is complete, so every release
// is already in the book and there is nothing new left to pull in).
// Android app only.
//
// Two modes share one list, one selection, and one import flow:
// Search (the default — deferred search, like the Cars search, capped
// at 50 shown rows) and Browse (the full list in index order —
// alphabetical by casting — 50 rows per page with a Load more control,
// never all 29,039 rows in the DOM at once). Rows selected in one mode
// stay selected in the other; "Select all new on screen" applies to
// the rows currently visible in whichever mode is active.
//
// A "New only" toggle (off by default) sits under the mode switch and
// applies to BOTH modes: when on, only rows with status New are shown
// — Already in catalog / Already imported rows are hidden — and the
// counts stay honest (Browse pages through the filtered list with a
// "Showing X of N new releases" count; Search counts only New
// matches). Selection + import are unchanged: only New rows are
// selectable, and importing from the filtered view flips the row to
// Already imported (so it drops out of the filtered view).
//
// Import goes through the existing importCastings action, in batches of
// 500. Imported castings land as custom entries, NOT owned, and earn NO
// points — the photo rule still applies when one is later marked owned.
// A casting already in the built-in catalog is left alone and shown as
// "Already in catalog" (never duplicated, never re-keyed); one already
// imported shows as "Already imported". One entry per casting name: if
// several selected releases share a name, only the first is imported —
// the rest stay in the list for their chunk.
//
// The index loads LAZILY (completeEditionIndex.ts) only when the
// importer is opened — never at startup, never in the main bundle.

import { useDeferredValue, useMemo, useState } from "react";
import { api } from "./api";
import { CATALOG } from "./catalog";
import { squash } from "./ahw-import";
import { ceDetailsFor, ceHaystack, ceTagsFor, loadCeIndex, type CeIndexRow } from "./completeEditionIndex";

type Props = {
  onToast: (message: string) => void;
  onRefresh: () => void;
  customCars: { carKey: string; name: string }[];
};

type Status = "catalog" | "imported" | "new";
type Mode = "search" | "browse";

const RESULT_LIMIT = 50;
const BROWSE_PAGE = 50;
const IMPORT_BATCH = 500;

export function CeImportPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<CeIndexRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<Mode>("search");
  const [newOnly, setNewOnly] = useState(false);
  const [browseShown, setBrowseShown] = useState(BROWSE_PAGE);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState("");
  const [error, setError] = useState("");

  const catalogNames = useMemo(() => new Set(CATALOG.map((c) => squash(c.n))), []);
  const customNames = useMemo(() => new Set(props.customCars.map((c) => squash(c.name))), [props.customCars]);
  // Haystacks are built once per index load, not per keystroke.
  const haystacks = useMemo(() => (rows ? rows.map(ceHaystack) : null), [rows]);

  const statusOf = (row: CeIndexRow): Status => {
    const sq = squash(row[0]);
    if (catalogNames.has(sq)) return "catalog";
    if (customNames.has(sq)) return "imported";
    return "new";
  };

  async function openImporter() {
    setOpen(true);
    if (rows) return;
    setLoading(true);
    setLoadError("");
    try {
      setRows(await loadCeIndex());
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Indices of the rows whose status is New — the "New only" filter's
  // source list. Built once per index load (not per keystroke); the
  // set form is what the per-keystroke search loop checks.
  const newIndices = useMemo(() => {
    if (!rows) return [];
    const out: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row !== undefined && statusOf(row) === "new") out.push(i);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, customNames]);
  const newSet = useMemo(() => new Set(newIndices), [newIndices]);

  const results = useMemo(() => {
    if (!rows || !haystacks) return [];
    const q = deferredQuery.trim().toLowerCase();
    if (q === "") return [];
    const out: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      if (newOnly && !newSet.has(i)) continue;
      if ((haystacks[i] ?? "").includes(q)) {
        out.push(i);
        if (out.length >= RESULT_LIMIT) break;
      }
    }
    return out;
  }, [rows, haystacks, deferredQuery, newOnly, newSet]);

  const matchCount = useMemo(() => {
    if (!rows || !haystacks) return 0;
    const q = deferredQuery.trim().toLowerCase();
    if (q === "") return 0;
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
      if (newOnly && !newSet.has(i)) continue;
      if ((haystacks[i] ?? "").includes(q)) n++;
    }
    return n;
  }, [rows, haystacks, deferredQuery, newOnly, newSet]);

  // Browse shows the list in its own order (alphabetical by casting),
  // BROWSE_PAGE rows at a time — never all 29,039 in the DOM at once.
  // With "New only" on, Browse pages through the filtered list
  // (newIndices) instead of the full list, and browseTotal is the
  // filtered count — the count line and Load more both read it.
  const browseTotal = newOnly ? newIndices.length : (rows?.length ?? 0);
  const browseIndices = useMemo(() => {
    if (!rows) return [];
    const source = newOnly ? newIndices : null;
    if (source) return source.slice(0, Math.min(browseShown, source.length));
    const n = Math.min(browseShown, rows.length);
    return Array.from({ length: n }, (_, k) => k);
  }, [rows, browseShown, newOnly, newIndices]);

  // The rows currently on screen in whichever mode is active — what
  // "Select all new on screen" applies to. In search mode this is
  // exactly `results`, so search behavior is unchanged.
  const visibleIndices = mode === "search" ? results : browseIndices;

  const selectedNew = useMemo(() => {
    if (!rows) return [];
    const out: CeIndexRow[] = [];
    for (const i of selected) {
      const row = rows[i];
      if (row !== undefined && statusOf(row) === "new") out.push(row);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, rows, customNames]);

  // Several selected releases can share a casting name; importCastings
  // keys by name, so only the first of each name can be added in one
  // pass — the rest would be skipped. Dedupe here and say so.
  const importable = useMemo(() => {
    const seen = new Set<string>();
    const out: CeIndexRow[] = [];
    let dupes = 0;
    for (const row of selectedNew) {
      const sq = squash(row[0]);
      if (seen.has(sq)) {
        dupes++;
        continue;
      }
      seen.add(sq);
      out.push(row);
    }
    return { rows: out, dupes };
  }, [selectedNew]);

  function toggleRow(i: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  function selectAllNewOnScreen() {
    if (!rows) return;
    setSelected((prev) => {
      const next = new Set(prev);
      for (const i of visibleIndices) {
        const row = rows[i];
        if (row !== undefined && statusOf(row) === "new") next.add(i);
      }
      return next;
    });
  }

  function loadMoreBrowse() {
    setBrowseShown((prev) => Math.min(browseTotal, prev + BROWSE_PAGE));
  }

  async function importSelected() {
    if (importable.rows.length === 0 || importing) return;
    setImporting(true);
    setError("");
    setImportNote("");
    try {
      const cars = importable.rows.map((row) => ({ name: row[0], tags: ceTagsFor(row), details: ceDetailsFor(row) }));
      let added = 0;
      let updated = 0;
      let skipped = 0;
      for (let i = 0; i < cars.length; i += IMPORT_BATCH) {
        const res = await api.importCastings({ cars: cars.slice(i, i + IMPORT_BATCH), overwriteHandAdded: false, overwriteCatalog: false });
        added += res.added;
        updated += res.updated;
        skipped += res.skipped;
      }
      setImportNote(
        `Added ${added} new, refreshed ${updated} existing, left ${skipped} alone. No duplicates — added cars are not owned and earn no points; mark one owned with a photo as usual.`,
      );
      props.onToast(`Added ${added} from the Complete Edition list`);
      setSelected(new Set());
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  // One row rendering shared by both modes: same name + details, same
  // status badge, same checkbox behavior (only New is selectable).
  function renderRow(i: number) {
    const row = rows?.[i];
    if (row === undefined) return null;
    const status = statusOf(row);
    const checked = selected.has(i);
    const detail = [row[2], row[1], row[3]].filter(Boolean).join(" · ");
    return (
      <li key={i}>
        <label className="mt-1 flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={checked}
            disabled={status !== "new" || importing}
            onChange={() => toggleRow(i)}
            aria-label={`Select ${row[0]}${detail ? `, ${detail}` : ""}`}
          />
          <span className="min-w-0">
            <span className="block font-bold text-[var(--text)]">
              {row[0]}
              {row[7] > 1 ? <span className="font-normal text-[var(--dim)]"> · {row[7]} variants</span> : null}
            </span>
            {detail && <span className="block text-[var(--dim)]">{detail}</span>}
            <span
              className={
                status === "new"
                  ? "block text-xs font-bold text-[var(--green)]"
                  : "block text-xs font-bold text-[var(--dim)]"
              }
            >
              {status === "catalog"
                ? "Already in catalog"
                : status === "imported"
                  ? "Already imported"
                  : "New — not in the book yet"}
            </span>
          </span>
        </label>
      </li>
    );
  }

  // Select-all + import buttons and the same-name dupes note, shared by
  // both modes (search shows them only when there are results).
  const importActions = (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="hw-btn hw-btn-alt px-3 py-2 text-sm font-bold" onClick={selectAllNewOnScreen}>
          Select all new on screen
        </button>
        <button
          type="button"
          className="hw-btn px-3 py-2 text-sm font-bold"
          disabled={importable.rows.length === 0 || importing}
          onClick={() => void importSelected()}
        >
          {importing ? "Importing…" : `➕ Import selected (${importable.rows.length})`}
        </button>
      </div>
      {importable.dupes > 0 && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {importable.dupes} selected release{importable.dupes === 1 ? "" : "s"} share{importable.dupes === 1 ? "s" : ""} a casting
          name with another selected release — only the first of each name is imported.
        </p>
      )}
    </>
  );

  return (
    <div className="build-update">
      <p className="text-sm font-bold text-[var(--text)]">Import castings from the Complete Edition list</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Search or browse the full Complete Edition list — all 36,819 Showcase cars, 29,039 releases. The whole list is already in the
        book now (the import is complete), so there is nothing new left to pull in.
        One entry per casting name: if several releases share a name, only the first you pick is added. Added cars are not owned and
        earn no points; mark one owned with a photo as usual. Cars already in the checklist are never duplicated, and their owned marks,
        photos and details stay put.
      </p>
      {!open && (
        <div className="mt-2">
          <button type="button" className="hw-btn px-4 py-3 text-sm font-bold" onClick={() => void openImporter()}>
            🔎 Open the Complete Edition list
          </button>
        </div>
      )}
      {open && (
        <div className="mt-2">
          {loading && (
            <p className="text-sm text-[var(--dim)]" role="status">
              Loading the list…
            </p>
          )}
          {loadError && (
            <>
              <p className="text-sm font-semibold text-[var(--accent)]" role="alert">
                {loadError}
              </p>
              <button type="button" className="hw-btn hw-btn-alt mt-2 px-4 py-2 text-sm font-bold" onClick={() => void openImporter()}>
                Try again
              </button>
            </>
          )}
          {rows && (
            <>
              <div className="gallery-switch" role="group" aria-label="Complete Edition list view">
                {(
                  [
                    ["search", "🔎", "Search"],
                    ["browse", "📖", "Browse"],
                  ] as const
                ).map(([value, icon, label]) => (
                  <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>
                    <span aria-hidden="true">{icon}</span> {label}
                  </button>
                ))}
              </div>
              <div className="targets-only-row mt-2">
                <button
                  type="button"
                  className="targets-only-toggle"
                  aria-pressed={newOnly}
                  onClick={() => setNewOnly((v) => !v)}
                >
                  ✨ New only
                </button>
                <span className="targets-only-note">
                  {newOnly
                    ? `${newIndices.length.toLocaleString()} new — not in the book yet`
                    : "Show only castings not in the book yet"}
                </span>
              </div>
              {mode === "search" && (
                <>
                  <label>
                    <span className="sr-only">Search the Complete Edition list</span>
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search by casting, series, year, or color — e.g. 16 Angels"
                      aria-label="Search the Complete Edition list"
                      className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                    />
                  </label>
                  {deferredQuery.trim() === "" && (
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      {newOnly
                        ? `${newIndices.length.toLocaleString()} new releases in the list. Type a casting name or series to search.`
                        : `${rows.length.toLocaleString()} releases in the list. Type a casting name or series to search.`}
                    </p>
                  )}
                  {deferredQuery.trim() !== "" && (
                    <>
                      <p className="mt-2 text-sm text-[var(--dim)]" role="status">
                        {matchCount.toLocaleString()} {newOnly ? "new " : ""}match{matchCount === 1 ? "" : "es"}
                        {matchCount > RESULT_LIMIT ? ` — showing the first ${RESULT_LIMIT}` : ""}
                      </p>
                      {results.length > 0 && importActions}
                      <ul className="mt-2">{results.map(renderRow)}</ul>
                    </>
                  )}
                </>
              )}
              {mode === "browse" && (
                <>
                  <p className="mt-2 text-sm text-[var(--dim)]" role="status">
                    Showing {browseIndices.length.toLocaleString()} of {browseTotal.toLocaleString()}{" "}
                    {newOnly ? "new releases" : "releases"}
                  </p>
                  {importActions}
                  <ul className="mt-2">{browseIndices.map(renderRow)}</ul>
                  {browseShown < browseTotal ? (
                    <div className="mt-2">
                      <button type="button" className="hw-btn hw-btn-alt px-4 py-2 text-sm font-bold" onClick={loadMoreBrowse}>
                        Load more
                      </button>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      End of list — all {browseTotal.toLocaleString()} {newOnly ? "new " : ""}releases shown.
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {importNote && (
            <p className="mt-2 text-sm font-semibold text-[var(--green)]" role="status">
              {importNote}
            </p>
          )}
          {error && (
            <p className="mt-2 text-sm font-semibold text-[var(--accent)]" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
