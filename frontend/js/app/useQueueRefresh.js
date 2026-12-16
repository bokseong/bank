import {useEffect,useRef,useState} from 'react';
import {doc,onSnapshot} from 'firebase/firestore';
import { db } from "../firestoreClient";

export function useQueueRefresh({scope,uid,revision=0,load}){
  const [info,setInfo]=useState({});
  const fn=useRef(load), manual=useRef(null);
  fn.current=load;
  useEffect(()=>{
    let live=true,busy=false,again=false,timer,errors=0,last=0,first=true,watching=true;
    const path=scope?['reservation',scope,'signals','queue']:['reservation','_alerts','customerSignals',uid];
    const available=()=>live&&!document.hidden&&navigator.onLine!==false;
    const report=patch=>live&&setInfo(current=>({...current,...patch}));
    function schedule(ms){
      clearTimeout(timer);
      if(available()) timer=setTimeout(refresh,ms);
    }
    function changed(){
      if(!available())return;
      if(busy){again=true;return;}
      // Do not postpone a scheduled refresh indefinitely on a busy booth.
      const delay=Math.max(300,last+2000-Date.now())+Math.random()*650;
      if(!timerDue || timerDue>Date.now()+delay){
        timerDue=Date.now()+delay;
        schedule(delay);
      }
    }
    let timerDue=0;
    async function refresh(){
      clearTimeout(timer);timerDue=0;
      if(!available()){report({offline:navigator.onLine===false});return;}
      if(busy){again=true;return;}
      busy=true;last=Date.now();
      let active=true;
      try{
        active=await fn.current(()=>live);
        errors=0;report({updated:Date.now(),failed:false,offline:false});
      }catch{
        errors++;report({failed:true});
      }finally{
        busy=false;
        if(live){
          const delay=errors?Math.min(60000,4000*2**(errors-1)):scope?(watching?60000:15000):active||!watching?30000:120000;
          if(again&&!errors)changed();
          else schedule(delay*(0.9+Math.random()*0.2));
          again=false;
        }
      }
    }
    function resume(){
      clearTimeout(timer);timerDue=0;
      if(available())schedule(350+Math.random()*2400);
      else if(navigator.onLine===false)report({offline:true});
    }
    manual.current=refresh;
    setInfo({});
    const stop=onSnapshot(doc(db,...path),snapshot=>{
      if(snapshot.metadata?.fromCache)return;
      if(!first)changed();
      first=false;
    },()=>{watching=false;report({fallback:true});resume();});
    void refresh();
    window.addEventListener('online',resume);
    window.addEventListener('offline',resume);
    document.addEventListener('visibilitychange',resume);
    return ()=>{
      live=false;stop();clearTimeout(timer);
      window.removeEventListener('online',resume);
      window.removeEventListener('offline',resume);
      document.removeEventListener('visibilitychange',resume);
    };
  },[scope,uid,revision]);
  const time=info.updated?'최근 갱신 '+new Date(info.updated).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul'})+' KST':'';
  const note=info.offline?'연결이 끊겼습니다. 마지막 조회 내용입니다.':info.failed?'갱신 실패 · 다시 확인 중입니다.':info.fallback?'주기적으로 조회 중입니다.':'';
  return {refresh:()=>manual.current?.(),text:[note,time].filter(Boolean).join(' · '),stale:info.failed||info.offline};
}
