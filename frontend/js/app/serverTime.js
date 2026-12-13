import {useEffect, useState} from "react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";

let offset, syncing;
export const serverTime=()=>offset==null ? Date.now() : offset+performance.now();

export function syncClock() {
  if (syncing) return syncing;
  const start=performance.now();
  syncing=httpsCallable(functions,"waitAlertSettings")({action:"clock"}).then(({data})=>{
    const end=performance.now();
    if(Number.isFinite(data?.serverNow)) offset=data.serverNow-end+Math.min(500,(end-start)/2);
  }).catch(()=>{}).finally(()=>{ syncing=null; });
  return syncing;
}

// The deadline always comes from the server. Re-sample after a sleeping tab
// returns, since performance.now() can pause while a phone is asleep.
export function useServerTimer(active=true) {
  const [,setNow]=useState(serverTime);
  useEffect(()=>{
    if(!active) return;
    let live=true;
    const tick=()=>{ if(live) setNow(serverTime()); };
    function refresh(){ if(!document.hidden) syncClock().then(tick); }
    tick();
    refresh();
    const timer=setInterval(tick,500);
    const resync=setInterval(refresh,60000);
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("online",refresh);
    return ()=>{live=false;clearInterval(timer);clearInterval(resync);
      document.removeEventListener("visibilitychange",refresh);
      window.removeEventListener("online",refresh);};
  },[active]);
  // A newly issued order can arrive between ticks. Read the clock on this
  // render too, otherwise the first frame can show an extra second.
  return serverTime();
}
