import { useEffect, useRef, useState } from "react";
import { base } from "../app/shared";

const INTERVAL_MS = 4000;

// 1:1 홍보 포스터를 일정 시간마다 다음 장으로 넘긴다. 손가락으로 밀어서 넘길 수도 있다.
export function PosterCarousel({ posters }) {
  const track = useRef(null);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = posters.length;

  const goTo = (next) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: next * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
  };

  // 밀어서 넘긴 경우에도 현재 위치를 점 표시와 맞춘다.
  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };

  useEffect(() => {
    if (count < 2 || paused) return undefined;
    const timer = setInterval(() => {
      if (document.hidden) return;
      goTo((index + 1) % count);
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
        {posters.map((poster, i) => {
          const img = <img src={`${base}${poster.image}`} alt={poster.alt} loading={i === 0 ? "eager" : "lazy"} draggable="false" />;
          return (
            <div className="poster-slide" key={poster.image} aria-roledescription="slide" aria-label={`${i + 1} / ${count}`}>
              {poster.href ? <a href={`${base}${poster.href}`}>{img}</a> : img}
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
                onClick={() => goTo(i)}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
