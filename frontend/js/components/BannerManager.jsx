import {useEffect,useState} from "react";
import {httpsCallable} from '../app/deviceCall';
import {functions} from "../firebase";
import {base} from "../app/shared";
import {friendlyError} from "../domain";
import "../../css/banners.css";

const blank={image:"",imageData:null,alt:"",boothId:"",start:"",end:"",published:false};
const kst=value=>value==null?"":new Date(value+9*3600000).toISOString().slice(0,16);
const instant=value=>value?Date.parse(value+":00+09:00"):null;

const source=image=>!image || image.startsWith("https://") || image.startsWith("data:") ? image : base+image;

function ImageInput({onChange,required}) {
  const [error,setError]=useState("");
  function choose(event) {
    const input=event.target,file=input.files?.[0];
    setError("");
    onChange(null);
    if(!file) return;
    if(!["image/png","image/jpeg","image/webp"].includes(file.type) || file.size>5*1024*1024){
      input.value="";
      return setError("5MB 이하의 PNG, JPEG, WebP 파일을 선택하세요.");
    }
    const reader=new FileReader();
    reader.onload=()=>{if(input.isConnected && input.files[0]===file) onChange(reader.result);};
    reader.onerror=()=>setError("파일을 읽지 못했습니다.");
    reader.readAsDataURL(file);
  }
  return <>
    <label>배너 이미지<input type="file" required={required} accept="image/png,image/jpeg,image/webp" onChange={choose}/></label>
    <small>정사각형 권장 · PNG, JPEG, WebP · 최대 5MB, 1,600만 화소</small>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}

export function BoothBanner({boothId}) {
  const [image,setImage]=useState(null),[ready,setReady]=useState(false),[alt,setAlt]=useState("");
  const [preferredTime,setPreferredTime]=useState("");
  const [busy,setBusy]=useState(true),[pending,setPending]=useState(null),[message,setMessage]=useState("");
  const call=httpsCallable(functions,"festivalBanners");
  async function load(){
    setBusy(true);setMessage("");
    try {setPending((await call({action:"mine",boothId})).data.pending);}
    catch(e){setMessage(friendlyError(e));}
    finally {setBusy(false);}
  }
  useEffect(()=>{
    void load();
    if(location.hash==="#banner")document.getElementById("banner")?.scrollIntoView({block:"center"});
  },[boothId]);
  async function submit(e){
    e.preventDefault();
    if(busy || !ready || !image || !alt.trim()) return;
    setBusy(true);
    try {
      const {data}=await call({action:"submit",boothId,alt,preferredTime:preferredTime.trim(),imageData:image.split(",")[1]});
      setPending({image,alt,preferredTime:preferredTime.trim(),revision:data.revision,canCancel:true});
      setPreferredTime("");setAlt("");setImage(null);setReady(false);setMessage("승인을 요청했습니다.");
    } catch(e){setMessage(friendlyError(e));}
    finally {setBusy(false);}
  }
  async function cancel(){
    if(busy || !pending?.canCancel || !window.confirm("배너 신청을 취소하고 이미지를 삭제할까요?"))return;
    setBusy(true);
    try{
      await call({action:"cancel",boothId,revision:pending.revision});
      setPending(null);setMessage("배너 신청을 취소했습니다.");
    }catch(e){setMessage(friendlyError(e));}
    finally{setBusy(false);}
  }
  return <section id="banner" className="bm-card banner-manager">
    <h3>홈 배너 신청</h3>
    <p className="hint">부스당 한 건씩 신청할 수 있습니다. 승인 후 관리자가 공개하면 홈에 표시됩니다.</p>
    {pending ? <article><strong>승인 대기 중 · {pending.alt}</strong><img alt={pending.alt} src={pending.image}/>
      {pending.preferredTime && <p>희망 노출 시간대 · {pending.preferredTime}</p>}
      {pending.canCancel && <button type="button" className="danger" disabled={busy} onClick={cancel}>신청 취소</button>}
    </article> :
      <form onSubmit={submit}><fieldset disabled={busy}>
        <ImageInput required onChange={value=>{setImage(value);setReady(false);}}/>
        {image && <img src={image} alt="신청 이미지 미리보기" onLoad={()=>setReady(true)} onError={()=>setMessage("이미지를 읽을 수 없습니다.")}/>}
        <label>배너 설명<input required maxLength={100} value={alt} onChange={e=>setAlt(e.target.value)}/></label>
        <label>희망 노출 시간대 (선택)
          <input maxLength={100} placeholder="예) 점심시간 12시~13시" value={preferredTime} onChange={e=>setPreferredTime(e.target.value)}/>
          <small>실제 노출 시간은 관리자가 정합니다.</small>
        </label>
        <button disabled={!ready || !alt.trim()}>승인 요청</button>
      </fieldset></form>}
    <p role="status">{busy?"처리 중입니다.":message}</p>
    <button type="button" disabled={busy} className="secondary" onClick={load}>신청 상태 새로고침</button>
  </section>;
}

function Review({item,name,busy,update}) {
  const [start,setStart]=useState(""),[end,setEnd]=useState(""),[ready,setReady]=useState(false);
  const [reason,setReason]=useState(""),[rejecting,setRejecting]=useState(false);
  const invalid=start && end && end<=start;
  function decide(action) {
    if(window.confirm(name+" 배너를 "+(action==="approve"?"승인하고 비공개로 저장할까요?":"반려하고 이미지를 삭제할까요?")))
      update({action,boothId:item.boothId,revision:item.revision,...(action==="reject"
        ? {reason:reason.trim()} : {start:instant(start),end:instant(end)})});
  }
  return <article>
    <strong>{name} · {item.boothId}</strong>
    <a href={item.image} target="_blank" rel="noreferrer"><img src={item.image} alt={item.alt} onLoad={()=>setReady(true)}/> 크게 보기</a>
    <p>{item.alt}</p>
    <p><b>희망 노출 시간대</b> · {item.preferredTime || "지정하지 않음"}</p>
    {rejecting ? <>
      <label>반려 사유 (필수)
        <textarea rows={3} required maxLength={200} value={reason} onChange={e=>setReason(e.target.value)}
          placeholder="신청자에게 수정할 내용을 알려 주세요."/>
      </label>
      <div className="banner-actions">
        <button className="secondary" disabled={busy} onClick={()=>setRejecting(false)}>돌아가기</button>
        <button className="danger" disabled={busy || !reason.trim()} onClick={()=>decide("reject")}>반려 및 알림</button>
      </div>
    </> : <>
    <label>노출 시작<input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label>
    <label>노출 종료<input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label>
    {invalid && <p role="alert">종료 시간을 시작 시간 이후로 설정하세요.</p>}
    <div className="banner-actions">
      <button disabled={busy || !ready || !!invalid} onClick={()=>decide("approve")}>승인 후 비공개</button>
      <button disabled={busy} className="danger" onClick={()=>setRejecting(true)}>반려 사유 입력</button>
    </div>
    </>}
  </article>;
}

export function BannerManager() {
  const [list,setList]=useState(null),[booths,setBooths]=useState([]),[form,setForm]=useState(blank);
  const [busy,setBusy]=useState(true),[notice,setNotice]=useState(""),[error,setError]=useState("");
  const [preview,setPreview]=useState("");
  const image=source(form.image);
  const [uploadKey,setUploadKey]=useState(0);
  const call=httpsCallable(functions,"festivalBanners");
  const change=fields=>setForm(v=>({...v,...fields}));
  function edit(item) {
    setUploadKey(n=>n+1);setPreview("");
    setForm(item?{...item,start:kst(item.start),end:kst(item.end)}:blank);
    setNotice("");setError("");
    document.getElementById("banner-form")?.scrollIntoView({block:"center"});
  }
  async function refresh() {
    setBusy(true);setError("");
    try {
      const current=await call({action:"manage"});
      setList(current.data);setBooths(current.data.booths || []);
      if(list && current.data.version!==list.version && form.id) {
        setUploadKey(n=>n+1);setPreview('');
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
      setNotice(payload.action==="approve"?"승인했습니다. 노출 순서에서 ‘홈에 공개’를 눌러 주세요.":"저장했습니다.");
      await refresh();
    } catch(e) {setError(friendlyError(e));}
    finally {setBusy(false);}
  }
  function submit(e) {
    e.preventDefault();
    const {id,alt,boothId,published,imageData}=form,start=instant(form.start),end=instant(form.end);
    if(!image) return setError("이미지를 선택하세요.");
    if(preview!==image) return setError("미리보기가 표시된 뒤 저장할 수 있습니다.");
    if(start!=null && end!=null && end<=start) return setError("종료 시간을 시작 시간보다 늦게 설정하세요.");
    void update({action:"save",id:id || "",alt,boothId,published,start,end,...(imageData?{imageData}:{})});
  }
  return <section className="panel banner-manager">
    <h3>부스 배너 승인 대기 · {list?.submissions?.length || 0}건</h3>
    <p className="hint">승인한 배너는 비공개로 저장됩니다. 아래 노출 순서에서 공개 여부를 선택하세요. 노출 시간은 한국 시각 기준입니다.</p>
    {notice && <p role="status">{notice}</p>}
    {list?.submissions?.map(item=><Review key={item.boothId+":"+item.revision} item={item}
      name={booths.find(b=>b.id===item.boothId)?.name || "부스 확인 필요"} busy={busy} update={update}/>)}
    <form id="banner-form" onSubmit={submit}>
      <fieldset disabled={busy || !list}>
        <legend>{form.id ? "배너 수정 · "+form.id : "새 배너 등록"}</legend>
        <ImageInput key={"input-"+uploadKey} required={!form.id} onChange={value=>{
          setPreview("");change({image:value || "",imageData:value?.split(",")[1] || null});
        }}/>
        {image && <img key={"preview-"+uploadKey} alt="배너 미리보기" src={image} onLoad={()=>setPreview(image)} onError={()=>setPreview("!"+image)}/>}
        {preview==="!"+image && <p role="alert">이미지를 불러올 수 없습니다. 파일을 다시 선택하거나 새로고침하세요.</p>}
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
    <div className="banner-actions"><h3>노출 순서</h3><button className="secondary" disabled={busy} onClick={refresh}>새로고침</button></div>
    {list?.items.map((item,i)=><article key={item.id}>
      {item.image && <img alt="" src={source(item.image)}/>}
      <strong>{i+1}. {item.alt}</strong>
      <small>{item.published?"공개":"비공개"} · {item.filename || "Storage"} · {booths.find(b=>b.id===item.boothId)?.name || "연결 없음"}</small>
      <small>{kst(item.start).replace("T"," ") || "시작 제한 없음"} ~ {kst(item.end).replace("T"," ") || "종료 제한 없음"}</small>
      <button className={item.published?"secondary":""} disabled={busy || !!form.id}
        onClick={()=>update({action:"publish",id:item.id,published:!item.published})}>
        {item.published?"비공개로 전환":"홈에 공개"}
      </button>
      <div className="banner-actions">
        <button className="secondary" disabled={busy || !i || !!form.id} onClick={()=>update({action:"move",id:item.id,direction:-1})}>위로</button>
        <button className="secondary" disabled={busy || i===list.items.length-1 || !!form.id} onClick={()=>update({action:"move",id:item.id,direction:1})}>아래로</button>
        <button disabled={busy} onClick={()=>edit(item)}>수정</button>
        <button className="danger" disabled={busy || !!form.id} onClick={()=>{if(window.confirm(item.alt+" 배너를 삭제할까요?")) void update({action:"delete",id:item.id});}}>삭제</button>
      </div>
    </article>)}
  </section>;
}
