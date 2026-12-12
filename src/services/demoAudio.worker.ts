interface AudioRequest {
  id: number;
  baseFreq: number;
}

interface AudioResponse {
  id: number;
  dataUri?: string;
  error?: string;
}

self.addEventListener("message", (event: MessageEvent<AudioRequest>) => {
  const { id, baseFreq } = event.data;
  try {
    const sampleRate = 22050;
    const durationSec = 16;
    const numSamples = sampleRate * durationSec;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);

    const chords = [
      [1, 5 / 4, 3 / 2],
      [3 / 4, 1, 9 / 8],
      [5 / 6, 1, 5 / 4],
      [2 / 3, 5 / 6, 1],
    ];
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const localT = t % 4;
      const env = Math.min(1, localT * 4) * Math.exp(-localT * 0.45);
      const ratios = chords[Math.floor(t / 4) % chords.length];
      const wave =
        (Math.sin(2 * Math.PI * baseFreq * ratios[0] * t) +
          0.7 * Math.sin(2 * Math.PI * baseFreq * ratios[1] * t) +
          0.6 * Math.sin(2 * Math.PI * baseFreq * ratios[2] * t) +
          0.35 * Math.sin(2 * Math.PI * baseFreq * 2 * ratios[0] * t)) /
        3.0;
      const sample = Math.max(-1, Math.min(1, wave * env * 0.45));
      view.setInt16(44 + i * 2, sample * 32767, true);
    }

    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 8192;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const response: AudioResponse = { id, dataUri: `data:audio/wav;base64,${btoa(binary)}` };
    self.postMessage(response);
  } catch (error) {
    const response: AudioResponse = {
      id,
      error: error instanceof Error ? error.message : String(error),
    };
    self.postMessage(response);
  }
});
