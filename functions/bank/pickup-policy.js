// Keep the list visible for at least the pickup window, including after a console edit.
export function pickupPolicy(settings={}) {
  const seconds=(value,fallback,min,max)=>Number.isFinite(value)?Math.max(min,Math.min(max,Math.trunc(value))):fallback;
  const noShowGraceSeconds=seconds(settings.noShowGraceSeconds,60,10,600);
  const noShowListSeconds=Math.max(noShowGraceSeconds,seconds(settings.noShowListSeconds,180,30,3600));
  return {noShowGraceSeconds,noShowListSeconds};
}
