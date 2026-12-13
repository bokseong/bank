import {useEffect,useRef,useState} from "react";
import {Bell, X} from "lucide-react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";
import {base} from "../app/shared";
import {serverTime} from "../app/serverTime";
import "../../css/inbox.css";

const date=new Intl.DateTimeFormat("ko-KR",{timeZone:"Asia/Seoul",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});

export function Inbox({uid,announcement}) {
  const dialog=useRef(), loading=useRef(null);
  const [items,setItems]=useState([]),[error,setError]=useState(false);
  async function refresh(read) {
    if(loading.current) {
      if(!read) return;
      await loading.current.catch(()=>{});
    }
    try {
      loading.current=httpsCallable(functions,"waitAlertSettings")({action:"inbox",uid,...(read ? {read} : {})});
      const {data}=await loading.current;
      setItems(data.items || []);
      setError(false);
    } catch { setError(true); }
    finally { loading.current=null; }
  }
  useEffect(()=>{
    const sync=()=>{ if(!document.hidden) void refresh(); };
    sync();
    const timer=setInterval(sync,60000);
    document.addEventListener("visibilitychange",sync);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",sync);};
  },[uid]);
  const unread=items.filter(n=>!n.read);
  return <>
    <button type="button" className="secondary inbox-bell" aria-label={"알림함 · 읽지 않은 알림 "+unread.length+"개"}
      onClick={()=>{dialog.current.showModal();void refresh();}}>
      <Bell size={20}/>{unread.length>0 && <b>{unread.length}</b>}
    </button>
    <dialog className="pay-inbox" ref={dialog} aria-label="내 알림함" onClick={e=>{if(e.target===dialog.current) dialog.current.close();}}>
      <section>
        <div><strong>내 알림함</strong>
          <button className="secondary" type="button" onClick={()=>dialog.current.close()} aria-label="닫기"><X size={18}/></button></div>
        <div><small>최근 40건 · 한국 시각</small>
          {unread.length>0 && <button className="secondary" onClick={()=>refresh(unread.map(i=>i.id))}>모두 읽음</button>}</div>
        {error && <button className="secondary" onClick={()=>refresh()}>알림을 불러오지 못했어요. 다시 시도</button>}
        {announcement && <p><b>운영 공지</b> {announcement}</p>}
        {!items.length && !error && <p>아직 받은 알림이 없습니다.</p>}
        {items.map(item=><article key={item.id}>
          <small>{date.format(item.at)}{item.until && item.until<=serverTime() ? " · 기한 지남" : ""}</small>
          <a href={base+item.page}>{item.title} ›</a>
          <span>{item.body}</span>
          {!item.read && <button type="button" className="secondary" onClick={()=>refresh([item.id])}>읽음 처리</button>}
        </article>)}
      </section>
    </dialog>
  </>;
}
