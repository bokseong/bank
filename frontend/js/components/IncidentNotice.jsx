import { ContactLinks } from "./ContactLinks";
import { codeTopics } from "../app/contactRouting";
import {useEffect,useRef,useState} from 'react';
import {codes,label,loginStages,validCode,ticketPattern} from '../../../functions/bank/bs-codes.js';

export function IncidentNotice(){
  const ref=useRef(null);
  const [item,setItem]=useState(null);
  const [feedback,setFeedback]=useState('');
  useEffect(()=>{
    function show({detail}){
      const {code,ticket,stage}=detail||{};
      if(!validCode(code)||(!detail.login&&codes[code][0]<3))return;
      setFeedback('');
      setItem({code,stage,ticket:ticketPattern.test(ticket)?ticket:''});
    }
    window.addEventListener('festival:incident',show);
    return ()=>window.removeEventListener('festival:incident',show);
  },[]);
  useEffect(()=>{if(item)ref.current.showModal();},[item]);
  if(!item)return null;
  const {code,ticket}=item;
  async function copy(){
    try{await navigator.clipboard.writeText(ticket);setFeedback('문의 번호를 복사했습니다.');}
    catch{setFeedback('위 번호를 길게 눌러 복사하세요.');}
  }
  return <dialog className="legal-modal" ref={ref} aria-labelledby="incident-heading" onClose={e=>{
    if(e.target===ref.current)setItem(null);
  }}>
    <h2 id="incident-heading" style={{wordBreak:"keep-all"}}>{codes[code][1]}</h2>
    {Object.hasOwn(loginStages,item.stage)&&<strong>실패 단계 · {loginStages[item.stage]}</strong>}
    <p>{codes[code][2]}</p>
    <strong>{label(code)}</strong>
    {ticket?<><p>문의 번호 <b>{ticket}</b></p><button type="button" onClick={copy}>문의 번호 복사</button>
      <p role="status">{feedback}</p></>:<p>문의할 때 오류 코드와 발생 시각을 알려 주세요.</p>}
    <ContactLinks issue={codeTopics[code]} />
    <button type="button" className="secondary" onClick={()=>ref.current.close()}>닫기</button>
  </dialog>;
}
