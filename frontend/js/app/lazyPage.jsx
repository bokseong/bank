import React from "react";

export function lazyPage(load, name) {
  return React.lazy(async () => {
    try {
      const module = await load();
      return { default: module[name] };
    } catch {
      return { default: () => <section className="panel" role="alert">
        <p>화면을 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.</p>
        <button onClick={() => location.reload()}>다시 불러오기</button>
      </section> };
    }
  });
}
