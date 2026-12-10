import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { base } from "../app/shared";

const INTERVAL_MS = 4000;

// 1:1 홍보 포스터를 일정 시간마다 다음 장으로 넘긴다. 손가락으로 밀어서 넘길 수도 있다.
export function PosterCarousel({ posters }) {
  const track = useRef(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = posters.length;

  const loop = count > 1;
  const slides = loop ? [posters[count - 1], ...posters, posters[0]] : posters;

  useLayoutEffect(() => {
    const el = track.current;
    if (el && loop) el.scrollLeft = el.firstElementChild.getBoundingClientRect().width;
    setIndex(0);
  }, [count, loop]);

  const scrollToSlot = (slot) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: slot * el.firstElementChild.getBoundingClientRect().width, behavior: reduce ? "instant" : "smooth" });
  };

  // 밀어서 넘긴 경우에도 현재 위치를 점 표시와 맞춘다.
  const onScroll = () => {
    const el = track.current;
    if (!loop || !el?.clientWidth) return;
    const width = el.firstElementChild.getBoundingClientRect().width;
    const slot = Math.round(el.scrollLeft / width);
    setIndex((slot - 1 + count) % count);
    // 끝의 복사본이 화면을 채운 순간, 내용이 같은 원본으로 좌표만 옮긴다.
    if (el.scrollLeft <= 1) el.scrollLeft = count * width;
    else if (el.scrollLeft >= el.scrollWidth - el.clientWidth - 1) el.scrollLeft = width;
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
        onPointerDown={() => setPaused(true)}
        onPointerUp={() => setPaused(false)}
        onPointerCancel={() => setPaused(false)}
      >
        {slides.map((poster, slot) => {
          const copy = loop && (slot === 0 || slot === count + 1);
          const i = loop ? (slot - 1 + count) % count : slot;
          const img = <img src={`${base}${poster.image}`} alt={poster.alt} loading={i === 0 ? "eager" : "lazy"} draggable="false" />;
          return (
            <div className="poster-slide" key={copy ? `copy-${slot}` : poster.image} aria-hidden={copy || undefined} aria-roledescription="slide" aria-label={`${i + 1} / ${count}`}>
              {poster.href ? <a href={`${base}${poster.href}`} tabIndex={copy ? -1 : undefined}>{img}</a> : img}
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
                key={poster.image}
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
