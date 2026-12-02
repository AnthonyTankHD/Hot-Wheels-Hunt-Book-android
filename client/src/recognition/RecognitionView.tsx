import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { api } from "../api";
import {
  RECOGNITION_EXPERIMENTAL,
  RECOGNITION_WARNING_BODY,
  RECOGNITION_WARNING_HEADLINE,
  checkPhoto,
  checkVideoFrame,
  ensureModel,
  type RecognitionResult,
} from "./model";
import { captureFrame, classifyCameraError, scanPhotoPayload } from "../ScanVerify";
import { SheetPortal } from "../sheet-portal";

/* ---------------- Real-Time Recognition Bot ----------------
   Two modes, one classifier (see ./model.ts):
   1. Photo check — App.tsx runs checkPhoto() on a picked photo and
      shows RecognitionWarningDialog when it looks in-game. The
      warning never hard-blocks: Cancel keeps the photo out,
      "Add anyway" saves it like any other photo.
   2. Live camera mode — this view samples the camera about once a
      second and calls it on screen: REAL CAR or IN-GAME, with
      confidence. Capture saves through the same unassigned-photo
      path the Gallery's "Add photo" uses (carKey null), after the
      same photo check.

   The model loads lazily and can fail (e.g. before an OTA lands):
   the view says so plainly and photos still save normally. A denied
   camera falls back to a photo upload, which gets the same check. */

export function RecognitionWarningDialog(props: {
  flagged: number;
  total: number;
  onCancel: () => void;
  onAddAnyway: () => void;
}) {
  const { flagged, total } = props;
  return (
    <SheetPortal>
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/55 p-4 sm:items-center" role="alertdialog" aria-modal="true" aria-label="Game screenshot warning">
      <div className="hw-dlg-box">
        <h2 className="hw-h2" style={{ fontSize: 19 }}>{RECOGNITION_WARNING_HEADLINE}</h2>
        <p className="mt-2 text-sm text-[var(--dim)]">
          {RECOGNITION_WARNING_BODY}
          {total > 1
            ? ` ${flagged} of your ${total} photos look${flagged === 1 ? "s" : ""} like game screenshots.`
            : ""}
        </p>
        <p className="mt-2 text-sm text-[var(--dim)]">
          The book only takes real cars you own — a screenshot of a car in the game doesn&apos;t count as a photo of it.
        </p>
        <button type="button" className="hw-btn mt-4 w-full py-3 font-bold" onClick={props.onAddAnyway}>
          Add anyway
        </button>
        <button type="button" className="hw-btn hw-btn-ghost mt-2 w-full py-3 font-bold" onClick={props.onCancel}>
          Cancel — don&apos;t add it
        </button>
      </div>
    </div>
    </SheetPortal>
  );
}

function verdictPct(r: RecognitionResult): number {
  return Math.round(r.confidence * 100);
}

export function RecognitionView(props: { onToast: (msg: string) => void; onRefresh: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const checkingRef = useRef(false);
  const [phase, setPhase] = useState<"starting" | "live" | "denied" | "review">("starting");
  const [deniedMsg, setDeniedMsg] = useState("");
  const [modelState, setModelState] = useState<"loading" | "ready" | "failed">("loading");
  const [verdict, setVerdict] = useState<RecognitionResult | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [captured, setCaptured] = useState<{ file: File; url: string } | null>(null);
  const [pending, setPending] = useState<{ file: File; flagged: number; total: number } | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  // Warm the model as soon as the view opens, so the first verdict
  // isn't waiting on a download.
  useEffect(() => {
    let cancelled = false;
    ensureModel()
      .then(() => {
        if (!cancelled) setModelState("ready");
      })
      .catch(() => {
        if (!cancelled) setModelState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Open the rear camera once, on mount — the same getUserMedia path
  // ScanVerify uses, so no new permission or native change. The
  // stream stops when the view unmounts (leaving the tab).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const md = navigator.mediaDevices;
      if (!md?.getUserMedia) {
        if (!cancelled) {
          setDeniedMsg("This device can't open the camera here — pick a photo instead.");
          setPhase("denied");
        }
        return;
      }
      try {
        const stream = await md.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => undefined);
        }
        setPhase("live");
      } catch (err) {
        if (!cancelled) {
          setDeniedMsg(classifyCameraError(err).message);
          setPhase("denied");
        }
      }
    })();
    return () => {
      cancelled = true;
      stopStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sample the live feed about once a second while the camera is up.
  // A slow or busy frame is skipped, never queued.
  useEffect(() => {
    if (phase !== "live") return;
    const id = window.setInterval(async () => {
      const video = videoRef.current;
      if (!video || checkingRef.current) return;
      checkingRef.current = true;
      try {
        const r = await checkVideoFrame(video);
        if (r) setVerdict(r);
      } finally {
        checkingRef.current = false;
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase]);

  useEffect(() => {
    return () => {
      if (captured) URL.revokeObjectURL(captured.url);
    };
  }, [captured]);

  const saveFile = async (file: File) => {
    setSaveBusy(true);
    try {
      const res = await api.addPhoto({ carKey: null, ...(await scanPhotoPayload(file)) });
      props.onToast(
        "Photo added to the gallery" + (res.points.awarded > 0 ? ` · +${res.points.awarded} points ⭐` : ""),
      );
      props.onRefresh();
      if (captured) URL.revokeObjectURL(captured.url);
      setCaptured(null);
      setVerdict(null);
      setPhase("live");
    } catch {
      props.onToast("That photo could not be added. Try a smaller image.");
    } finally {
      setSaveBusy(false);
    }
  };

  // A captured/uploaded photo goes through the same check as the
  // photo-add flow: in-game pops the warning (Cancel / Add anyway),
  // real (or no verdict) saves straight away.
  const handleFile = async (file: File) => {
    const result = await checkPhoto(file);
    if (result && result.label === "ingame") {
      setPending({ file, flagged: 1, total: 1 });
      return;
    }
    await saveFile(file);
  };

  const handleCapture = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const file = await captureFrame(video, canvas);
    if (!file) return;
    const result = await checkPhoto(file);
    setCaptured({ file, url: URL.createObjectURL(file) });
    setVerdict(result);
    setPhase("review");
    if (result && result.label === "ingame") {
      setPending({ file, flagged: 1, total: 1 });
    }
  };

  const handleUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await handleFile(file);
  };

  const handleRetake = () => {
    if (captured) URL.revokeObjectURL(captured.url);
    setCaptured(null);
    setVerdict(null);
    setPhase("live");
  };

  const verdictBanner = () => {
    if (modelState === "loading") {
      return <p className="recog-verdict">Loading the recognition bot…</p>;
    }
    if (modelState === "failed") {
      return (
        <p className="recog-verdict recog-verdict-off">
          Recognition bot couldn&apos;t load — checking is off, photos still save normally.
        </p>
      );
    }
    if (!verdict) {
      return <p className="recog-verdict">Point the camera at a car — the bot calls it in about a second.</p>;
    }
    if (verdict.label === "ingame") {
      return (
        <p className="recog-verdict recog-verdict-ingame" role="status">
          {RECOGNITION_WARNING_HEADLINE} · {verdictPct(verdict)}% sure it&apos;s in-game
        </p>
      );
    }
    return (
      <p className="recog-verdict recog-verdict-real" role="status">
        ✅ Real car · {verdictPct(verdict)}% sure
      </p>
    );
  };

  return (
    <div>
      <section aria-label="Recognition" className="pn">
        <h2 className="hw-h2">🔍 Recognition{RECOGNITION_EXPERIMENTAL ? " (experimental)" : ""}</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Point the camera at a car and the bot calls it: a real casting you own, or a game screenshot. The book only
          takes real cars — screenshots don&apos;t count as photos.
        </p>

        {phase === "denied" ? (
          <>
            <p className="mt-3 text-sm font-semibold text-[var(--accent)]">{deniedMsg}</p>
            <p className="mt-2 text-sm text-[var(--dim)]">
              You can still check a photo: pick one and the bot calls it real or in-game before anything is saved.
            </p>
            <label className="hw-btn mt-3 inline-block cursor-pointer px-4 py-2.5 text-sm font-bold">
              Pick a photo to check
              <input type="file" accept="image/*" className="hidden" onChange={handleUpload} />
            </label>
          </>
        ) : (
          <>
            <div className="recog-video-box mt-3">
              {phase === "review" && captured ? (
                <img className="recog-video" src={captured.url} alt="Captured frame" />
              ) : (
                <video
                  ref={videoRef}
                  className="recog-video"
                  playsInline
                  muted
                  autoPlay
                  onCanPlay={() => setVideoReady(true)}
                />
              )}
            </div>
            {phase !== "starting" && <div className="mt-3">{verdictBanner()}</div>}
            {phase === "starting" && (
              <p className="mut mt-3 text-center">Opening the camera…</p>
            )}
            {phase === "review" && captured ? (
              <div className="mt-3 flex flex-col gap-2">
                <button
                  type="button"
                  className="hw-btn w-full py-3 font-bold"
                  disabled={saveBusy}
                  onClick={() => void saveFile(captured.file)}
                >
                  {saveBusy ? "Saving photo…" : "Save this photo"}
                </button>
                <button
                  type="button"
                  className="hw-btn hw-btn-ghost w-full py-3 font-bold"
                  disabled={saveBusy}
                  onClick={handleRetake}
                >
                  Retake
                </button>
              </div>
            ) : (
              <div className="mt-3 flex flex-col items-center gap-2">
                <button
                  type="button"
                  className="scan-capture"
                  aria-label="Capture a frame to check"
                  disabled={phase !== "live" || !videoReady}
                  onClick={() => void handleCapture()}
                >
                  <span className="scan-capture-dot" aria-hidden="true" />
                </button>
                <p className="mut text-center">
                  Tap to capture — the photo is checked before it&apos;s saved to the gallery.
                </p>
              </div>
            )}
          </>
        )}
      </section>

      {pending && (
        <RecognitionWarningDialog
          flagged={pending.flagged}
          total={pending.total}
          onCancel={() => {
            setPending(null);
            if (phase === "review") handleRetake();
          }}
          onAddAnyway={() => {
            const f = pending.file;
            setPending(null);
            void saveFile(f);
          }}
        />
      )}
      {/* Off-screen canvas the capture is drawn to; never shown. */}
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
    </div>
  );
}
