import {codes,loginStages,validLoginIssue} from "../../../functions/bank/bs-codes";
import { useState } from "react";

const reasons = {denied:"인증 거절(403)",throttled:"재시도 대기",network:"통신 오류",recaptcha:"reCAPTCHA 오류",other:"기타 앱 인증 오류"};
const areas = {admin:"관리",login:"홈·인증",site:"기타 화면"};
const time = at => new Date(at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"});
function describe(row) {
  if(row.area!=="auth") return areas[row.area]+" · "+reasons[row.reason];
  if(!validLoginIssue(row.reason)) return "로그인 진단";
  const [stage,code]=row.reason.split(":");
  return loginStages[stage]+" · BS-"+code+" · "+codes[code][1];
}
export function ServiceHealth({services,busy,refresh}) {
  const [period,setPeriod] = useState("stats");
  const rows = Object.entries(services?.[period] || {}).sort((a,b)=>b[1].total-a[1].total);
  const sum = key => rows.reduce((n,[,v])=>n+(v[key]||0),0);
  return <section className="adm-health">
    <h3>주요 API 사용량</h3>
    <p className="hint">인증 후 집계한 주요 함수의 호출 수입니다. Google Cloud 전체 사용량이나 잔여 할당량과 다를 수 있습니다.</p>
    <div className="adm-bulk-actions">
      <select aria-label="API 집계 기간" value={period} onChange={e=>setPeriod(e.target.value)}>
        <option value="stats">최근 5분</option><option value="hour">최근 60분</option>
      </select>
      <button type="button" className="secondary" disabled={busy} onClick={refresh}>통계 새로고침</button>
    </div>
    {services && <>
      {period==="stats" && services.at && <p className="hint">{time(services.at)} KST 기준</p>}
      {period==="stats" && (!services.at || Date.now()-services.at>180000) && <p className="error">최근 5분 집계가 아직 갱신되지 않았습니다.</p>}
      <p><strong>호출 {sum("total")}건</strong> · 서버 오류 {sum("errors")}건 · 요청 제한 {sum("limited")}건 · 3초 이상 {sum("slow")}건</p>
      <details><summary>함수별 사용량 확인</summary>
        {rows.map(([name,item])=><p key={name} className={period==="stats" && services.issues?.includes(name)?"error":"hint"}>
          <b>{name}</b> · {item.total}건 중 서버 오류 {item.errors}건 · 요청 제한 {item.limited||0}건 · 3초 이상 {item.slow}건</p>)}
        {!rows.length && <p>집계된 요청이 없습니다.</p>}
      </details>
    </>}
    <h3>로그인 및 App Check 오류 기록</h3>
    <p className="hint">최근 48시간 중 브라우저가 회원 인증 후 보고한 최근 30개 항목입니다. 같은 브라우저에서 같은 분에 발생한 동일 단계·유형의 오류는 한 번만 기록합니다. 서버 오류율과 별도로 표시합니다.</p>
    {services && (!services.recent?.length ? <p>접수된 오류 기록이 없습니다.</p> :
      <ul>{services.recent.map(row=><li key={[row.at,row.area,row.reason].join("-")}>
        {time(row.at)} KST · {describe(row)} · {row.count}건
      </li>)}</ul>)}
  </section>;
}
