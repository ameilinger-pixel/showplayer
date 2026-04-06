export function computeHardEnd(durationSeconds, trimOutSeconds) {
  const duration = Number(durationSeconds) || 0;
  const trimOut = Number(trimOutSeconds) || 0;
  if (duration <= 0) return 0;
  return trimOut > 0 ? Math.max(0, duration - trimOut) : duration;
}

export function shouldEnterVamp(currentTimeSeconds, vampEnabled, vampStartSeconds, vampEndSeconds) {
  if (!vampEnabled) return false;
  const current = Number(currentTimeSeconds) || 0;
  const start = Number(vampStartSeconds) || 0;
  const end = Number(vampEndSeconds) || 0;
  return end > start && current >= end;
}

export function computeFadeGain(currentTimeSeconds, startSeconds, endSeconds, fadeInSeconds, fadeOutSeconds) {
  const current = Number(currentTimeSeconds) || 0;
  const start = Number(startSeconds) || 0;
  const end = Number(endSeconds) || 0;
  const fadeIn = Math.max(0, Number(fadeInSeconds) || 0);
  const fadeOut = Math.max(0, Number(fadeOutSeconds) || 0);

  let gain = 1;
  if (fadeIn > 0 && current < start + fadeIn) {
    gain = Math.min(gain, Math.max(0, (current - start) / fadeIn));
  }
  if (fadeOut > 0 && end > 0 && current > end - fadeOut) {
    gain = Math.min(gain, Math.max(0, (end - current) / fadeOut));
  }
  return Math.max(0, Math.min(1, gain));
}
