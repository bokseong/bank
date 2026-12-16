import { profileAccess } from "../../public/profile-access.js";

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
      site = snapshot;
      receive(profile, site);
    }, error => {
      if (active === revision) fail(error);
    });
  }

  const stopProfile = profileAccess(db, uid, sdk).watch(snapshot => {
    if (stopped || snapshot.metadata?.fromCache) return;
    profile = snapshot;
    sync();
  }, fail);

  return {
    pauseSite(value) {
      if (stopped || paused === value) return;
      paused = value;
      detachSite();
      sync();
    },
    stop() {
      stopped = true;
      stopProfile();
      detachSite();
    },
  };
}
