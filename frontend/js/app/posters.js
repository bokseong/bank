import {useEffect,useState} from "react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";

export function usePosters() {
  const [items,setItems]=useState([]);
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
        if(data.nextChange) delay=Math.min(delay,Math.max(200,data.nextChange-data.serverNow));
      } catch {
        if(closed || id!==request) return;
        setItems(prev=>prev.filter(p=>!p.end || p.end>performance.now()+anchor));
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
