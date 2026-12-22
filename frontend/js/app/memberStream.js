import { profileAccess, rememberRoute } from "../../public/profile-access.js";

// Keep the subscriptions that produced the initial server snapshots.
// Site access is member-only, so wait for an active profile before attaching it.
export function watchMember(db, uid, sdk, receive, fail) {
  let profile, site, stopSite, revision = 0, stopped = false, paused = false;
  let initialSite, lastView, pendingRead, manualRead, refreshed, wallet;
  let profileCached = false, siteCached = false;
  const isLive = () => Boolean(profile && site && !profileCached && !siteCached);
  // Transaction order, not the amount, decides whether a debit or credit is newer.
  // Never mask changes to account status, role or withdrawal with an older profile.
  function ordered(doc) {
    const data = doc.data();
    if (!data) return doc;
    const {balance, balanceVersion = 0, lastTransactionId = null} = data;
    if (wallet && balanceVersion < wallet.balanceVersion) {
      const merged = {...data, ...wallet};
      return {id:doc.id, ref:doc.ref, exists:()=>true, data:()=>merged};
    }
    wallet = {balance, balanceVersion, lastTransactionId};
    return doc;
  }
  function cached(kind) {
    const previouslyLive = isLive();
    if (kind === 'profile') profileCached = true;
    else siteCached = true;
    if (previouslyLive && !paused && !stopped) receive(refreshed ?? profile, site, false);
  }
  let stopProfile, timer, liveDeadline, refreshTimer, readyToConnect;
  const snapshot = data => ({exists:()=>data != null, data:()=>data});
  function clearDeadline() {
    clearTimeout(liveDeadline);
    liveDeadline = undefined;
  }
  function showLive() {
    clearDeadline();
    clearTimeout(refreshTimer);
    if (!isLive()) receive(refreshed ?? profile, site, false);
    else if (refreshed) receive(refreshed, site, true);
    else receive(profile, site);
  }
  const canReadSite = () => {
    const p = profile?.data();
    return p?.status === "active" && !p.systemMerchant && !p.withdrawalId;
  };

  function detachSite() {
    revision++;
    stopSite?.();
    stopSite = undefined;
  }

  function sync() {
    if (stopped || !profile) return;
    if (paused || !canReadSite()) {
      detachSite();
      if (!paused) site = undefined;
      clearDeadline();
      receive(profile, site);
      return;
    }
    if (stopSite) {
      if (site) showLive();
      else if (initialSite) receive(profile, initialSite);
      return;
    }
    attachSite();
  }

  function attachSite() {
    const active = revision;
    stopSite = sdk.onSnapshot(sdk.doc(db, "info", "site"), { includeMetadataChanges: true }, snapshot => {
      if (active !== revision) return;
      if (snapshot.metadata?.fromCache) return cached('site');
      siteCached = false;
      site = snapshot;
      if (profile) showLive();
    }, error => {
      if (active === revision) fail(error);
    });
  }

  function refresh(full = false) {
    if (stopped || paused || !sdk.bootstrap) return Promise.resolve(false);
    if (pendingRead) return pendingRead;
    const active = revision, previous = profile;
    pendingRead = (async () => {
      const fresh = await sdk.bootstrap(full ? undefined : {balanceOnly:true});
      if (stopped || paused || active !== revision || (profile && !canReadSite())) return false;
      const expected = profile?.id ?? lastView?.profileId;
      if (!expected || fresh?.profileId !== expected) return false;
      const data = fresh.wallet ?? fresh.member;
      if (!data || (data.uid ?? fresh.profileId) !== uid || !Number.isSafeInteger(data.balance)) return false;
      if (!fresh.wallet && (data.status !== 'active' || data.systemMerchant || data.withdrawalId != null)) return false;
      // Old servers return a full view. Apply only wallet fields to a live profile.
      const changed = previous !== profile;
      if (changed && (data.balanceVersion ?? 0) <= (wallet?.balanceVersion ?? 0)) return true;
      const base = profile?.data() ?? lastView?.member;
      if (!base) return false;
      const {balance, balanceVersion = 0, lastTransactionId = null} = data;
      // A wallet-only check cannot change permissions, settings or live status.
      // Keep checking on schedule without rebuilding the same session each time.
      if (fresh.wallet && wallet && balance === wallet.balance &&
          balanceVersion === wallet.balanceVersion && lastTransactionId === wallet.lastTransactionId) return true;
      const member = full && !fresh.wallet && !profile ? data : {...base,balance,balanceVersion,lastTransactionId};
      refreshed = ordered(snapshot(member));
      if (lastView) lastView = {...lastView, member:refreshed.data()};
      if (!fresh.wallet && !site) initialSite = snapshot(fresh.site);
      receive(refreshed, site ?? initialSite, isLive());
      return true;
    })().catch(()=>false).finally(()=>{pendingRead=undefined;});
    return pendingRead;
  }

  // A button click must read after the click, even during an automatic check.
  function manualRefresh() {
    if (manualRead) return manualRead;
    const active = revision;
    const next = pendingRead ? pendingRead.then(()=>active === revision && refresh()) : refresh();
    manualRead = next.finally(()=>{manualRead=undefined;});
    return manualRead;
  }

  function connectionTimeout() {
    clearDeadline();
    if (!stopped) fail(new Error("실시간 연결이 지연되고 있습니다. 다시 로그인해 주세요."));
  }
  // A busy listener can outlast the deadline. Only a new, verified server
  // response can grant one grace period. Never report this read as live.
  async function checkSlowConnection() {
    if (stopped || paused || (profile && site)) return;
    const guard = liveDeadline = setTimeout(connectionTimeout, 5000);
    const verified = await refresh(true);
    if (stopped || paused || liveDeadline !== guard) return;
    clearDeadline();
    if (!verified) return connectionTimeout();
    liveDeadline = setTimeout(connectionTimeout, 25000);
  }

  // At most two early catch-up reads. Stop once a live profile
  // arrives or the first refresh already shows a changed balance.
  async function catchUp(first, retryDelay) {
    if (stopped || paused || profile) return;
    await refresh();
    if (stopped || paused || profile || !lastView) return;
    if (retryDelay && lastView.member.balance === first.member.balance) {
      refreshTimer = setTimeout(() => void catchUp(first), retryDelay);
    } else {
      readyToConnect?.();
    }
  }
  function direct(id) {
    if (stopped || stopProfile) return;
    let current = true;
    function recover(error) {
      if (!current || stopped) return;
      if (error && error.code !== 'permission-denied') return fail(error);
      // Grade and student-number changes move the document atomically.
      // Discard the old subscription before looking up the new route.
      stopProfile();
      stopProfile = undefined;
      profile = initialSite = lastView = refreshed = undefined;
      detachSite();
      site = undefined;
      clearTimeout(refreshTimer);
      rememberRoute(db);
      listen();
    }
    const cancel = sdk.onSnapshot(sdk.doc(db, "users", id), {includeMetadataChanges:true}, value => {
      if (!current || stopped) return;
      if (value.metadata?.fromCache) return cached('profile');
      profileCached = false;
      const account = value.data();
      if (!account || (account.uid ?? id) !== uid) return recover();
      refreshed = undefined;
      profile = ordered(value);
      sync();
    }, recover);
    stopProfile = () => { current = false; cancel(); };
    if (!paused) attachSite();
  }
  function listen() {
    if (stopped || stopProfile) return;
    clearTimeout(timer);
    stopProfile = profileAccess(db, uid, sdk).watch(snapshot => {
      if (stopped || snapshot.metadata?.fromCache) return;
      const account = snapshot.data();
      if (account && (account.uid ?? snapshot.id ?? uid) !== uid)
        return fail(new Error("회원 정보가 변경되었습니다. 다시 로그인해 주세요."));
      refreshed = undefined;
      profileCached = false;
      profile = ordered(snapshot);
      sync();
    }, fail, () => cached('profile'));
  }

  // The first connection owns the SDK wait. A late bootstrap can still
  // render the initial view, but must not start a second connection timer.
  let connecting = false;
  function connect() {
    if (stopped || stopProfile || connecting) return;
    clearTimeout(timer);
    // Use only the route verified before this attempt, never a storage hint.
    const id = lastView?.profileId;
    const start = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
      ? () => direct(id) : listen;
    if (!sdk.client) return start();
    connecting = true;
    sdk.client.then(client => {
      connecting = false;
      if (stopped || stopProfile) return;
      db = client.db;
      sdk = {...sdk, doc:client.doc, onSnapshot:client.onSnapshot};
      start();
    }).catch(error => { if (!stopped) fail(error); });
  }

  // Never let a slow/missing callable block live data or supersede a listener.
  async function initial() {
    let view;
    try { view = await sdk.bootstrap({webAccess:true}); }
    catch { connect(); return; }
    if (stopped || profile) return;
    const member = view?.member;
    if (!paused && member?.status === "active" && !member.systemMerchant &&
        member.withdrawalId == null && (member.uid ?? view.profileId) === uid) {
      if (!stopProfile) rememberRoute(db, uid, view.profileId);
      lastView = view;
      initialSite = snapshot(view.site);
      // Poll for a credit while waiting for the live profile. A changed
      // balance or an arriving live profile cancels the second check.
      const busy = view.connectionBurst === true;
      // Advance the first wallet read only. Keep the follow-up in its usual
      // window for a credit that arrives just after the earlier read.
      const moderate = busy && view.moderateBurst === true;
      const advance = moderate ? 650 : 0;
      const firstCheck = busy ? 1300 - advance + Math.random()*150 : 1800;
      const retryDelay = busy ? 1100 + advance : 4000;
      refreshTimer = setTimeout(() => void catchUp(view, retryDelay), firstCheck);
      clearTimeout(timer);
      // Stagger connection setup when a crowd signs in at once. A fallback
      // already in progress must stay attached and has priority once it emits.
      if (!stopProfile && !connecting) {
        // Keep the old short jitter when talking to a server without the hint.
        // Defer to the next task even at zero so receive() can render first.
        if (moderate) {
          // Spread connections across a short window. The live stream takes
          // over from wallet polling as soon as its server snapshot arrives.
          timer = setTimeout(connect, 850 + Math.random()*1500);
        } else if (busy) {
          // Keep early listeners from crowding out other users' second read.
          // A stalled balance lookup still cannot block connection indefinitely.
          const quietUntil = Date.now() + 2800;
          const deadline = Date.now() + 5400;
          const open = () => {
            readyToConnect = undefined;
            connect();
          };
          timer = setTimeout(open, 5400);
          readyToConnect = () => {
            const minimumDelay = Math.max(0, quietUntil - Date.now());
            clearTimeout(timer);
            timer = setTimeout(open, Math.min(minimumDelay + Math.random()*1500, Math.max(0, deadline-Date.now())));
          };
        } else {
          timer = setTimeout(connect, view.connectionBurst === false ? 0 : 80 + Math.random()*520);
        }
      }
      liveDeadline = setTimeout(checkSlowConnection, 30000);
      receive(ordered(snapshot(member)), initialSite);
      return;
    }
    connect();
  }
  if (sdk.bootstrap) {
    timer = setTimeout(connect, 1500);
    void initial();
  } else connect();

  return {
    refresh:manualRefresh,
    revalidate:() => (profile || lastView) && refresh(),
    pauseSite(value) {
      if (stopped || paused === value) return;
      paused = value;
      if (paused) initialSite = refreshed = undefined;
      detachSite();
      sync();
    },
    stop() {
      stopped = true;
      readyToConnect = undefined;
      clearTimeout(timer);
      clearTimeout(refreshTimer);
      clearDeadline();
      stopProfile?.();
      detachSite();
    },
  };
}
