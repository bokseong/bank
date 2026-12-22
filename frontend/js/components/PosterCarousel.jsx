import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { base } from "../app/shared";

const INTERVAL_MS = 4000;

// 1:1 홍보 포스터를 일정 시간마다 다음 장으로 넘긴다. 손가락으로 밀어서 넘길 수도 있다.
export function PosterCarousel({ posters }) {
  const track = useRef(null);
  const swipe = useRef(null);
  const releaseTarget = useRef(null);
  const blockClick = useRef(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = posters.length;

  const loop = count > 1;
  const slides = loop ? [posters[count - 1], ...posters, posters[0]] : posters;

  useLayoutEffect(() => {
    const el = track.current;
    releaseTarget.current = null;
    if (el) delete el.dataset.dragging;
    if (el && loop) el.scrollLeft = el.firstElementChild.getBoundingClientRect().width;
    setIndex(0);
  }, [count, loop]);

  const scrollToSlot = (slot) => {
    const el = track.current;
    if (!el) return;
    if (el.hasAttribute('data-dragging')) releaseTarget.current = slot;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: slot * el.firstElementChild.getBoundingClientRect().width, behavior: reduce ? "instant" : "smooth" });
  };

  // 밀어서 넘긴 경우에도 현재 위치를 점 표시와 맞춘다.
  const onScroll = () => {
    const el = track.current;
    if (!loop || !el?.clientWidth || swipe.current) return;
    const width = el.firstElementChild.getBoundingClientRect().width;
    const slot = Math.round(el.scrollLeft / width);
    setIndex((slot - 1 + count) % count);
    if (releaseTarget.current !== null) settleLoop();
  };

  // 관성 이동이 끝난 뒤 복사본을 원본으로 교체해야 같은 동작으로 두 장 넘어가지 않는다.
  const settleLoop = () => {
    const el = track.current;
    if (!loop || !el?.clientWidth || swipe.current) return;
    const width = el.firstElementChild.getBoundingClientRect().width;
    // 손을 뗀 위치에서 목표 장까지 이동한 뒤에만 브라우저의 스냅을 다시 켠다.
    if (releaseTarget.current !== null && Math.abs(el.scrollLeft - releaseTarget.current * width) > 1) return;
    releaseTarget.current = null;
    if (el.scrollLeft <= 1) el.scrollLeft = count * width;
    else if (el.scrollLeft >= el.scrollWidth - el.clientWidth - 1) el.scrollLeft = width;
    delete el.dataset.dragging;
  };

  const startSwipe = (event) => {
    if (!loop || !event.isPrimary || event.button !== 0) return;
    const el = event.currentTarget;
    const width = el.firstElementChild.getBoundingClientRect().width;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY, width };
    blockClick.current = false;
    event.target.setPointerCapture(event.pointerId);
    setPaused(true);
  };

  const moveSwipe = (event) => {
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = start.x - event.clientX;
    if (!start.dragging) {
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(start.y - event.clientY)) return;
      start.dragging = true;
      blockClick.current = true;
      const el = event.currentTarget;
      el.dataset.dragging = "";
      releaseTarget.current = null;
      const left = el.scrollLeft;
      const slot = Math.round(left / start.width);
      start.slot = slot === 0 ? count : slot === count + 1 ? 1 : slot;
      start.left = left + (start.slot - slot) * start.width;
    }
    event.currentTarget.scrollLeft = Math.max((start.slot - 1) * start.width,
      Math.min((start.slot + 1) * start.width, start.left + dx));
  };

  const finishSwipe = (event) => {
    const start = swipe.current;
    if (!start || start.id !== event.pointerId) return;
    swipe.current = null;
    setPaused(false);
    if (start.dragging) {
      const dx = start.x - event.clientX;
      const advance = event.type === "pointerup" && Math.abs(dx) >= Math.min(40, start.width / 4);
      const target = start.slot + (advance ? Math.sign(dx) : 0);
      releaseTarget.current = target;
      if (Math.abs(event.currentTarget.scrollLeft - target * start.width) <= 1) settleLoop();
      else scrollToSlot(target);
    }
    onScroll();
  };

  useEffect(() => {
    if (count < 2 || paused) return undefined;
    const timer = setInterval(() => {
      if (document.hidden) return;
      scrollToSlot(index + 2);
    }, INTERVAL_MS);
    return () => clearInterval(timer);
  }, [index, count, paused]);

  if (!count) return null;
  return (
    <section className="poster-carousel" aria-label="홍보 포스터" aria-roledescription="carousel">
      <div
        className="poster-track"
        ref={track}
        onScroll={onScroll}
        onScrollEnd={settleLoop}
        onPointerDown={startSwipe}
        onPointerMove={moveSwipe}
        onPointerUp={finishSwipe}
        onPointerCancel={finishSwipe}
        onLostPointerCapture={finishSwipe}
        onClickCapture={(event) => {
          if (blockClick.current && event.detail) event.preventDefault();
        }}
      >
        {slides.map((poster, slot) => {
          const copy = loop && (slot === 0 || slot === count + 1);
          const i = loop ? (slot - 1 + count) % count : slot;
          const img = <img src={poster.image.startsWith("https://") ? poster.image : base+poster.image} alt={poster.alt} loading={i === 0 ? "eager" : "lazy"} draggable="false" />;
          return (
            <div className="poster-slide" key={copy ? `copy-${slot}` : (poster.id || poster.image)} aria-hidden={copy || undefined} aria-roledescription="slide" aria-label={`${i + 1} / ${count}`}>
              {poster.href ? <a href={`${base}${poster.href}`} draggable="false" tabIndex={copy ? -1 : undefined}>{img}</a> : img}
            </div>
          );
        })}
      </div>
      {count > 1 && (
        <>
          <span className="poster-count" aria-hidden="true">{index + 1} / {count}</span>
          <div className="poster-dots">
            {posters.map((poster, i) => (
              <button
                type="button"
                key={poster.id || poster.image}
                className={i === index ? "active" : ""}
                aria-label={`${i + 1}번째 포스터 보기`}
                aria-current={i === index}
                onClick={() => {
                  if (index === count - 1 && i === 0) scrollToSlot(count + 1);
                  else if (index === 0 && i === count - 1) scrollToSlot(0);
                  else scrollToSlot(i + 1);
                }}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
