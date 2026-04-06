export async function decodeAudioFromUrl(fileUrl) {
  const res = await fetch(fileUrl);
  const arrayBuffer = await res.arrayBuffer();
  const audioContext = new (window.AudioContext || window.webkitAudioContext)();
  const audioBuffer = await audioContext.decodeAudioData(arrayBuffer.slice(0));
  return audioBuffer;
}

export function makeWaveformPeaks(audioBuffer, points = 1200) {
  const channel = audioBuffer.getChannelData(0);
  const blockSize = Math.max(1, Math.floor(channel.length / points));
  const peaks = new Array(points).fill(0);
  for (let i = 0; i < points; i += 1) {
    const start = i * blockSize;
    const end = Math.min(channel.length, start + blockSize);
    let max = 0;
    for (let j = start; j < end; j += 1) {
      const v = Math.abs(channel[j]);
      if (v > max) max = v;
    }
    peaks[i] = max;
  }
  return peaks;
}
