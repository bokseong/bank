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
      if (site) { clearTimeout(liveDeadline); receive(profile, site); }
      return;
    }
    attachSite();
  }

  function attachSite() {
    const active = ++revision;
    stopSite = sdk.onSnapshot(sdk.doc(db, "info", "site"), { includeMetadataChanges: true }, snapshot => {
      if (active !== revision || snapshot.metadata?.fromCache) return;
      site = snapshot;
      if (profile) {
        clearTimeout(liveDeadline);
        receive(profile, site);
      }
    }, error => {
      if (active === revision) fail(error);
    });
  }

  let stopProfile, timer, liveDeadline, refreshTimer;
  const snapshot = data => ({exists:()=>data != null, data:()=>data});
  // One bounded catch-up read only on slow connections. It must never win
  // against a live profile or a change of account, route or withdrawal mode.
  async function catchUp(first) {
    if (stopped || paused || profile) return;
    const active = revision;
    let fresh;
    try { fresh = await sdk.bootstrap(); } catch { return; }
    if (active !== revision || stopped || paused || profile || !fresh || fresh.profileId !== first.profileId) return;
    const member = fresh.member;
    if (member?.uid !== uid || member.status !== 'active' || member.systemMerchant ||
        member.withdrawalId != null || member.balance === first.member.balance) return;
    receive(snapshot(member), site ?? snapshot(fresh.site));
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
      profile = undefined;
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
      refreshTimer = setTimeout(() => void catchUp(view), 2200);
      clearTimeout(timer);
      // Stagger connection setup when a crowd signs in at once. A fallback
      // already in progress must stay attached and has priority once it emits.
      if (!stopProfile) {
        // Only the authenticated callable can supply a direct route. Session
        // storage alone never authorizes a profile or a site read.
        const id = view.profileId;
        const start = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
          ? () => direct(id) : listen;
        timer = setTimeout(start, 120 + Math.random()*1200);
      }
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
      clearTimeout(refreshTimer);
      clearTimeout(liveDeadline);
      stopProfile?.();
      detachSite();
    },
  };
}
