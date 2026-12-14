export function operatorGateKey(user, profile, policy) {
  if (!policy?.enabled || !user || profile?.status !== 'active' ||
      !['admin1','admin','admin2','field_admin','admin3','deposit_checker'].includes(profile.role)) return '';
  return JSON.stringify([user.uid,profile.role,policy.version]);
}
