/**
 * Driver Audio HUD & Amazon Polly Audio Playback Service
 * ---------------------------------------------------------------------------
 * Strictly Amazon Polly-only audio architecture for English (en-IN) and Hindi
 * (hi-IN). All browser Web Speech API / speechSynthesis fallbacks are removed.
 *
 * Audio playback decodes Base64 MP3 returned by POST /voice/alert through a
 * Web Audio AudioContext + AnalyserNode so the waveform animates directly from
 * real Polly audio.
 */

export const POLLY_INTEGRATION_STATUS = {
  connected: false,
  statusCode: "AWAITING_POLLY_SYNTHESIS",
  label: "AMAZON POLLY · AWAITING SYNTHESIS",
};

export const POLLY_VOICE_PROFILES = {
  EN: {
    language: "EN",
    label: "English (India)",
    voiceId: "Kajal",
    languageCode: "en-IN",
    engine: "neural",
    outputFormat: "mp3",
  },
  HI: {
    language: "HI",
    label: "Hindi (India)",
    voiceId: "Kajal",
    languageCode: "hi-IN",
    engine: "neural",
    outputFormat: "mp3",
  },
};

// backend/voice/polly_service.py serves a 0.2s silent MP3 (~1600 base64 chars)
// when MOCK_POLLY=true. Real Polly neural/standard alerts are substantially larger.
const MIN_PLAYABLE_POLLY_BASE64_LENGTH = 2500;

export function isPlayablePollyAudio(response) {
  if (!response || typeof response !== "object") return false;
  if (response.mock === true) return false;
  const audioBase64 = response.audioBase64;
  if (typeof audioBase64 !== "string") return false;
  const clean = audioBase64.includes(",")
    ? audioBase64.split(",")[1].trim()
    : audioBase64.trim();
  return clean.length >= MIN_PLAYABLE_POLLY_BASE64_LENGTH;
}

const WARNING_MESSAGES = {
  CLEAR: {
    EN: {
      headline: "CORRIDOR CLEAR · SAFE DRIVING ADVISORY",
      instruction:
        "Visibility nominal at {visibility} m. Maintain {speed} km/h and safe lane spacing.",
      spoken:
        "ZeroVis safe driving advisory. Corridor clear in sector {geohash}. Visibility {visibility} meters. Maintain {speed} kilometers per hour and safe lane spacing.",
      rate: "100%",
    },
    HI: {
      headline: "मार्ग साफ · सुरक्षित ड्राइविंग सूचना",
      instruction:
        "दृश्यता {visibility} मीटर है। {speed} किमी/घंटा की गति और सुरक्षित दूरी बनाए रखें।",
      spoken:
        "ज़ीरोविज़ सुरक्षित ड्राइविंग सूचना। सेक्टर {geohash} में मार्ग साफ है। दृश्यता {visibility} मीटर है। {speed} किलोमीटर प्रति घंटा की गति और सुरक्षित दूरी बनाए रखें।",
      rate: "98%",
    },
  },
  PATCHY_FOG: {
    EN: {
      headline: "REDUCED VISIBILITY · STATIONARY VEHICLE IN PATCHY FOG",
      instruction:
        "Patchy fog in GeoHash #{geohash}: visibility reduced to {visibility} m. Reduce speed to {speed} km/h.",
      spoken:
        "Caution. Reduced visibility in patchy fog, sector {geohash}. Visibility {visibility} meters with a stationary vehicle ahead. Recommended speed {speed} kilometers per hour.",
      rate: "95%",
    },
    HI: {
      headline: "कम दृश्यता · आंशिक कोहरे में खड़ा वाहन चेतावनी",
      instruction:
        "जियोहैश #{geohash} में दृश्यता घटकर {visibility} मीटर है। अनुशंसित गति {speed} किमी/घंटा रखें।",
      spoken:
        "सावधान। सेक्टर {geohash} में आंशिक कोहरे के कारण दृश्यता घटकर {visibility} मीटर रह गई है और आगे एक वाहन खड़ा है। अनुशंसित गति {speed} किलोमीटर प्रति घंटा रखें।",
      rate: "95%",
    },
  },
  PILEUP_RISK: {
    EN: {
      headline: "EMERGENCY COLLISION RISK · BLACK-FOG CONVOY",
      instruction:
        "Pileup risk in GeoHash #{geohash}: visibility {visibility} m. Slow to {speed} km/h and enable hazard lights.",
      spoken:
        "Emergency collision risk warning! Black fog convoy in sector {geohash}. Visibility {visibility} meters. Reduce speed to {speed} kilometers per hour immediately.",
      rate: "92%",
    },
    HI: {
      headline: "आपातकालीन टक्कर चेतावनी · घना काला कोहरा",
      instruction:
        "जियोहैश #{geohash} में दृश्यता केवल {visibility} मीटर है। गति {speed} किमी/घंटा करें और हैज़र्ड लाइट चालू करें।",
      spoken:
        "आपातकालीन टक्कर चेतावनी! सेक्टर {geohash} में घना काला कोहरा और काफिला है। दृश्यता केवल {visibility} मीटर है। तुरंत गति {speed} किलोमीटर प्रति घंटा करें।",
      rate: "92%",
    },
  },
};

const DEFAULT_PARAMS_BY_RISK = {
  CLEAR: { speed: 90, visibility: 500 },
  PATCHY_FOG: { speed: 45, visibility: 120 },
  PILEUP_RISK: { speed: 25, visibility: 20 },
};

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function getLocalizedWarning({
  risk = "CLEAR",
  language = "EN",
  activeGeohash = "ttnf8v",
  recommendedSpeed,
  visibilityMeters,
}) {
  const riskGroup = WARNING_MESSAGES[risk] || WARNING_MESSAGES.CLEAR;
  const template = riskGroup[language] || riskGroup.EN;
  const defaults = DEFAULT_PARAMS_BY_RISK[risk] || DEFAULT_PARAMS_BY_RISK.CLEAR;

  const speedVal = recommendedSpeed ?? defaults.speed;
  const visibilityVal = visibilityMeters ?? defaults.visibility;

  const replaceTokens = (text) =>
    text
      .replace(/\{geohash\}/g, String(activeGeohash))
      .replace(/\{speed\}/g, String(speedVal))
      .replace(/\{visibility\}/g, String(visibilityVal));

  return {
    headline: replaceTokens(template.headline),
    instruction: replaceTokens(template.instruction),
    spoken: replaceTokens(template.spoken),
    rate: template.rate,
  };
}

/**
 * Builds an inspectable Amazon Polly SynthesizeSpeech SSML preview matching the
 * selected language (en-IN / hi-IN) and active corridor telemetry.
 */
export function buildPollySynthesizePayload({
  risk = "CLEAR",
  scenario = "NORMAL",
  language = "EN",
  recommendedSpeed = 90,
  visibilityMeters = 500,
  activeGeohash = "ttnf8v",
  integrationStatus = POLLY_INTEGRATION_STATUS.statusCode,
}) {
  const profile = POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;
  const warning = getLocalizedWarning({
    risk,
    language,
    activeGeohash,
    recommendedSpeed,
    visibilityMeters,
  });

  const ssml = `<speak><prosody rate="${warning.rate}">${escapeXml(
    warning.spoken
  )}</prosody></speak>`;

  return {
    service: "AmazonPolly.SynthesizeSpeech",
    integrationStatus,
    request: {
      Engine: profile.engine,
      LanguageCode: profile.languageCode,
      OutputFormat: profile.outputFormat,
      TextType: "ssml",
      VoiceId: profile.voiceId,
      Text: ssml,
    },
    telemetryContext: {
      scenario,
      risk,
      activeGeohash,
      recommendedSpeedKmh: recommendedSpeed,
      visibilityMeters,
      source: "LIVE_API",
    },
  };
}

/**
 * Web Audio playback engine for Amazon Polly Base64 MP3 responses.
 * Strictly cancels prior playback via monotonic playback IDs and routes decoded
 * Polly MP3 audio through an AnalyserNode for real-time waveform rendering.
 */
export class LocalDriverAudioPreview {
  constructor() {
    this.audioCtx = null;
    this.analyser = null;
    this.dataArray = null;
    this.isSpeaking = false;
    this.activePlaybackId = 0;
    this.speechTimeout = null;
    this.activeOscillators = [];
    this.activeBufferSource = null;
    this.onStateChange = null;
  }

  ensureAudioContext() {
    if (typeof window === "undefined") return null;
    const AudioContextCtor =
      window.AudioContext || window.webkitAudioContext || null;
    if (!AudioContextCtor) return null;

    if (!this.audioCtx) {
      this.audioCtx = new AudioContextCtor();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 64;
      this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.connect(this.audioCtx.destination);
    }

    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {});
    }

    return this.audioCtx;
  }

  playAlertChime(risk) {
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.analyser) return;

    const now = ctx.currentTime;
    const notes =
      risk === "PILEUP_RISK"
        ? [880, 660, 880]
        : risk === "PATCHY_FOG"
          ? [660, 520]
          : [520];

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.13;

      osc.type = risk === "PILEUP_RISK" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.1, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.11);

      osc.connect(gain);
      gain.connect(this.analyser);

      this.activeOscillators.push(osc);
      osc.onended = () => {
        this.activeOscillators = this.activeOscillators.filter(
          (item) => item !== osc
        );
      };

      osc.start(start);
      osc.stop(start + 0.12);
    });
  }

  /**
   * Decodes and plays Base64-encoded MP3 audio returned by POST /voice/alert
   * through the Web Audio AnalyserNode so the waveform reacts directly to
   * Amazon Polly audio. Returns true if playback started, or "cancelled" if
   * superseded/stopped before playback began. Throws on missing/invalid audio.
   */
  async playAudioBase64({ audioBase64, risk = "CLEAR", onStateChange }) {
    if (!audioBase64 || typeof audioBase64 !== "string") {
      throw new Error("Missing audioBase64 payload from Amazon Polly.");
    }

    this.stop();

    this.activePlaybackId += 1;
    const playbackId = this.activePlaybackId;
    this.onStateChange = onStateChange || null;

    const ctx = this.ensureAudioContext();
    if (!ctx || !this.analyser) {
      throw new Error("Web Audio API is unavailable in this browser.");
    }

    const base64Clean = audioBase64.includes(",")
      ? audioBase64.split(",")[1].trim()
      : audioBase64.trim();

    let binary;
    try {
      binary = atob(base64Clean);
    } catch {
      throw new Error("Invalid Base64 audio payload returned by /voice/alert.");
    }

    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    if (this.activePlaybackId !== playbackId) {
      return "cancelled";
    }

    this.playAlertChime(risk);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);
    this.activeBufferSource = source;

    this.isSpeaking = true;
    this.onStateChange?.(true);

    const finishPlayback = () => {
      if (this.activePlaybackId !== playbackId) return;
      this.clearTimers();
      if (this.activeBufferSource === source) {
        source.onended = null;
        this.activeBufferSource = null;
      }
      this.isSpeaking = false;
      this.onStateChange?.(false);
    };

    source.onended = finishPlayback;
    const maxDurationMs = Math.max(
      2500,
      Math.ceil((audioBuffer.duration || 6) * 1000) + 1000
    );
    this.speechTimeout = window.setTimeout(finishPlayback, maxDurationMs);

    source.start(0);
    return true;
  }

  /**
   * Compatibility alias forwarding directly to playAudioBase64 (Polly-only).
   */
  playPollyAudio(options) {
    return this.playAudioBase64(options);
  }

  clearTimers() {
    if (this.speechTimeout) {
      clearTimeout(this.speechTimeout);
      this.speechTimeout = null;
    }
  }

  stop() {
    this.activePlaybackId += 1;
    this.clearTimers();

    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore already-stopped oscillators
      }
    });
    this.activeOscillators = [];

    if (this.activeBufferSource) {
      const source = this.activeBufferSource;
      this.activeBufferSource = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore already-stopped audio buffer sources
      }
      try {
        source.disconnect();
      } catch {
        // Ignore already-disconnected audio buffer sources
      }
    }

    const wasSpeaking = this.isSpeaking;
    this.isSpeaking = false;
    if (wasSpeaking) {
      this.onStateChange?.(false);
    }
  }

  /**
   * Returns normalized bar levels (0..1) for the Driver Audio HUD waveform.
   * Remains flat unless armed AND Polly audio is actively playing.
   */
  sampleWaveformBars(barCount, { armed, isSpeaking, tick }) {
    const idleBaseline = new Array(barCount).fill(0.08);
    if (!armed || (!this.isSpeaking && !isSpeaking)) {
      return idleBaseline;
    }

    let audioEnergy = 0;
    if (this.analyser && this.dataArray) {
      this.analyser.getByteFrequencyData(this.dataArray);
      const sum = this.dataArray.reduce((acc, v) => acc + v, 0);
      audioEnergy = sum / (this.dataArray.length * 255);
    }

    return idleBaseline.map((_, i) => {
      const freqBin =
        this.dataArray && this.dataArray.length > 0
          ? this.dataArray[i % this.dataArray.length] / 255
          : 0;
      const harmonic =
        Math.sin(tick * 0.22 + i * 0.55) * 0.5 +
        Math.cos(tick * 0.14 - i * 0.35) * 0.5;
      const speechEnvelope =
        audioEnergy > 0.01 ? Math.abs(harmonic) * 0.24 : Math.abs(harmonic) * 0.42 + 0.14;

      return Math.max(
        0.1,
        Math.min(1, 0.12 + speechEnvelope + freqBin * 0.72 + audioEnergy * 0.22)
      );
    });
  }
}
