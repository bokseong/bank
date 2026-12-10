import { BoothEditor } from '../components/BoothEditor';
import { useEffect, useRef, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { QRCodeSVG } from 'qrcode.react';
import { auth, functions } from '../firebase';
import { base, googleProvider, githubProvider } from '../app/shared';
import { makePaymentUrl } from '../qr';

const desk = async (action, data = {}) => (await httpsCallable(functions, 'festivalDesk')({action, ...data})).data;
async function loadProducts(boothId) {
  if (boothId !== 'council') return (await desk('products',{boothId})).products;
  const {data} = await httpsCallable(functions,'getPublicSettings')();
  return data.menus.map(menu=>({...menu,soldOut:!!(menu.paused || data.breakActive)}));
}
const statusText = {waiting:'대기', called:'호출', held:'보류', preparing:'예약 준비 중', ready:'준비 완료', picked_up:'수령 완료', cancelled:'취소'};

export function FestivalDesk({profile, managementPage = false, shopHome = false}) {
  const {role, boothSession} = profile;
  const [choices,setChoices] = useState(null), [choice,setChoice] = useState('');
  const [rows,setRows] = useState([]), [products,setProducts] = useState([]), [sales,setSales] = useState(null);
  const [message,setMessage] = useState(''), [busy,setBusy] = useState(false), [qr,setQr] = useState('');
  const [editingProducts,setEditingProducts] = useState(false);
  const [challenge,setChallenge] = useState('');
  const [challengeAttempt,retryChallenge] = useState(0);
  const [challengeFailed,setChallengeFailed] = useState(false);
  const preparing = useRef(Promise.resolve());
  const entering = useRef(false);
  const [password,setPassword] = useState(''), [minutes,setMinutes] = useState(10);
  const boothId = boothSession?.boothId || choice || (role === 'field_admin' ? profile.workBooth : '');
  const council = boothId === 'council';
  const isManager = !!boothSession || role === 'admin1';
  const assignedWorker = role === 'field_admin' && boothId === profile.workBooth;
  const canConfigureQr = isManager || role === 'field_admin';
  const canIssueQr = isManager || assignedWorker;
  const [qrSettings, setQrSettings] = useState(null);
  const qrEnabled = qrSettings?.boothId === boothId ? qrSettings.enabled : null;
  const [quantities,setQuantities] = useState({});
  const productKey = (p,index) => JSON.stringify([boothId,index,p.name,p.price]);
  const items = products.map((p,index) => ({
    index,name:p.name,price:p.price,quantity:Number(quantities[productKey(p,index)] || 0),
  })).filter(line => line.quantity > 0 && !products[line.index].soldOut && line.price > 0);
  const total = items.reduce((sum,line) => sum + line.price * line.quantity, 0);
  async function issuePaymentQr() {
    setQr('');
    const order = council
      ? (await httpsCallable(functions,'issueCouncilOnsiteOrder',{limitedUseAppCheckTokens:true})({
          items:items.map(line=>({menuId:products[line.index].id,quantity:line.quantity})),
        })).data
      : await desk('order',{boothId,items});
    setQr({value:order.paymentUrl || makePaymentUrl(order),name:total.toLocaleString('ko-KR')+'원'});
    setQuantities({});
  }
  async function changeQrSetting(enabled) {
    const result = await desk('setOnsiteQrEnabled',{boothId,enabled});
    setQrSettings({boothId,enabled:result.enabled});
    setQr('');
    setMessage(result.enabled ? '현장 QR 결제를 허용했습니다.' : '현장 QR 결제를 중지했습니다.');
  }
  useEffect(() => {
    let current = true;
    const loadChoices = role === 'field_admin'
      ? httpsCallable(functions,'listFestivalBooths')().then(result=>result.data)
      : desk('choices');
    loadChoices.then(data => {
      if (!current) return;
      const list = data.booths.filter(booth=>booth.id !== 'council');
      if (role === 'field_admin' && profile.workBooth && profile.workBooth !== 'council' && !list.some(booth=>booth.id === profile.workBooth)) {
        list.unshift({id:profile.workBooth,name:'현재 근무 부스'});
      }
      if (role === 'admin1' || role === 'field_admin') list.push({id:'council',name:'학생회 부스'});
      setChoices(list);
      setChoice(role === 'field_admin' && profile.workBooth ? profile.workBooth : list[0]?.id || '');
    }).catch(e => { if (current) setMessage(e.message); });
    return () => { current = false; };
  }, [role, profile.workBooth]);
  useEffect(() => {
    if (!boothId || !canConfigureQr) return;
    let current = true;
    desk('onsiteQrSettings',{boothId}).then(result => {
      if (current) setQrSettings({boothId,enabled:result.enabled});
    }).catch(error => { if (current) setMessage(error.message); });
    return () => { current = false; };
  }, [boothId, canConfigureQr]);
  useEffect(() => {
    if (!canIssueQr || !boothId || editingProducts || !qrEnabled) return;
    let current = true;
    loadProducts(boothId).then(data => { if (current) setProducts(data); })
      .catch(error => { if (current) setMessage(error.message); });
    return () => { current = false; };
  }, [canIssueQr, boothId, editingProducts, qrEnabled]);
  useEffect(() => {
    if (role !== 'booth_rep' || boothSession || !choice) return;
    let current = true;
    let readyTimer, refreshTimer;
    setChallenge('');
    setChallengeFailed(false);
    // Serialize booth changes so a slow request cannot overwrite the selected booth's challenge.
    preparing.current = preparing.current.then(async () => {
      if (!current) return;
      await desk('challenge', {boothId:choice});
      if (!current) return;
      // Firebase auth_time uses whole seconds. Make the next sign-in provably newer.
      readyTimer = setTimeout(() => setChallenge(choice), 1000);
      refreshTimer = setTimeout(() => {
        if (!entering.current) retryChallenge(n => n + 1);
      }, 240000);
    }).catch(error => {
      if (current) { setChallengeFailed(true); setMessage(error.message); }
    });
    return () => { current = false; clearTimeout(readyTimer); clearTimeout(refreshTimer); };
  }, [role, boothSession, choice, challengeAttempt]);

  async function run(work) {
    if (busy) return;
    setBusy(true); setMessage('');
    try { await work(); } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }
  async function enter() {
    if (entering.current || challenge !== boothId) return;
    entering.current = true;
    try {
      const user = auth.currentUser, provider = user?.providerData[0]?.providerId;
      if (provider === 'password') {
        await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email,password));
      } else if (provider === 'google.com' || provider === 'github.com') {
        await reauthenticateWithPopup(user,provider === 'google.com' ? googleProvider : githubProvider);
      } else throw new Error('이 계정의 로그인 방식은 재인증을 지원하지 않습니다.');
      await user.getIdToken(true);
      await desk('enter',{boothId});
      location.assign(base+'index.html');
    } catch (error) {
      setChallenge('');
      retryChallenge(n => n + 1);
      throw error;
    } finally {
      setPassword('');
      entering.current = false;
    }
  }
  async function queue() { setRows((await desk('queue',{boothId})).rows); }
  const councilFront = council && new Set(rows.filter(row => row.status !== 'held').slice(0,10).map(row => row.id));
  async function catalog() { setProducts(await loadProducts(boothId)); }
  if (['shop','deposit_checker'].includes(role)) return null;
  return <section className={shopHome ? "panel booth-management shop-home" : managementPage ? (boothSession ? "panel booth-management shop-home" : "panel booth-management") : "panel"}>{shopHome ? <h1>{choices?.find(b => b.id === boothId)?.name || '담당 부스'} 상점 홈</h1> : managementPage ? <h1>부스 관리</h1> : <h2>{boothSession ? '부스 대표 상점 모드' : '부스 운영'}</h2>}<fieldset disabled={busy}>
    {['booth_rep','admin1','field_admin'].includes(role) && !boothSession && <label>담당 부스<select value={choice} onChange={e=>{setChoice(e.target.value);setChallenge('');setRows([]);setProducts([]);setSales(null);setQr('');setQuantities({});setEditingProducts(false);}}>
      {choices?.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
    {managementPage && choices?.length === 0 && <p>관리할 부스가 없습니다.</p>}
    {role==='booth_rep' && !boothSession && choice && <>
      {auth.currentUser?.providerData[0]?.providerId==='password' && <label>재인증 비밀번호<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></label>}
      {challengeFailed
        ? <button onClick={()=>{setMessage('');retryChallenge(n=>n+1);}}>인증 준비 다시 시도</button>
        : <button disabled={challenge!==choice || (auth.currentUser?.providerData[0]?.providerId==='password' && !password)} onClick={()=>run(enter)}>
            {busy ? '본인 인증 중…' : challenge===choice ? '상점 모드로 전환' : '인증 준비 중…'}
          </button>}</>}
    {canConfigureQr && boothId && <section className="shop-home">
      <div className="shop-section">
        <h2>현장 결제</h2>
        <label className="switch-row">
          <div><strong>현장 QR 결제 허용</strong><small>끄면 이미 발급한 QR도 결제할 수 없습니다.</small></div>
          <input type="checkbox" role="switch" aria-label="현장 QR 결제 허용" checked={qrEnabled === true} disabled={qrEnabled === null}
            onChange={event=>{const enabled=event.target.checked;void run(()=>changeQrSetting(enabled));}} />
        </label>
      </div>
    </section>}
    {canIssueQr && boothId && (qrEnabled || shopHome) && <div className="shop-home">
      <section className="shop-section shop-checkout">
      <div className="shop-tools">
      {shopHome && !council && <button type="button" aria-expanded={editingProducts} onClick={()=>{setQr('');setEditingProducts(!editingProducts);}}>{editingProducts ? '상품 편집 닫기' : '상품 등록·수정'}</button>}
      {qrEnabled && <button onClick={()=>run(catalog)}>{shopHome ? '목록 새로고침' : '판매 상품 조회'}</button>}</div>
      {editingProducts && <BoothEditor boothId={boothId} onSaved={()=>setEditingProducts(false)}/>}
      {qrEnabled && products.map((p,index)=><div className="shop-product" key={index}><div className="shop-product-heading"><strong>{p.name}</strong><span>{p.price.toLocaleString('ko-KR')}원</span></div>
        <div className="shop-tools">
        {!council && isManager && <button onClick={()=>run(async()=>{await desk('stock',{boothId,index,name:p.name,soldOut:!p.soldOut});await catalog();})}>{p.soldOut?'판매 재개':'재료 소진'}</button>}
        <label>수량<input type="number" min="0" step="1" inputMode="numeric" disabled={p.soldOut || p.price < 1}
          value={quantities[productKey(p,index)] ?? ''} placeholder="0" onChange={event=>{
            const value=event.target.value;
            setQr('');
            setQuantities(prev=>({...prev,[productKey(p,index)]:value}));
          }}/></label></div></div>)}
      {qrEnabled && products.length > 0 && <button disabled={!items.length || items.some(line=>!Number.isSafeInteger(line.quantity))}
        onClick={()=>run(issuePaymentQr)}>{total.toLocaleString('ko-KR')}원 결제 QR 발급</button>}
      {qrEnabled && qr && <div className="qr-box"><QRCodeSVG value={qr.value} size={192} title={qr.name+" 현장 결제 QR"}/><strong>{qr.name}</strong><span>구매자가 축제은행에서 스캔해 결제합니다. 발급 후 3분간 유효합니다.</span><button type="button" onClick={()=>setQr('')}>QR 닫기</button></div>}
      </section>
    </div>}
    {!boothSession && boothId && (isManager || assignedWorker) && <section className="shop-section shop-queue"><button onClick={()=>run(queue)}>근무 부스 예약 조회</button>
    {!council && rows.some(row => row.next) && <p>앞 10팀 중에서 준비하거나 수령 처리할 팀을 선택하세요.</p>}
    {rows.map((r,i)=><p key={r.id || i}>{r.booth || r.name} · {r.number}번 · {r.menu} {statusText[r.status] || r.status}
      {r.id && (council ? ['admin1','field_admin'].includes(role) && (r.status === 'held' || councilFront.has(r.id)) : (isManager || role==='field_admin') && r.next) && <button onClick={()=>run(async()=>{
        if(boothId==='council') await httpsCallable(functions,'staffAction')({reservationId:r.id,action:'pickup',operationId:crypto.randomUUID()});
        else await desk('advance',{boothId,rowId:r.id,next:r.next});
        await queue();
      })}>{boothId==='council' ? '수령 완료' : statusText[r.next]}</button>}</p>)}
    </section>}
    {isManager && boothId && !council && <>
      <section className="shop-section">{boothSession && <h2>부스 운영</h2>}
      <label>휴식 시간(분, 0은 영업 재개)<input type="number" min="0" max="1440" value={minutes} onChange={e=>setMinutes(Number(e.target.value))}/></label>
      <button onClick={()=>run(async()=>{await desk('rest',{boothId,minutes});setMessage('적용했습니다.');})}>휴식 적용</button>
      <button className="secondary" onClick={()=>run(async()=>{await desk('rest',{boothId,minutes:0});setMessage('영업을 시작했습니다.');})}>영업 시작</button></section>
      <section className="shop-section">
      <button onClick={()=>run(async()=>setSales(await desk('sales',{boothId})))}>판매 내역·순매출</button>
      {sales && <><p>순매출 {sales.balance}원</p>{sales.rows.map(r=><p key={r.id}>{r.memo} · {r.amount}원 {r.type==='payment' && <button onClick={()=>run(async()=>{
        if (!window.confirm('이 결제를 환불할까요?')) return;
        await desk('refund',{boothId,saleId:r.id});setSales(await desk('sales',{boothId}));
      })}>환불</button>}</p>)}</>}</section>
    </>}
    {boothSession && <button className="secondary shop-leave" onClick={()=>run(async()=>{await desk('leave');location.assign(base+'index.html');})}>일반 모드로 돌아가기</button>}
  </fieldset><p role="status">{message}</p>
    {managementPage && isManager && boothId && !council && <BoothEditor key={boothId} boothId={boothId} onSaved={()=>run(catalog)}/>}
  </section>;
}
