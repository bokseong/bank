import { profileAccess } from '../../public/profile-access.js';
import { collection, doc, getDoc, getDocs, orderBy, query, onSnapshot } from "firebase/firestore";
import { useEffect, useRef, useState } from "react";
import { db } from "../firebase";

// 사용자 목록은 실시간 구독 대신 필요할 때 한 번만 읽는다.
// 축제 중에는 잔액이 계속 바뀌어 전체 구독 시 결제마다 관리자 화면에 읽기 비용이 발생한다.
export function useUserList(enabled, field, onError) {
  const [users, setUsers] = useState([]),
    [loading, setLoading] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  async function reload() {
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, "users"), orderBy(field, field === "createdAt" ? "desc" : "asc")));
      setUsers(snap.docs.map((d) => ({ id: d.data().uid || d.id, ...d.data() })));
    } catch { errorRef.current?.(); } finally { setLoading(false); }
  }
  // 한 사용자만 다시 읽어 목록에 반영한다(권한·잔액 변경 직후).
  async function refreshUser(uid) {
    try {
      const snap = await profileAccess(db, uid, {doc,onSnapshot}).get(getDoc);
      setUsers((list) => snap.exists() ? list.map((u) => (u.id === uid ? { id: uid, ...snap.data() } : u)) : list.filter((u) => u.id !== uid));
    } catch { /* 다음 새로고침 때 반영된다. */ }
  }
  useEffect(() => { if (enabled) void reload(); }, [enabled, field]);
  return { users, loading, reload, refreshUser };
}
