import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { parseOrderQr } from "../qr";

// parse로 읽을 QR 종류를 고른다(기본: 결제 주문 QR).
export function Scanner({ onRead, onClose, parse = parseOrderQr, title = "결제 QR 스캔" }) {
  const video = useRef(null),
    controls = useRef(null),
    onReadRef = useRef(onRead),
    parseRef = useRef(parse),
    [error, setError] = useState("");
  useEffect(() => {
    onReadRef.current = onRead;
    parseRef.current = parse;
  }, [onRead, parse]);
  useEffect(() => {
    let live = true;
    // QR 스캐너 라이브러리(약 400KB)는 스캐너를 열 때만 불러온다.
    import("@zxing/browser")
      .then(({ BrowserQRCodeReader }) => {
        if (!live) return undefined;
        return new BrowserQRCodeReader().decodeFromConstraints(
        { video: { facingMode: { ideal: "environment" } } },
        video.current,
        (result, err, ctl) => {
          controls.current = ctl;
          if (result && live) {
            try {
              const qr = parseRef.current(result.getText());
              live = false;
              ctl.stop();
              onReadRef.current(qr);
            } catch (e) {
              setError(e.message);
            }
          }
        },
      );
      })
      .then((ctl) => {
        if (!ctl) return;
        controls.current = ctl;
        // 라이브러리를 불러오는 사이에 스캐너가 닫혔다면 카메라를 바로 끈다.
        if (!live) ctl.stop();
      })
      .catch((e) =>
        setError(
          e.name === "NotAllowedError"
            ? "카메라 사용 권한이 필요합니다."
            : "카메라를 시작할 수 없습니다.",
        ),
      );
    return () => {
      live = false;
      controls.current?.stop();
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
      <video ref={video} muted playsInline />
      <p>{error || "QR 코드를 비춰 주세요."}</p>
    </div>
  );
}
