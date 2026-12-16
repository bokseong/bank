import { profileAccess, rememberRoute } from "../../public/profile-access.js";

// Keep the subscriptions that produced the initial server snapshots.
// Site access is member-only, so wait for an active profile before attaching it.
export function watchMember(db, uid, sdk, receive, fail) {
  let profile, site, stopSite, revision = 0, stopped = false, paused = false;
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
      clearTimeout(liveDeadline);
      receive(profile, site);
      return;
    }
    if (stopSite) {
      if (site) receive(profile, site);
      return;
    }
    const active = ++revision;
    stopSite = sdk.onSnapshot(sdk.doc(db, "info", "site"), { includeMetadataChanges: true }, snapshot => {
      if (active !== revision || snapshot.metadata?.fromCache) return;
      clearTimeout(liveDeadline);
      site = snapshot;
      receive(profile, site);
    }, error => {
      if (active === revision) fail(error);
    });
  }

  let stopProfile, timer, liveDeadline;
  function listen() {
    if (stopped || stopProfile) return;
    clearTimeout(timer);
    stopProfile = profileAccess(db, uid, sdk).watch(snapshot => {
      if (stopped || snapshot.metadata?.fromCache) return;
      profile = snapshot;
      sync();
    }, fail);
  }

  // Never let a slow/missing callable block live data or supersede a listener.
  async function initial() {
    let view;
    try { view = await sdk.bootstrap(); }
    catch { listen(); return; }
    if (stopped || profile) return;
    const member = view?.member;
    if (!paused && member?.status === "active" && !member.systemMerchant &&
        member.withdrawalId == null && (member.uid ?? view.profileId) === uid) {
      if (!stopProfile) rememberRoute(db, uid, view.profileId);
      const snapshot = data => ({exists:()=>data != null, data:()=>data});
      clearTimeout(timer);
      // Stagger connection setup when a crowd signs in at once. A fallback
      // already in progress must stay attached and has priority once it emits.
      if (!stopProfile) timer = setTimeout(listen, 120 + Math.random()*120);
      liveDeadline = setTimeout(() => {
        if (!stopped) fail(new Error("실시간 연결이 지연되고 있습니다. 다시 로그인해 주세요."));
      }, 30000);
      receive(snapshot(member), snapshot(view.site));
      return;
    }
    listen();
  }
  if (sdk.bootstrap) {
    timer = setTimeout(listen, 1500);
    void initial();
  } else listen();

  return {
    pauseSite(value) {
      if (stopped || paused === value) return;
      paused = value;
      detachSite();
      sync();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(liveDeadline);
      stopProfile?.();
      detachSite();
    },
  };
}
