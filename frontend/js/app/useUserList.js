import { profileAccess } from '../../public/profile-access.js';
import { collection, doc, getDoc, getDocs, limit, orderBy, query, onSnapshot, where } from "firebase/firestore";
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

// 계정이 수백 개라도 필요한 몇 명만 읽는다: 학번·이름 앞부분 검색이나 등급·상태 구분 하나로만 조회한다.
export const USER_QUERY_LIMIT = 30;
export function userSearchConstraints(text) {
  const value = String(text || "").trim();
  if (!value) return null;
  const field = /^\d+$/.test(value) ? "studentId" : "name";
  return [where(field, ">=", value), where(field, "<=", value + "\uf8ff")];
}

// max를 주면 그만큼만 읽고, more()로 USER_QUERY_LIMIT명씩 더 읽는다.
export function useUserQuery(onError) {
  const [users, setUsers] = useState([]),
    [loading, setLoading] = useState(false),
    [loaded, setLoaded] = useState(false),
    [hasMore, setHasMore] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const lastRef = useRef(null);
  async function run(constraints = lastRef.current?.constraints, max = lastRef.current?.max) {
    if (!constraints) return;
    lastRef.current = { constraints, max };
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, "users"), ...constraints, ...(max ? [limit(max)] : [])));
      setUsers(snap.docs.map((d) => ({ id: d.data().uid || d.id, ...d.data() })).filter((u) => u.name || u.studentId));
      setHasMore(!!max && snap.size >= max);
      setLoaded(true);
    } catch { errorRef.current?.(); } finally { setLoading(false); }
  }
  async function refreshUser(uid) {
    try {
      const snap = await profileAccess(db, uid, {doc,onSnapshot}).get(getDoc);
      setUsers((list) => snap.exists() ? list.map((u) => (u.id === uid ? { id: uid, ...snap.data() } : u)) : list.filter((u) => u.id !== uid));
    } catch { /* 다음 조회 때 반영된다. */ }
  }
  const more = () => lastRef.current?.max && run(lastRef.current.constraints, lastRef.current.max + USER_QUERY_LIMIT);
  return { users, loading, loaded, hasMore, run, more, refreshUser, reload: () => run() };
}
