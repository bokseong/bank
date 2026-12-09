export function profileAccess(db, uid, {doc, onSnapshot}) {
  const route = doc(db, 'users', '_directory', 'profileIds', uid);
  const profile = snapshot => doc(db, 'users', snapshot.data()?.profileId || uid);
  return {
    async get(read) { return read(profile(await read(route))); },
    watch(onProfile, onError) {
      let stopProfile, currentId, generation = 0;
      const stopRoute = onSnapshot(route, {includeMetadataChanges:true}, snapshot => {
        if (snapshot.metadata?.fromCache) return;
        const ref = profile(snapshot);
        const id = snapshot.data()?.profileId || uid;
        if (currentId === id) return;
        currentId = id;
        const active = ++generation;
        stopProfile?.();
        stopProfile = onSnapshot(ref, {includeMetadataChanges:true}, value => {
          if (active === generation) onProfile(value);
        }, error => { if (active === generation) onError(error); });
      }, onError);
      return () => { generation++; stopRoute(); stopProfile?.(); };
    }
  };
}
