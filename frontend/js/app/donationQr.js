// The public booth QR carries no price or payment authority.
export function donationUrl(boothId, token) {
  const url = new URL(import.meta.env.BASE_URL+'payment.html', location.origin);
  url.hash = new URLSearchParams({donation:boothId, token}).toString();
  return url.href;
}

export function parseDonationQr(text) {
  if (!/^https?:/.test(text)) return null;
  const url = new URL(text);
  const fields = new URLSearchParams(url.hash.slice(1));
  const boothId = fields.get('donation'), token = fields.get('token');
  if (!boothId || !/^[\w-]{1,128}$/.test(boothId) || !/^[a-f0-9]{32}$/.test(token) ||
      url.href !== donationUrl(boothId,token)) return null;
  return {boothId,token};
}
