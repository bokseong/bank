export function canOpenCouncil(profile) {
  return profile?.status === 'active' && !profile.systemMerchant && ['admin','admin1'].includes(profile.role);
}

export function profileAccess(db, uid, {doc, onSnapshot}) {
  const route = doc(db, 'users', '_directory', 'profileIds', uid);
  const profile = snapshot => doc(db, 'users', snapshot.data()?.profileId || uid);
  return {
    async get(read) { return read(profile(await read(route))); },
    watch(onProfile, onError) {
      let stopProfile, currentId, generation = 0, stopped = false;
      const stopRoute = onSnapshot(route, {includeMetadataChanges:true}, snapshot => {
        if (stopped || snapshot.metadata?.fromCache) return;
        const ref = profile(snapshot);
        const id = snapshot.data()?.profileId || uid;
        if (currentId === id) return;
        currentId = id;
        const active = ++generation;
        stopProfile?.();
        stopProfile = onSnapshot(ref, {includeMetadataChanges:true}, value => {
          if (active === generation) onProfile(value);
        }, error => { if (active === generation) onError(error); });
      }, error => {
        if (stopped) return;
        stopped = true;
        generation++;
        stopProfile?.();
        onError(error);
      });
      return () => { stopped = true; generation++; stopRoute(); stopProfile?.(); };
    }
  };
}
