import {bannerPath} from "../../../functions/bank/banner-path.js";
import {useEffect,useState} from "react";
import {httpsCallable} from "firebase/functions";
import {functions} from "../firebase";
import {base} from "../app/shared";
import {friendlyError} from "../domain";
import "../../css/banners.css";

const blank={filename:"",alt:"",boothId:"",start:"",end:"",published:false};
const kst=value=>value==null?"":new Date(value+9*3600000).toISOString().slice(0,16);
const instant=value=>value?Date.parse(value+":00+09:00"):null;

export function BannerManager() {
  const [list,setList]=useState(null),[booths,setBooths]=useState([]),[form,setForm]=useState(blank);
  const [busy,setBusy]=useState(true),[notice,setNotice]=useState(""),[error,setError]=useState("");
  const [preview,setPreview]=useState("");
  const image=bannerPath(form.filename.trim());
  const call=httpsCallable(functions,"festivalBanners");
  const change=fields=>setForm(v=>({...v,...fields}));
  function edit(item) {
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
      }
    } catch(e) {setError(friendlyError(e));}
    finally {setBusy(false);}
  }
  useEffect(()=>{void refresh();},[]);
  async function update(payload) {
    if(busy || !list) return;
    setBusy(true);setError("");setNotice("");
    try {
      await call({...payload,version:list.version});
      edit();
      setNotice("저장했습니다.");
      await refresh();
    } catch(e) {setError(friendlyError(e));}
    finally {setBusy(false);}
  }
  function submit(e) {
    e.preventDefault();
    const {id,alt,boothId,published,filename}=form,start=instant(form.start),end=instant(form.end);
    if(!image) return setError("PNG, JPEG, WebP 파일명을 입력하세요.");
    if(published && preview!==image) return setError("미리보기가 표시된 뒤 공개할 수 있습니다.");
    if(start!=null && end!=null && end<=start) return setError("종료 시간을 시작 시간보다 늦게 설정하세요.");
    void update({action:"save",id:id || "",alt,boothId,published,start,end,filename:filename.trim()});
  }
  return <section className="panel banner-manager">
    <p className="hint"><a href="https://github.com/bokseong/bank/tree/main/frontend/public/posters" target="_blank" rel="noopener noreferrer">GitHub의 frontend/public/posters</a>에 이미지를 올린 후 Pages 배포가 끝나면 파일명을 입력하세요. 비공개로 바꾸거나 배너를 삭제해도 GitHub 파일은 공개됩니다.</p>
    <form id="banner-form" onSubmit={submit}>
      <fieldset disabled={busy || !list}>
        <legend>{form.id ? "배너 수정 · "+form.id : "새 배너 등록"}</legend>
        <label>GitHub 파일명<input required placeholder="축제 안내.png" value={form.filename} onChange={e=>change({filename:e.target.value})}/></label>
        {image && <img key={image} alt="배너 미리보기" src={base+image} onLoad={()=>setPreview(image)} onError={()=>setPreview("!"+image)}/>}
        {preview==="!"+image && <p role="alert">이미지를 찾을 수 없습니다. 파일명과 Pages 배포 상태를 확인해 주세요.</p>}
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
      <small>{item.published?"공개":"비공개"} · {item.filename} · {booths.find(b=>b.id===item.boothId)?.name || "연결 없음"}</small>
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
