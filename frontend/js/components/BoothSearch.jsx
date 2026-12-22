import {useState} from "react";
import "../../css/booth-search.css";

function publicId(booth) {
  return booth.id === "council" ? "council-food" : booth.id;
}

export function boothLabel(booth) {
  return [booth.name, publicId(booth)].filter(Boolean).join(" · ");
}

export function BoothSearch({booths, value, onPick, onEdit, disabled, stops}) {
  const [query, setQuery] = useState("");
  const selected = booths.find(booth => booth.id === value);
  const term = query.trim().toLowerCase();
  const results = term ? booths.filter(booth => publicId(booth).toLowerCase().includes(term)) : [];
  const describe = booth => boothLabel(booth) + (stops?.[booth.id] ? " · 결제 중지됨" : "");
  return <div className="booth-search">
    <label>부스 ID 검색
      <input type="search" placeholder="예: council-food" autoComplete="off" autoCapitalize="none" spellCheck={false}
        disabled={disabled} value={query} onChange={event => {
          setQuery(event.target.value);
          onEdit?.();
        }} />
    </label>
    {term && <>
      <small role="status">{results.length ? `검색 결과 ${results.length}곳` : "해당하는 부스가 없습니다."}</small>
      {results.length > 0 && <ul className="booth-results">
        {results.map(booth => <li key={booth.id}>
          <button type="button" disabled={disabled} onClick={() => {
            onPick(booth.id);
            setQuery("");
          }}>{describe(booth)}</button>
        </li>)}
      </ul>}
    </>}
    {selected && <strong>선택한 부스 · {describe(selected)}</strong>}
  </div>;
}
