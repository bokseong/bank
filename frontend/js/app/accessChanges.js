export function applyAccessChanges(users, changes, additions = []) {
  const changed = new Map(changes.map(item => [item.uid, item]));
  const rows = new Map(users.map(user => [user.id, user]));
  for (const user of additions) if (!rows.has(user.id)) rows.set(user.id, user);
  return Array.from(rows.values(), user => {
    const update = changed.get(user.id);
    if (!update) return user;
    const next = { ...user, role:update.role, status:update.status };
    if (["member","teacher"].includes(update.role)) next.isTeacher = update.role === "teacher";
    if (update.clearSession) {
      delete next.workBooth;
      delete next.boothSession;
      delete next.boothChallenge;
    }
    return next;
  });
}

export async function runAccessChange(lock, setBusy, change) {
  if (lock.current) return false;
  lock.current = true;
  setBusy(true);
  try { return await change(); }
  finally {
    lock.current = false;
    setBusy(false);
  }
}
