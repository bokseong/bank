import { Timestamp, addDoc, collection, deleteDoc, doc, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { App } from "../app/App";
import { writeOperationalLog } from "../app/shared";
import { HistoryList } from "../components/HistoryList";
import { friendlyError, validAmount, won } from "../domain";
import { db, functions } from "../firebase";
import { makeOrderQr } from "../qr";

export function Shop({ profile, config }) {
  const [products, setProducts] = useState([]),
    [selected, setSelected] = useState(null),
    [quantity, setQuantity] = useState(1),
    [form, setForm] = useState({ name: "", price: "" }),
    [order, setOrder] = useState(null),
    [msg, setMsg] = useState("");
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "shops", profile.id, "products"), orderBy("createdAt", "desc")),
        (s) => setProducts(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
        () => setMsg("상품 목록을 불러올 수 없습니다."),
      ),
    [profile.id],
  );
  const total = selected ? selected.price * quantity : 0;
  async function addProduct(e) {
    e.preventDefault();
    const price = validAmount(form.price, config.maxPayment);
    if (!form.name.trim() || !price) return setMsg("상품명과 올바른 가격을 입력하세요.");
    try {
      await addDoc(collection(db, "shops", profile.id, "products"), {
        name: form.name.trim().slice(0, 40),
        price,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setForm({ name: "", price: "" });
      setMsg("상품을 등록했습니다.");
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }
  function selectProduct(product) {
    if (!product.active) return;
    setOrder(null);
    setSelected(product);
    setQuantity(1);
  }
  async function createOrder() {
    if (!selected || !config.paymentsEnabled) return;
    try {
      const orderRef = doc(collection(db, "orders"));
      const seconds = Math.min(Math.max(Number(config.qrExpirySeconds || 180), 60), 300);
      await setDoc(orderRef, { shopUid: profile.id, shopName: profile.name, productId: selected.id, productName: selected.name, quantity, amount: total, status: "pending", createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + seconds * 1000) });
      void writeOperationalLog("order_qr_created", `${orderRef.id}:${total}`);
      setOrder({ id: orderRef.id, amount: total });
      setMsg(`주문 QR을 만들었습니다. ${seconds}초 동안 한 번만 결제할 수 있습니다.`);
    } catch (e) {
      setMsg(friendlyError(e));
    }
  }
  return (
    <>
      <section className="balance">
        <span>현재 누적 매출</span>
        <strong>{won(profile.balance)}</strong>
        <small>{profile.name}</small>
      </section>
      <section className="panel shop-products">
        <h2>상품 및 가격 등록</h2>
        <form className="product-form" onSubmit={addProduct}>
          <input maxLength="40" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="상품명" />
          <input inputMode="numeric" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value.replace(/\D/g, "") })} placeholder="가격" />
          <button>상품 등록</button>
        </form>
        <div className="product-list">
          {!products.length && <div className="empty">등록된 상품이 없습니다.</div>}
          {products.map((product) => (
            <div className="row" key={product.id}>
              <div><b>{product.name}</b><small>{won(product.price)} · {product.active === false ? "판매 중지" : "판매 중"}</small></div>
              <button className="secondary" onClick={() => selectProduct(product)} disabled={product.active === false}>QR 상품 선택</button>
              <button className="danger" onClick={() => deleteDoc(doc(db, "shops", profile.id, "products", product.id))}>삭제</button>
            </div>
          ))}
        </div>
      </section>
      <section className="panel booth-pay">
        <h2>주문 QR 생성</h2>
        <div className="booth-grid">
          <div>
            <h3>QR 상품 선택</h3>
            {!selected && <p className="empty">위에서 QR로 만들 상품 하나를 선택하세요.</p>}
            {selected && <div className="cart-row"><span>{selected.name}</span><span>{won(selected.price)}</span><button className="secondary" onClick={() => setQuantity((n) => Math.max(1, n - 1))}>-</button><b>{quantity}</b><button className="secondary" onClick={() => setQuantity((n) => Math.min(20, n + 1))}>+</button></div>}
            <div className="cart-total"><span>결제 금액</span><strong>{won(total)}</strong></div>
            <button disabled={!selected || !config.paymentsEnabled} onClick={createOrder}>결제 QR 만들기</button>
            <small>QR 1개에는 선택한 상품 하나만 담기며, 가격은 등록 상품 문서에서 검증됩니다.</small>
          </div>
          <div className="qr-box">
            {order && config.paymentsEnabled ? (
              <>
                <QRCodeSVG value={makeOrderQr({ orderId: order.id, shopId: profile.id })} size={230} level="M" />
                <strong>{won(order.amount)}</strong>
                <span>학생이 QR 결제 페이지에서 스캔합니다.</span>
              </>
            ) : (
              <div className="qr-placeholder">
                <QrCode />
                <span>
                  {config.paymentsEnabled
                    ? "주문을 만든 뒤 QR을 표시합니다."
                    : "현재 결제가 중지됨"}
                </span>
              </div>
            )}
          </div>
        </div>
      </section>
      <ExternalMerchantIntegration />
      {msg && <p className="notice">{msg}</p>}
      <HistoryList uid={profile.id} canCancel />
    </>
  );
}

export function ExternalMerchantIntegration() {
  const [form, setForm] = useState({ displayName: "", siteUrl: "", callbackUrl: "", returnUrl: "", studentId: "", contactName: "", contact: "", purpose: "", codespaceUrl: "", backend: "", hasApiKey: false, publicApiKey: "" }),
    [integration, setIntegration] = useState(null),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(true);
  const load = async () => {
    setBusy(true);
    try {
      const result = await httpsCallable(functions, "getMyExternalMerchantIntegration")();
      const item = result.data?.request;
      setIntegration(item || null);
      if (item) setForm({ displayName: item.displayName || "", siteUrl: item.siteUrl || "", callbackUrl: item.callbackUrl || "", returnUrl: item.returnUrl || "", studentId: item.studentId || "", contactName: item.contactName || "", contact: item.contact || "", purpose: item.purpose || "", codespaceUrl: item.codespaceUrl || "", backend: item.backend || "", hasApiKey: item.hasApiKey === true, publicApiKey: item.publicApiKey || "" });
    } catch (error) { setMsg(friendlyError(error)); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, []);
  async function submit(e) {
    e.preventDefault();
    setBusy(true); setMsg("");
    try {
      await httpsCallable(functions, "submitExternalMerchantIntegration", { limitedUseAppCheckTokens: true })(form);
      setMsg("외부 사이트 연동 신청을 제출했습니다. 1급 관리자의 승인을 기다려 주세요.");
      await load();
    } catch (error) { setMsg(friendlyError(error)); setBusy(false); }
  }
  const active = integration?.status === "approved";
  return <section className="panel external-integration">
    <h2>외부 사이트 연결</h2>
    <p>키오스크에서 축제은행 결제를 사용하려면 연동을 신청하세요. 승인된 상점 계정으로 주문을 만들고 상태를 확인할 수 있습니다.</p>
    {active ? <div className="success"><b>연동 승인 완료</b><br />Merchant ID: {integration.merchantId}<br />API Key와 콜백 검증값은 보안상 이 화면에 다시 표시되지 않습니다. 1급 관리자에게 재발급을 요청하세요.</div> : <form onSubmit={submit}>
      <label>담당자 학번<input required pattern="[0-9]{4,5}" value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })} /></label>
      <label>담당자 이름<input required maxLength="60" value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} /></label>
      <label>담당자 연락처<input required maxLength="100" value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></label>
      <label>사용 목적<textarea className="external-purpose" required rows="1" maxLength="500" value={form.purpose} onChange={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; setForm({ ...form, purpose: e.target.value }); }} /></label>
      <label>Codespace 주소<input required type="url" value={form.codespaceUrl} onChange={(e) => setForm({ ...form, codespaceUrl: e.target.value })} /></label>
      <label>백엔드 프로그램<input required maxLength="100" placeholder="예: Firebase, Supabase, 없음" value={form.backend} onChange={(e) => setForm({ ...form, backend: e.target.value })} /></label>
      <label>신청자 측 API 키 발급 여부<select value={form.hasApiKey ? "yes" : "no"} onChange={(e) => setForm({ ...form, hasApiKey: e.target.value === "yes", publicApiKey: "" })}><option value="no">발급하지 않음</option><option value="yes">발급함</option></select></label>
      {form.hasApiKey && <label>신청자 측 공개 API 키<input required maxLength="2048" value={form.publicApiKey} onChange={(e) => setForm({ ...form, publicApiKey: e.target.value })} /></label>}
      <label>연동 이름<input required maxLength="60" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="예: 복성고 먹거리 예약" /></label>
      <label>외부 사이트 주소<input required type="url" value={form.siteUrl} onChange={(e) => setForm({ ...form, siteUrl: e.target.value })} placeholder="https://example.com" /></label>
      <label>결제 완료 콜백 URL (선택)<input type="url" value={form.callbackUrl} onChange={(e) => setForm({ ...form, callbackUrl: e.target.value })} placeholder="https://example.com/api/bank/payment-callback" /></label>
      <label>결제 후 복귀 URL (선택)<input type="url" value={form.returnUrl} onChange={(e) => setForm({ ...form, returnUrl: e.target.value })} placeholder="https://example.com/payment/result" /></label>
      <button disabled={busy}>{busy ? "불러오는 중…" : integration?.status === "rejected" ? "연동 재신청" : "외부 사이트 연동 신청"}</button>
    </form>}
    {integration && !active && <p className={integration.status === "rejected" ? "error" : "hint"}>상태: {integration.status === "pending" ? "승인 대기" : "반려"}{integration.rejectionReason ? ` · ${integration.rejectionReason}` : ""}</p>}
    <details className="external-guide">
      <summary>외부 사이트 연동 신청·구현 방법</summary>
      <p>키오스크는 축제은행 Firebase Authentication의 승인된 상점 계정으로 로그인하고 App Check를 초기화한 후 <code>createKioskOrder</code>와 <code>getKioskOrder</code>를 호출합니다. 반환된 QR 문자열을 QR 코드로 표시하고, 주문 상태를 조회해 결제를 확인하세요. 키오스크 도메인은 Firebase Authentication과 App Check 제공업체에 등록해야 합니다.</p>
      <ol>
        <li>상점 권한 계정으로 사이트 주소를 등록합니다. 콜백과 복귀 URL은 서버 간 연동에만 필요합니다.</li>
        <li>1급 관리자가 신청 내용을 확인한 뒤 Merchant ID와 API Key를 한 번만 발급합니다. API Key는 브라우저 코드나 GitHub 저장소에 넣지 말고 서버 환경 변수에만 저장합니다.</li>
        <li>외부 사이트 서버가 주문마다 <code>createExternalCheckout</code>에 Merchant ID, API Key, 주문 번호, 상품명, 금액을 POST로 전송합니다. 응답의 결제 URL로 사용자를 이동시킵니다.</li>
        <li>결제 뒤 축제은행이 등록한 Callback URL로 서명된 결과를 보냅니다. 외부 서버는 콜백 검증값과 서명을 확인하고, <code>bankTransactionId</code>를 고유 키로 저장해 같은 콜백이 재전송되어도 주문을 한 번만 결제 완료로 변경해야 합니다.</li>
      </ol>
      <p><b>Firebase 예시:</b> Cloud Functions 또는 Cloud Run에서 API Key를 Secret Manager·Functions Secret으로 읽습니다. <b>Supabase 예시:</b> Edge Function의 환경 변수에 API Key를 저장하고, 브라우저가 아닌 Edge Function에서 축제은행 API를 호출합니다.</p>
      <p>결제 URL은 <code>https://bokseong.github.io/bank/payment.html?externalCheckout=…</code> 형식으로 발급됩니다. 승인 전에는 외부 결제를 시작할 수 없습니다.</p>
    </details>
    {msg && <p className="notice">{msg}</p>}
  </section>;
}
