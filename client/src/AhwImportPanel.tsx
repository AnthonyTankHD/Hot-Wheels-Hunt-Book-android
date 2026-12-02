// Settings panel: scan allhotwheels.com and add the castings that are not
// in the checklist yet. Android app only (see ./ahw-import.ts).

import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import {
  SOURCE_SITE,
  REQUEST_DELAY_MS,
  TOTAL_RELEASES,
  TOTAL_SCAN_PAGES,
  clearScan,
  loadScan,
  newScan,
  saveScan,
  scanAvailable,
  toImportCar,
  type ScanHandle,
  type ScanState,
} from "./ahw-import";
import { runScanWithKeepAlive } from "./scan-keep-alive";

type Props = {
  onToast: (message: string) => void;
  onRefresh: () => void;
};

export function AhwImportPanel(props: Props) {
  const [scan, setScan] = useState<ScanState | null>(() => loadScan());
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [addNote, setAddNote] = useState("");
  const [overwriteHand, setOverwriteHand] = useState(false);
  const [overwriteCatalog, setOverwriteCatalog] = useState(false);
  const handle = useRef<ScanHandle>({ stopped: false });

  // Stop politely if the panel goes away mid-scan.
  useEffect(() => {
    const h = handle.current;
    return () => {
      h.stopped = true;
    };
  }, []);

  if (!scanAvailable()) {
    return (
      <div className="build-update">
        <p className="text-sm font-bold text-[var(--text)]">Import castings from allhotwheels.com</p>
        <p className="mt-1 text-sm text-[var(--dim)]">This works in the Android app only.</p>
      </div>
    );
  }

  const found = scan ? Object.keys(scan.castings).length : 0;
  const yearsLeft = scan ? scan.years.length : 0;

  async function start(fresh: boolean) {
    setError("");
    setAddNote("");
    const state = fresh || !scan ? newScan() : scan;
    if (fresh) clearScan();
    saveScan(state);
    handle.current = { stopped: false };
    setScan({ ...state });
    setRunning(true);
    try {
      const final = await runScanWithKeepAlive(state, handle.current, (s, n) => {
        setScan({ ...s });
        setNote(n);
      });
      setScan({ ...final });
      setNote(final.done ? "Scan finished." : "Paused.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setScan({ ...state });
    } finally {
      setRunning(false);
    }
  }

  function pause() {
    handle.current.stopped = true;
    setNote("Pausing after this page…");
  }

  async function addToChecklist() {
    if (!scan) return;
    setAdding(true);
    setError("");
    try {
      const cars = Object.values(scan.castings).map(toImportCar);
      let added = 0;
      let updated = 0;
      let skipped = 0;
      for (let i = 0; i < cars.length; i += 500) {
        setAddNote(`Adding… ${Math.min(i + 500, cars.length)} of ${cars.length}`);
        const res = await api.importCastings({ cars: cars.slice(i, i + 500), overwriteHandAdded: overwriteHand, overwriteCatalog });
        added += res.added;
        updated += res.updated;
        skipped += res.skipped;
      }
      const leftAlone: string[] = [];
      if (!overwriteCatalog) leftAlone.push("built-in checklist cars");
      if (!overwriteHand) leftAlone.push("cars you added by hand");
      setAddNote(
        `Added ${added} new, refreshed ${updated} existing, left ${skipped} alone${
          leftAlone.length > 0 ? ` (${leftAlone.join(" and ")})` : " (duplicates within the scan)"
        }. No duplicates.`,
      );
      props.onToast(`Added ${added}, refreshed ${updated}`);
      props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="build-update">
      <p className="text-sm font-bold text-[var(--text)]">Import castings from allhotwheels.com</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Reads the public Browse pages at {SOURCE_SITE} — all {TOTAL_RELEASES.toLocaleString()} releases across {TOTAL_SCAN_PAGES.toLocaleString()} pages, one page about every {(REQUEST_DELAY_MS / 1000).toFixed(1)} seconds —
        and lists each casting once. A full scan takes about 40 minutes, and it keeps going while you switch apps or turn the screen off — a
        notification shows its progress; tap it to come back. If you swipe the app away it stops, but it picks up where it left off when you
        reopen; you can pause and resume any time. It needs the notification on while it runs, and the phone&apos;s battery saver can still pause
        it. Each entry carries its name, the years it was released, how many releases it has, and the series it came from. Text only — no photos or prices,
        and the full specs and collector values on each car&apos;s own page aren&apos;t fetched. The site&apos;s browse cards don&apos;t show Treasure Hunt
        or Super Treasure Hunt status, so the scan can&apos;t mark those — mark TH/STH cars yourself in the Cars tab. Running it again refreshes
        the castings an earlier scan added instead of duplicating them; built-in checklist cars are never duplicated, and are only refreshed with
        the scanned tags and release info if you tick the second box below — their owned marks, photos and curated details stay put. Ones you added
        by hand are only overwritten if you tick the first box below.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {!running && (
          <button type="button" className="hw-btn px-4 py-3 text-sm font-bold" disabled={adding} onClick={() => void start(false)}>
            {scan && !scan.done && scan.requests > 0 ? "▶ Resume scan" : "🔎 Start scan"}
          </button>
        )}
        {running && (
          <button type="button" className="hw-btn hw-btn-alt px-4 py-3 text-sm font-bold" onClick={pause}>
            ⏸ Pause
          </button>
        )}
        {scan && scan.requests > 0 && !running && (
          <button type="button" className="hw-btn hw-btn-alt px-4 py-3 text-sm font-bold" disabled={adding} onClick={() => void start(true)}>
            Start over
          </button>
        )}
      </div>
      {scan && scan.requests > 0 && (
        <p className="mt-2 text-sm text-[var(--dim)]" role="status">
          {found} castings found · {scan.requests} pages read · {yearsLeft} year{yearsLeft === 1 ? "" : "s"} left
          {note ? ` · ${note}` : ""}
        </p>
      )}
      {scan && found > 0 && !running && (
        <div className="mt-2">
          <label className="mb-2 flex items-start gap-2 text-sm text-[var(--dim)]">
            <input type="checkbox" className="mt-1" checked={overwriteHand} disabled={adding} onChange={(e) => setOverwriteHand(e.target.checked)} />
            <span>Also overwrite cars I added by hand that have the same name (replaces their details and tags; owned marks and photos stay).</span>
          </label>
          <label className="mb-2 flex items-start gap-2 text-sm text-[var(--dim)]">
            <input type="checkbox" className="mt-1" checked={overwriteCatalog} disabled={adding} onChange={(e) => setOverwriteCatalog(e.target.checked)} />
            <span>Also overwrite existing checklist cars with the scanned data (adds the scanned year and mainline tags and the release info — series, years, release count — to their details; owned marks, photos and curated details stay).</span>
          </label>
          <button type="button" className="hw-btn px-4 py-3 text-sm font-bold" disabled={adding} onClick={() => void addToChecklist()}>
            {adding ? "Adding…" : `➕ Add ${found} castings to my checklist`}
          </button>
          {!scan.done && (
            <p className="mt-1 text-sm text-[var(--dim)]">The scan isn&apos;t finished yet — you can add what it found so far and resume later.</p>
          )}
        </div>
      )}
      {addNote && <p className="mt-2 text-sm font-semibold text-[var(--green)]" role="status">{addNote}</p>}
      {error && <p className="mt-2 text-sm font-semibold text-[var(--accent)]" role="alert">{error}</p>}
    </div>
  );
}
