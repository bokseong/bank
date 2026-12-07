import { Timestamp, addDoc, collection, deleteDoc, doc, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { App } from "../app/App";
import { writeOperationalLog } from "../app/shared";
import { HistoryList } from "../components/HistoryList";
import { friendlyError, validAmount, won } from "../domain";
import { db } from "../firebase";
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
      {msg && <p className="notice">{msg}</p>}
      <HistoryList uid={profile.id} canCancel />
    </>
  );
}
