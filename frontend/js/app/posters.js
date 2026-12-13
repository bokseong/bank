import {useEffect,useState} from "react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";

// Only before the first managed banner. Deleting the last one leaves the home empty.
const samples = [
  { image: "posters/sample-1.svg", alt: "학생회 부스 메뉴 예약 오픈", href: "reservation/" },
  { image: "posters/sample-2.svg", alt: "2학년 3반 분식집 떡볶이", href: "festival/" },
  { image: "posters/sample-3.svg", alt: "1학년 5반 방탈출 카페", href: "festival/" },
  { image: "posters/sample-4.svg", alt: "학생회 폐막 공연 안내" },
];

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
        setItems(data.initialized?data.items:samples);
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
