import {useEffect,useState} from "react";
import {httpsCallable} from './deviceCall';
import {functions} from "../firebase";

const COUNT_KEY="home:poster-count";
export function savedPosterCount() {
  try { return Number(localStorage.getItem(COUNT_KEY)) || 0; } catch { return 0; }
}

// 첫 응답이 오기 전에는 null을 돌려준다.
export function usePosters() {
  const [items,setItems]=useState(null);
  useEffect(()=>{
    let timer,closed=false,request=0;
    let anchor=0;
    const reload=async()=>{
      const id=++request;
      clearTimeout(timer);
      if(document.hidden) return;
      let delay=60000;
      try {
        const {data}=await httpsCallable(functions,"festivalBanners")({action:"list"});
        if(closed || id!==request) return;
        anchor=data.serverNow-performance.now();
        setItems(data.items || []);
        try { localStorage.setItem(COUNT_KEY,String(data.items?.length || 0)); } catch {}
        if(data.nextChange) delay=Math.min(delay,Math.max(200,data.nextChange-data.serverNow));
      } catch {
        if(closed || id!==request) return;
        setItems(prev=>(prev || []).filter(p=>!p.end || p.end>performance.now()+anchor));
        delay=15000;
      }
      timer=setTimeout(reload,delay);
    };
    void reload();
    document.addEventListener("visibilitychange",reload);
    return ()=>{closed=true;clearTimeout(timer);document.removeEventListener("visibilitychange",reload);};
  },[]);
  return items;
}
