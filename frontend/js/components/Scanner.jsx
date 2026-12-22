import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { parseOrderQr } from "../qr";

const targetZoom = 1.5;

async function previewScale(track) {
  try {
    const zoom = track.getCapabilities?.().zoom;
    if (zoom && zoom.min <= targetZoom && zoom.max >= targetZoom) {
      await track.applyConstraints({advanced: [{zoom: targetZoom}]});
      return Math.max(1, targetZoom / (track.getSettings().zoom ?? targetZoom));
    }
  } catch {
    // Some mobile browsers expose zoom but reject the constraint.
  }
  return targetZoom;
}

// Keep the decoder inside the same central region as the enlarged preview.
function createReader(BrowserQRCodeReader, scale) {
  if (scale === 1) return new BrowserQRCodeReader();
  const crop = document.createElement("canvas");
  const context = crop.getContext("2d", {willReadFrequently: true});
  class CenterReader extends BrowserQRCodeReader {
    decodeFromCanvas(frame) {
      const width = Math.round(frame.width / scale);
      const height = Math.round(frame.height / scale);
      if (crop.width !== width) crop.width = width;
      if (crop.height !== height) crop.height = height;
      context.drawImage(frame, (width - frame.width) / 2, (height - frame.height) / 2);
      return super.decodeFromCanvas(crop);
    }
  }
  return new CenterReader();
}

// parse로 읽을 QR 종류를 고른다(기본: 결제 주문 QR).
export function Scanner({ onRead, onClose, parse = parseOrderQr, title = "결제 QR 스캔" }) {
  const video = useRef(null),
    onReadRef = useRef(onRead),
    parseRef = useRef(parse),
    [error, setError] = useState("");
  useEffect(() => {
    onReadRef.current = onRead;
    parseRef.current = parse;
  }, [onRead, parse]);
  useEffect(() => {
    let live = true, stream, controls;
    const preview = video.current;
    function stop() {
      controls?.stop();
      stream?.getTracks().forEach(track => track.stop());
    }
    // QR 스캐너 라이브러리(약 400KB)는 스캐너를 열 때만 불러온다.
    import("@zxing/browser")
      .then(async ({ BrowserQRCodeReader }) => {
        if (!live) return;
        stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}}});
        if (!live) return stop();
        const scale = await previewScale(stream.getVideoTracks()[0]);
        if (!live) return stop();
        preview.style.transform = `scale(${scale})`;
        const reader = createReader(BrowserQRCodeReader, scale);
        controls = await reader.decodeFromStream(stream, preview, (result, err, ctl) => {
          if (!result || !live) return;
          try {
            const qr = parseRef.current(result.getText());
            live = false;
            ctl.stop();
            onReadRef.current(qr);
          } catch (e) {
            setError(e.message);
          }
        });
        if (!live) stop();
      })
      .catch((e) => {
        stop();
        if (!live) return;
        setError(
          e.name === "NotAllowedError"
            ? "카메라 사용 권한이 필요합니다."
            : "카메라를 시작할 수 없습니다.",
        );
      });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return (
    <div className="scanner">
      <div className="scanner-head">
        <h3>{title}</h3>
        <button type="button" className="secondary scanner-close" onClick={onClose} aria-label="닫기">
          <X />
        </button>
      </div>
      <div className="scanner-preview"><video ref={video} muted playsInline /></div>
      <p>{error || "QR 코드를 비춰 주세요."}</p>
    </div>
  );
}
