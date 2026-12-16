import { profileAccess, rememberRoute } from "../../public/profile-access.js";

// Keep the subscriptions that produced the initial server snapshots.
// Site access is member-only, so wait for an active profile before attaching it.
export function watchMember(db, uid, sdk, receive, fail) {
  let profile, site, stopSite, revision = 0, stopped = false, paused = false;
  let initialSite, lastView, pendingRead, refreshed;
  let stopProfile, timer, liveDeadline, refreshTimer, readyToConnect;
  const snapshot = data => ({exists:()=>data != null, data:()=>data});
  function clearDeadline() {
    clearTimeout(liveDeadline);
    liveDeadline = undefined;
  }
  function showLive() {
    clearDeadline();
    clearTimeout(refreshTimer);
    if (refreshed) receive(refreshed, site, true);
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
      if (active !== revision || snapshot.metadata?.fromCache) return;
      site = snapshot;
      if (profile) showLive();
    }, error => {
      if (active === revision) fail(error);
    });
  }

  // A late callable response cannot replace a profile updated while it was in flight.
  function refresh() {
    if (stopped || paused || !sdk.bootstrap) return Promise.resolve(false);
    if (pendingRead) return pendingRead;
    const active = revision, previous = profile;
    pendingRead = (async () => {
      const fresh = await sdk.bootstrap();
      if (stopped || paused || active !== revision) return false;
      if (profile !== previous) return canReadSite();
      const member = fresh?.member;
      const expected = profile?.id ?? lastView?.profileId;
      if (!member || (member.uid ?? fresh.profileId) !== uid || member.status !== 'active' ||
          member.systemMerchant || member.withdrawalId != null || fresh.profileId !== expected) return false;
      lastView = fresh;
      initialSite = snapshot(fresh.site);
      refreshed = snapshot(member);
      receive(refreshed, site ?? initialSite, Boolean(profile && site));
      return true;
    })().catch(()=>false).finally(()=>{pendingRead=undefined;});
    return pendingRead;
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
    const verified = await refresh();
    if (stopped || paused || liveDeadline !== guard) return;
    clearDeadline();
    if (!verified) return connectionTimeout();
    liveDeadline = setTimeout(connectionTimeout, 25000);
  }

  // At most two early catch-up reads. Stop once a live profile
  // arrives or the first refresh already shows a changed balance.
  async function catchUp(first, retry = true) {
    if (stopped || paused || profile) return;
    await refresh();
    if (stopped || paused || profile || !lastView) return;
    if (retry && lastView.member.balance === first.member.balance) {
      refreshTimer = setTimeout(() => void catchUp(first, false), first.connectionBurst === true ? 1100 : 4000);
    } else {
      // A second check already gave the credit wave a 1.1s head start.
      // Keep the spreading window but don't add another fixed delay.
      readyToConnect?.(retry ? 500 : 0);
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
      if (!current || stopped || value.metadata?.fromCache) return;
      const account = value.data();
      if (!account || (account.uid ?? id) !== uid) return recover();
      refreshed = undefined;
      profile = value;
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
      profile = snapshot;
      sync();
    }, fail);
  }

  // A slow SDK download must not delay the first view. The timeout fallback
  // and the direct path share the same import and attach at most one listener.
  function connect(start) {
    if (!sdk.client) return start();
    sdk.client.then(client => {
      if (stopped || stopProfile) return;
      db = client.db;
      sdk = {...sdk, doc:client.doc, onSnapshot:client.onSnapshot};
      start();
    }).catch(error => { if (!stopped) fail(error); });
  }

  // Never let a slow/missing callable block live data or supersede a listener.
  async function initial() {
    let view;
    try { view = await sdk.bootstrap(); }
    catch { connect(listen); return; }
    if (stopped || profile) return;
    const member = view?.member;
    if (!paused && member?.status === "active" && !member.systemMerchant &&
        member.withdrawalId == null && (member.uid ?? view.profileId) === uid) {
      if (!stopProfile) rememberRoute(db, uid, view.profileId);
      lastView = view;
      initialSite = snapshot(view.site);
      // During a burst, let the first two balance checks run before opening
      // hundreds of watch streams. Skip the second if the balance changed.
      const busy = view.connectionBurst === true;
      const firstCheck = busy ? 1300 + Math.random()*150 : 1800;
      refreshTimer = setTimeout(() => void catchUp(view), firstCheck);
      clearTimeout(timer);
      // Stagger connection setup when a crowd signs in at once. A fallback
      // already in progress must stay attached and has priority once it emits.
      if (!stopProfile) {
        // Only the authenticated callable can supply a direct route. Session
        // storage alone never authorizes a profile or a site read.
        const id = view.profileId;
        const start = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
          ? () => direct(id) : listen;
        // Keep the old short jitter when talking to a server without the hint.
        // Defer to the next task even at zero so receive() can render first.
        if (busy) {
          // A confirmed balance change can start the listener earlier. Keep
          // the original upper bound even when the catch-up read stalls.
          const deadline = Date.now() + 5400;
          const open = () => {
            readyToConnect = undefined;
            connect(start);
          };
          timer = setTimeout(open, 5400);
          readyToConnect = (minimumDelay) => {
            clearTimeout(timer);
            timer = setTimeout(open, Math.min(minimumDelay + Math.random()*1500, Math.max(0, deadline-Date.now())));
          };
        } else {
          timer = setTimeout(() => connect(start), view.connectionBurst === false ? 0 : 80 + Math.random()*520);
        }
      }
      liveDeadline = setTimeout(checkSlowConnection, 30000);
      receive(snapshot(member), initialSite);
      return;
    }
    connect(listen);
  }
  if (sdk.bootstrap) {
    timer = setTimeout(() => connect(listen), 1500);
    void initial();
  } else connect(listen);

  return {
    refresh,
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
