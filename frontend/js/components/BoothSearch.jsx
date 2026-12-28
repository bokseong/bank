import roomCodes from "../../../functions/booth-room-codes.json";
import {useState} from "react";
import "../../css/booth-search.css";

function publicId(booth) {
  return booth.id === "council" ? "council-food" : booth.id;
}

export function boothLabel(booth) {
  return [booth.name, publicId(booth)].filter(Boolean).join(" · ");
}

export function BoothSearch({booths, value, onPick, onEdit, disabled, stops, locationSearch = false}) {
  const [query, setQuery] = useState("");
  const selected = booths.find(booth => booth.id === value);
  const term = query.trim().toLowerCase().replace(/\s/g, "");
  const results = term ? booths.filter(booth => locationSearch ? booth.matches(term) : publicId(booth).toLowerCase().includes(term)) : [];
  const describe = booth => locationSearch ? booth.label : boothLabel(booth) + (stops?.[booth.id] ? " · 결제 중지됨" : "");
  return <div className="booth-search">
    <label>{locationSearch ? "위치 검색 · 예정 부스 ID 또는 이름" : "부스 ID 검색"}
      <input type="search" placeholder={locationSearch ? "예: booth-120, 시청각실, 1-1" : "예: council-food"} autoComplete="off" autoCapitalize="none" spellCheck={false}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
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
    {selected && <strong>선택한 {locationSearch ? "위치" : "부스"} · {describe(selected)}</strong>}
  </div>;
}

// 연결복도는 일반 부스 신규 배정 대상에서 제외하고 현재 배정만 표시한다.
export const photoBridge = {floor: 2, id: "ttoring-bridge", name: "연결복도(또링또링)", kind: "etc"};
export function atPhotoBridge(booth) {
  return booth.id === "council-photo" && booth.floor === photoBridge.floor && booth.roomId === photoBridge.id;
}

export function locationOptions(rooms, booths) {
  return rooms.flatMap(room => {
    const gym = room.floor === 3 && room.id === "gym";
    const code = roomCodes[room.floor + "/" + room.id];
    if (!code && !gym && room !== photoBridge) return [];
    const existing = booths?.filter(b => b.roomId === room.id && b.floor === room.floor) || [];
    const classroom = room.kind === "class" ? room.name.replace("-", "학년") + "반" : "";
    return (existing.length ? existing : [null]).map(booth => {
      const planned = room === photoBridge ? "council-photo" : gym ? "booth-3200-gym-01~99" : "booth-" + code;
      const label = room.floor + "층 " + room.name + " · " + (booth ? boothLabel(booth) : "예정 " + planned);
      const terms = [label, classroom, room.id, code && "booth-" + code].filter(Boolean).map(t => t.toLowerCase().replace(/\s/g, ""));
      return {
        id: room.floor + ":" + room.id + (booth ? ":" + booth.id : ""), room, booth, label,
        matches: term => terms.some(t => t.includes(term)) || (!booth && gym && /^(?:booth-)?3200-gym-(?:0[1-9]|[1-9]\d)$/.test(term))
      };
    });
  });
}

export function LocationSearch({options, value, onPick, disabled}) {
  return <BoothSearch locationSearch booths={options} value={value} disabled={disabled}
    onPick={onPick} onEdit={() => { if (value) onPick(""); }} />;
}
