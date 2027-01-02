"use client";

import { useEffect, useRef, useState } from "react";

type Detector = { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> };
/** This many failures in a row is not a few bad frames: the decoder itself is not working. */
const GIVE_UP_AFTER = 15;
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];

async function createDetector(): Promise<Detector> {
  // Chrome and Android ship a native detector. Safari and Firefox get the ponyfill.
  const Native = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (Native) {
    try {
      return new Native({ formats: FORMATS });
    } catch {
      /* fall through to the ponyfill */
    }
  }
  const { BarcodeDetector, prepareZXingModule } = await import("barcode-detector/ponyfill");
  // Its decoder is served with the app. It would otherwise come from a CDN, which can be blocked.
  const decoder = new URL("zxing-wasm/reader/zxing_reader.wasm", import.meta.url).href;
  prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? decoder : prefix + path) } });
  return new BarcodeDetector({ formats: FORMATS as never }) as unknown as Detector;
}

/** Live camera view that reports the first product barcode it reads. */
export function Scanner({ onDetected }: { onDetected: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const callback = useRef(onDetected);
  useEffect(() => {
    callback.current = onDetected;
  });

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout>;

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("This browser cannot open the camera here. Type the barcode number instead.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
          audio: false,
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const video = videoRef.current!;
        video.srcObject = stream;
        await video.play();
        const detector = await createDetector();
        setReady(true);

        let failures = 0;
        const tick = async () => {
          if (stopped) return;
          try {
            const found = await detector.detect(video);
            failures = 0;
            const code = found.find((f) => /^\d{6,14}$/.test(f.rawValue))?.rawValue;
            if (code) {
              stopped = true;
              navigator.vibrate?.(40);
              callback.current(code);
              return;
            }
          } catch {
            // A frame that fails to decode now and then is normal; keep looking.
            if (++failures >= GIVE_UP_AFTER) {
              stopped = true;
              stream?.getTracks().forEach((t) => t.stop());
              setError("The scanner could not start. Check your signal, or type the barcode number instead.");
              return;
            }
          }
          timer = setTimeout(tick, 200);
        };
        tick();
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        setError(
          name === "NotAllowedError"
            ? "Camera access is blocked. Allow it in your browser settings, or type the barcode number."
            : "The camera could not start. Type the barcode number instead.",
        );
      }
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  if (error) {
    return (
      <p role="alert" className="rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
        {error}
      </p>
    );
  }

  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-black">
      <video ref={videoRef} playsInline muted className="size-full object-cover" />
      {/* Aim guide: a barcode-shaped window with a centre line. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-[12%] top-1/2 h-[34%] -translate-y-1/2 rounded-md border-2 border-white/90">
        <div className="absolute inset-x-2 top-1/2 h-px bg-white/70" />
      </div>
      <p className="absolute inset-x-0 bottom-0 bg-black/55 px-3 py-2 text-center text-sm text-white">
        {ready ? "Hold the barcode inside the frame" : "Starting camera…"}
      </p>
    </div>
  );
}
