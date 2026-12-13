import {useEffect,useState} from "react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";
import {base} from "../app/shared";
import {friendlyError} from "../domain";
import "../../css/banners.css";

const blank={alt:"",boothId:"",start:"",end:"",published:false};
const kst=value=>value==null?"":new Date(value+9*3600000).toISOString().slice(0,16);
const instant=value=>value?Date.parse(value+":00+09:00"):null;

async function compress(file) {
  if(!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size>10000000)
    throw Error("10MB 이하 PNG, JPEG, WebP 이미지를 선택하세요.");
  const image=await createImageBitmap(file);
  try {
    const canvas=document.createElement("canvas");
    const scale=Math.min(1,1440/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    for(const quality of [0.9,0.8,0.7,0.58,0.45]) {
      const jpeg=canvas.toDataURL("image/jpeg",quality).split(",")[1];
      if(jpeg.length<=700000) return jpeg;
    }
    throw Error("파일 크기를 조금 더 줄여 주세요.");
  } finally { image.close(); }
}

export function BannerManager() {
  const [list,setList]=useState(null),[booths,setBooths]=useState([]),[form,setForm]=useState(blank);
  const [busy,setBusy]=useState(true),[notice,setNotice]=useState(""),[error,setError]=useState("");
  const [fileKey,setFileKey]=useState(0);
  const call=httpsCallable(functions,"festivalBanners");
  const change=fields=>setForm(v=>({...v,...fields}));
  function edit(item) {
    setFileKey(n=>n+1);
    setForm(item?{...item,start:kst(item.start),end:kst(item.end)}:blank);
    setNotice("");setError("");
    document.getElementById("banner-form")?.scrollIntoView({block:"center"});
  }
  async function refresh() {
    setBusy(true);setError("");
    try {
      const [current,places]=await Promise.all([call({action:"manage"}),httpsCallable(functions,"listManagedFestivalBooths")()]);
      setList(current.data);setBooths(places.data.booths);
      if(list && current.data.version!==list.version && form.id) {
        setForm(blank);
        setFileKey(n=>n+1);
      }
    } catch(e) {setError(friendlyError(e));}
    finally {setBusy(false);}
  }
  useEffect(()=>{void refresh();},[]);
  async function update(payload) {
    if(busy || !list) return;
    setBusy(true);setError("");setNotice("");
    try {
      const {data}=await call({...payload,version:list.version});
      edit();
      setNotice(data.dirty?"저장했습니다. GitHub Pages 배포가 끝나면 이미지가 반영됩니다.":"저장했습니다.");
      await refresh();
    } catch(e) {setError(friendlyError(e));}
    finally {setBusy(false);}
  }
  async function choose(file) {
    setBusy(true);setError("");change({jpeg:null});
    try {if(file) change({jpeg:await compress(file)});}
    catch(e) {setError(e.message);}
    finally {setBusy(false);}
  }
  function submit(e) {
    e.preventDefault();
    const {id,alt,boothId,published,jpeg}=form,start=instant(form.start),end=instant(form.end);
    if(!id && !jpeg) return setError("배너 이미지를 선택하세요.");
    if(start!=null && end!=null && end<=start) return setError("종료 시간을 시작 시간보다 늦게 설정하세요.");
    void update({action:"save",id:id || "",alt,boothId,published,start,end,jpeg:jpeg || ""});
  }
  return <section className="panel banner-manager">
    <p className="hint">이미지는 GitHub Pages에서 제공하며 재배포용 압축본을 서버에 보관합니다. 비공개는 홈에서만 숨깁니다. 업로드한 이미지 주소는 누구나 열 수 있으니 공개 가능한 자료만 올려 주세요.</p>
    {list?.version===0 && <p>첫 배너를 저장하면 기존 예시 배너가 사라집니다.</p>}
    {list?.pending && <p role="status">이미지 배포 대기 중 · 새로고침으로 확인하세요.</p>}
    <form id="banner-form" onSubmit={submit}>
      <fieldset disabled={busy || !list}>
        <legend>{form.id ? "배너 수정 · "+form.id : "새 배너 등록"}</legend>
        <label>이미지 · 정사각형 권장<input key={fileKey} type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>choose(e.target.files[0])}/></label>
        {(form.jpeg || form.image) && <img alt="배너 미리보기" src={form.jpeg?"data:image/jpeg;base64,"+form.jpeg:base+form.image}/>}
        <label>배너 설명<input value={form.alt} required maxLength={100} onChange={e=>change({alt:e.target.value})}/></label>
        <label>부스 바로가기<select value={form.boothId} onChange={e=>change({boothId:e.target.value})}>
          <option value="">연결 안 함</option>
          {booths.map(b=><option key={b.id} value={b.id}>{b.name || b.id}{b.roomId?" · "+b.roomId:""}</option>)}
        </select></label>
        <p className="hint">한국 시각 기준입니다. 비우면 해당 시간 제한이 없습니다.</p>
        <label>노출 시작<input type="datetime-local" value={form.start} onChange={e=>change({start:e.target.value})}/></label>
        <label>노출 종료<input type="datetime-local" value={form.end} onChange={e=>change({end:e.target.value})}/></label>
        <label><input type="checkbox" checked={form.published} onChange={e=>change({published:e.target.checked})}/> 홈에 공개</label>
        <div className="banner-actions"><button>{form.id?"수정 저장":"배너 등록"}</button>
          {form.id && <button type="button" className="secondary" onClick={()=>edit()}>수정 취소</button>}</div>
      </fieldset>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="banner-actions"><h3>노출 순서</h3><button className="secondary" disabled={busy} onClick={refresh}>새로고침</button></div>
    {list?.items.map((item,i)=><article key={item.id}>
      {item.image && <img alt="" src={base+item.image}/>}
      <strong>{i+1}. {item.alt}</strong>
      <small>{item.published?"공개":"비공개"}{!item.image?" · 배포 대기":""} · {booths.find(b=>b.id===item.boothId)?.name || "연결 없음"}</small>
      <small>{kst(item.start).replace("T"," ") || "시작 제한 없음"} ~ {kst(item.end).replace("T"," ") || "종료 제한 없음"}</small>
      <div className="banner-actions">
        <button className="secondary" disabled={busy || !i || !!form.id} onClick={()=>update({action:"move",id:item.id,direction:-1})}>위로</button>
        <button className="secondary" disabled={busy || i===list.items.length-1 || !!form.id} onClick={()=>update({action:"move",id:item.id,direction:1})}>아래로</button>
        <button disabled={busy} onClick={()=>edit(item)}>수정</button>
        <button className="danger" disabled={busy || !!form.id} onClick={()=>{if(window.confirm(item.alt+" 배너를 삭제할까요?")) void update({action:"delete",id:item.id});}}>삭제</button>
      </div>
    </article>)}
  </section>;
}
