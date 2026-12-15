import React, { useState } from "react";
import { emptyChoices, linePrice, missingRequired, optionGroupsOf, toggleChoice } from "../app/menu-options.js";

const won = (n) => `${Number(n || 0).toLocaleString("ko-KR")}원`;

// 옵션이 있는 메뉴를 담을 때 아래에서 올라오는 선택 창.
// 객관식(하나만)은 동그라미, 체크박스(여러 개)는 네모로 보여 준다.
export default function OptionSheet({ product, onAdd, onClose }) {
  const [choices, setChoices] = useState(() => emptyChoices(product));
  const missing = missingRequired(product, choices);
  const price = linePrice(product, choices);
  return (
    <div className="opt-sheet" role="dialog" aria-modal="true" aria-label={`${product.name} 옵션 고르기`}>
      <button type="button" className="plain opt-sheet__dim" aria-label="닫기" onClick={onClose} />
      <div className="opt-sheet__panel">
        <span className="opt-sheet__grip" aria-hidden="true" />
        <h3>{product.name}</h3>
        <p className="opt-sheet__sub">{[product.description, won(product.price)].filter(Boolean).join(" · ")}</p>
        {optionGroupsOf(product).map((group, gi) => (
          <fieldset key={gi} className="opt-sheet__group">
            <legend>{group.name} <small className={group.required ? "req" : ""}>{group.required ? (group.multi ? "하나 이상 꼭 골라 주세요" : "꼭 하나 골라 주세요") : (group.multi ? "여러 개 고를 수 있어요" : "고르지 않아도 돼요")}</small></legend>
            {group.options.map((option, oi) => {
              const on = (choices[gi] || []).includes(oi);
              return (
                <button key={oi} type="button" role={group.multi ? "checkbox" : "radio"} aria-checked={on}
                  className={`plain opt-sheet__choice${on ? " on" : ""}${group.multi ? " multi" : ""}`}
                  onClick={() => setChoices(toggleChoice(product, choices, gi, oi))}>
                  <i aria-hidden="true">{group.multi && on && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="M5 12l5 5L19 7" /></svg>}</i>
                  <span>{option.name}</span>
                  <small>+{won(option.extra)}</small>
                </button>
              );
            })}
          </fieldset>
        ))}
        <button type="button" className="plain bm-btn bm-btn--primary bm-btn--block opt-sheet__add" disabled={missing.length > 0}
          onClick={() => onAdd(choices)}>
          {missing.length ? `${missing[0]}을(를) 골라 주세요` : `${won(price)} 담기`}
        </button>
      </div>
    </div>
  );
}
