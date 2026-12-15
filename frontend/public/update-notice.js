(()=>{
  const script=document.currentScript;
  const current=script.dataset.release;
  const url=new URL('version.json',script.src);
  let last=0,timer,shown=false;
  async function check(){
    if(shown || document.hidden || navigator.onLine===false || Date.now()-last<60000)return;
    last=Date.now();
    try{
      const response=await fetch(url,{cache:'no-store'});
      if(!response.ok)return;
      const {version}=await response.json();
      if(!version||version===current||shown)return;
      shown=true;
      const bar=document.createElement('aside');
      bar.className='release-notice';
      bar.setAttribute('role','status');
      bar.append('새 버전이 있습니다. 진행 중인 작업을 마친 뒤 새로고침하세요.');
      for(const [text,action] of [['새로고침',()=>location.reload()],['나중에',()=>bar.remove()]]){
        const button=document.createElement('button');
        button.type='button';button.textContent=text;button.onclick=action;bar.append(button);
      }
      document.body.append(bar);
    }catch{/* Keep the current page usable offline. */}
  }
  function schedule(){
    clearTimeout(timer);
    if(!shown&&!document.hidden&&navigator.onLine!==false)
      timer=setTimeout(async()=>{await check();schedule();},300000+Math.random()*30000);
  }
  function resume(){clearTimeout(timer);timer=setTimeout(async()=>{await check();schedule();},Math.random()*5000);}
  document.addEventListener('visibilitychange',resume);
  window.addEventListener('online',resume);
  window.addEventListener('pageshow',e=>{if(e.persisted)resume();});
  schedule();
})();
