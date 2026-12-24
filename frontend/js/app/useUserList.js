import { normalizeSearchName } from "../../../functions/bank/member-search.js";
import { applyAccessChanges } from "./accessChanges";
import { isRootUid } from "./shared";
import { profileAccess } from '../../public/profile-access.js';
import { collection, doc, getDoc, getDocs, limit, orderBy, query, onSnapshot, startAfter, where } from "firebase/firestore";
import { useEffect, useRef, useState } from "react";
import { db } from "../firestoreClient";

export function userRow(snapshot) {
  const data = snapshot.data();
  return { ...data, id: data.uid || snapshot.id };
}

function refreshUserIn(setUsers) {
  return async uid => {
    try {
      const snap = await profileAccess(db, uid, {doc,onSnapshot}).get(getDoc);
      const data = snap.data();
      setUsers(list => data
        ? list.map(u => u.id === uid ? { ...data, id: uid, rootProtected: u.rootProtected } : u)
        : list.filter(u => u.id !== uid));
    } catch { /* 다음 조회 때 반영된다. */ }
  };
}

// 사용자 목록은 실시간 구독 대신 필요할 때 한 번만 읽는다.
// 축제 중에는 잔액이 계속 바뀌어 전체 구독 시 결제마다 관리자 화면에 읽기 비용이 발생한다.
export function useUserList(enabled, onError) {
  const [users, setUsers] = useState([]),
    [loading, setLoading] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  async function reload() {
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, "users"), orderBy("name")));
      setUsers(snap.docs.map(userRow));
    } catch { errorRef.current?.(); } finally { setLoading(false); }
  }
  // 한 사용자만 다시 읽어 목록에 반영한다(권한·잔액 변경 직후).
  const refreshUser = refreshUserIn(setUsers);
  useEffect(() => { if (enabled) void reload(); }, [enabled]);
  return { users, loading, reload, refreshUser };
}

// 계정이 수백 개라도 필요한 몇 명만 읽는다: 학번 앞자리·이름 일부 검색이나 등급·상태 구분 하나로만 조회한다.
export const USER_QUERY_LIMIT = 30;
export function userSearchConstraints(text) {
  const value = normalizeSearchName(text);
  if (!value) return null;
  if (!/^\d+$/.test(value)) return [where("nameParts", "array-contains", value)];
  const field = "studentId";
  return [where(field, ">=", value), where(field, "<=", value + "\uf8ff")];
}

export function useUserQuery(onError) {
  const [users, setUsers] = useState([]),
    [loading, setLoading] = useState(false),
    [loaded, setLoaded] = useState(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const lastRef = useRef(null);
  const [cursor, setCursor] = useState(null);
  async function fetchPage(spec, after = null) {
    if (!spec) return;
    setLoading(true);
    if (!after) {
      setCursor(null);
      setLoaded(false);
      setUsers([]);
    }
    try {
      const constraints = [...spec.constraints];
      if (after) constraints.push(startAfter(after));
      if (spec.pageSize) constraints.push(limit(spec.pageSize + 1));
      const snap = await getDocs(query(collection(db, "users"), ...constraints));
      if (lastRef.current !== spec) return;
      const docs = spec.pageSize ? snap.docs.slice(0, spec.pageSize) : snap.docs;
      const page = docs.map(userRow).filter(u => u.name || u.studentId || u.role);
      await Promise.all(page.map(async u=>{ u.rootProtected=await isRootUid(u.id); }));
      if (lastRef.current !== spec) return;
      setUsers(previous => after ? [...new Map([...previous, ...page].map(u => [u.id, u])).values()] : page);
      setCursor(spec.pageSize && snap.size > spec.pageSize ? docs.at(-1) : null);
      setLoaded(true);
    } catch {
      if (lastRef.current === spec) errorRef.current?.();
    } finally {
      if (lastRef.current === spec) setLoading(false);
    }
  }
  function run(constraints, pageSize) {
    if (constraints) lastRef.current = { constraints, pageSize };
    return fetchPage(lastRef.current);
  }
  const refreshUser = refreshUserIn(setUsers);
  function applyChanges(changes, additions) {
    setUsers(list => applyAccessChanges(list, changes, additions));
  }
  return { users, loading, loaded, run, refreshUser, applyChanges, reload: () => run(),
    hasMore: !!cursor, loadMore: () => cursor && fetchPage(lastRef.current, cursor) };
}
