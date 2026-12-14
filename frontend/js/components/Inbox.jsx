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
  const [saving,setSaving]=useState(false);
  async function refresh(change) {
    if(loading.current && !change) return;
    if(change) setSaving(true);
    // Queue changes behind any refresh. Keep the IDs captured at click time.
    const pending=Promise.resolve(loading.current).catch(()=>{}).then(()=>
      httpsCallable(functions,"waitAlertSettings")({action:"inbox",uid,...change}));
    loading.current=pending;
    try {
      const {data}=await pending;
      if(loading.current!==pending) return;
      setItems(data.items || []);
      setError(change?.clear && data.items?.some(n=>change.clear.includes(n.id)) ? "삭제하지 못했어요." : false);
    } catch {
      if(loading.current===pending) setError(change?.clear ? "삭제하지 못했어요." : "알림을 불러오지 못했어요.");
    } finally {
      if(loading.current===pending) {loading.current=null;setSaving(false);}
    }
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
      <Bell size={18} aria-hidden="true"/><small aria-hidden="true">알림</small>{unread.length>0 && <b>{unread.length}</b>}
    </button>
    <dialog className="pay-inbox" ref={dialog} aria-label="내 알림함" onClick={e=>{if(e.target===dialog.current) dialog.current.close();}}>
      <section>
        <div><strong>내 알림함</strong>
          <button className="secondary" type="button" onClick={()=>dialog.current.close()} aria-label="닫기"><X size={18}/></button></div>
        <div><small>최근 40건 · 한국 시각</small>
          {items.length>0 && <button type="button" className="secondary" disabled={saving}
            onClick={()=>refresh({clear:items.map(i=>i.id)})}>전체 확인 및 삭제</button>}</div>
        {error && <button type="button" className="secondary" disabled={saving} onClick={()=>refresh()}>{error} 새로고침</button>}
        {announcement && <p><b>운영 공지</b> {announcement}</p>}
        {!items.length && !error && <p role="status">받은 알림이 없습니다.</p>}
        {items.map(item=><article key={item.id}>
          <small>{date.format(item.at)}{item.until && item.until<=serverTime() ? " · 기한 지남" : ""}</small>
          <a href={base+item.page}>{item.title} ›</a>
          <span>{item.body}</span>
          {!item.read && <button type="button" className="secondary" disabled={saving} onClick={()=>refresh({read:[item.id]})}>읽음 처리</button>}
        </article>)}
      </section>
    </dialog>
  </>;
}
