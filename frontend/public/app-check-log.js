// Keep only minute, screen group and a fixed error category. Never persist SDK payloads.
const key = "festival:app-check:minutes:v1";
const areas = ["admin","login","site"];
const reasons = ["denied","throttled","recaptcha","network","other"];
export function pendingIssues(now = Date.now()) {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || "[]");
    const minute = Math.floor(now/60000);
    const valid = rows.filter(r => Number.isInteger(r?.minute) && r.minute <= minute &&
      r.minute > minute-2880 && ((areas.includes(r.area) && reasons.includes(r.reason)) ||
        (r.area==="auth" && typeof r.reason==="string" && /^[a-z]{3,12}:(SEC|SYS)-[0-9]{2}$/.test(r.reason))))
      .slice(-20).map(({minute,area,reason}) => ({minute,area,reason}));
    if (valid.length !== rows.length) write(valid);
    return valid;
  } catch { return []; }
}
function write(rows) {
  try {
    if (rows.length) localStorage.setItem(key,JSON.stringify(rows.slice(-20)));
    else localStorage.removeItem(key);
  } catch { /* Diagnostics must not interfere with authentication. */ }
}
const id = row => [row.minute,row.area,row.reason].join("/");
export function recordAppCheck(error, now = Date.now()) {
  const code = String(error?.code || "");
  if (!code.startsWith("appCheck/")) return;
  const reason = code === "appCheck/throttled" ? "throttled" :
    Number(error.customData?.httpStatus) === 403 ? "denied" :
    code.includes("recaptcha") ? "recaptcha" : code.includes("network") ? "network" : "other";
  const page = globalThis.location?.pathname?.split("/").pop();
  const area = page === "admin.html" ? "admin" :
    ["","index.html","signup.html","account-action.html"].includes(page) ? "login" : "site";
  recordIssue(area,reason,now);
}
export function recordIssue(area,reason,now=Date.now()) {
  const rows = pendingIssues(now);
  const row = {minute:Math.floor(now/60000),area,reason};
  if (!rows.some(r => id(r) === id(row))) write([...rows,row]);
}
export function clearSentIssues(sent) {
  const ids = new Set(sent.map(id));
  write(pendingIssues().filter(r => !ids.has(id(r))));
}
