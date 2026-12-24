export function canOpenCouncil(profile, page = 'admin') {
  return profile?.status === 'active' && !profile.systemMerchant && !profile.withdrawalId &&
    (['admin','admin1'].includes(profile.role) || (page === 'admin' && ['support','council','admin2','admin3','field_admin'].includes(profile.role)));
}

const key = db => 'profile-route:v1:' + db.app?.options?.projectId;
function hint(db, uid) {
  if (!db.app?.options?.projectId) return;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key(db)));
    if (cached?.uid === uid && typeof cached.id === 'string' && cached.until > Date.now() && /^[a-zA-Z0-9_-]{1,128}$/.test(cached.id))
      return cached.id;
    sessionStorage.removeItem(key(db));
  } catch { /* private browsing or unavailable storage */ }
}

export function rememberRoute(db, uid, id) {
  if (!db.app?.options?.projectId) return;
  try {
    if (id) sessionStorage.setItem(key(db), JSON.stringify({uid,id,until:Date.now()+1200000}));
    else sessionStorage.removeItem(key(db));
  } catch { /* server lookup still works */ }
}

export function profileAccess(db, uid, {doc, onSnapshot}) {
  const route = doc(db, 'users', '_directory', 'profileIds', uid);
  const profile = snapshot => doc(db, 'users', snapshot.data()?.profileId || uid);
  return {
    async get(read) { return read(profile(await read(route))); },
    watch(onProfile, onError, onCached) {
      let stopProfile, currentId, generation = 0, stopped = false;
      // An untrusted hint only overlaps reads. Never publish before both
      // snapshots have been confirmed by the server for this session.
      let confirmed, buffered;
      function subscribe(id) {
        currentId = id;
        buffered = undefined;
        const active = ++generation;
        stopProfile?.();
        stopProfile = onSnapshot(doc(db, 'users', id), {includeMetadataChanges:true}, value => {
          if (active !== generation) return;
          if (value.metadata?.fromCache) {
            if (confirmed === id) onCached?.();
            return;
          }
          if (confirmed === id) onProfile(value);
          else buffered = value;
        }, error => {
          if (active !== generation) return;
          rememberRoute(db);
          currentId = buffered = undefined;
          if (confirmed === id) onError(error);
        });
      }
      const cached = hint(db, uid);
      if (cached) subscribe(cached);
      const stopRoute = onSnapshot(route, {includeMetadataChanges:true}, snapshot => {
        if (stopped || snapshot.metadata?.fromCache) return;
        const id = snapshot.data()?.profileId || uid;
        confirmed = id;
        rememberRoute(db, uid, snapshot.data()?.profileId);
        if (id !== currentId) subscribe(id);
        else if (buffered) {
          const value = buffered;
          buffered = undefined;
          onProfile(value);
        }
      }, error => {
        if (stopped) return;
        rememberRoute(db);
        stopped = true;
        generation++;
        stopProfile?.();
        onError(error);
      });
      return () => { stopped = true; generation++; stopRoute(); stopProfile?.(); };
    }
  };
}
