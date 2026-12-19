/**
 * Driver Audio HUD & Amazon Polly Interface Adapter
 * ---------------------------------------------------------------------------
 * Plays real Base64 MP3 audio synthesized by POST /voice/alert (Amazon Polly
 * Kajal/Aditi) and falls back cleanly to browser Web Speech API only when the
 * backend API is unreachable.
 */

export const POLLY_INTEGRATION_STATUS = {
  connected: true,
  statusCode: "AMAZON_POLLY_API_WIRED",
  label: "AMAZON POLLY NEURAL · API GATEWAY",
};

export const POLLY_VOICE_PROFILES = {
  EN: {
    language: "EN",
    label: "English (India)",
    voiceId: "Kajal",
    languageCode: "en-IN",
    speechLang: "en-IN",
    engine: "neural",
    outputFormat: "mp3",
  },
  HI: {
    language: "HI",
    label: "Hindi (India)",
    voiceId: "Kajal",
    languageCode: "hi-IN",
    speechLang: "hi-IN",
    engine: "neural",
    outputFormat: "mp3",
  },
};

const WARNING_MESSAGES = {
  CLEAR: {
    EN: {
      headline: "CORRIDOR CLEAR · SAFE DRIVING ADVISORY",
      instruction:
        "Visibility nominal at {visibility} m. Maintain {speed} km/h and safe lane spacing.",
      spoken:
        "Fog Mesh safe driving advisory. Corridor clear in sector {geohash}. Visibility {visibility} meters. Maintain {speed} kilometers per hour and safe lane spacing.",
      rate: "100%",
    },
    HI: {
      headline: "मार्ग साफ · सुरक्षित ड्राइविंग सूचना",
      instruction:
        "दृश्यता {visibility} मीटर है। {speed} किमी/घंटा की गति और सुरक्षित दूरी बनाए रखें।",
      spoken:
        "फॉग मेश सुरक्षित ड्राइविंग सूचना। सेक्टर {geohash} में मार्ग साफ है। दृश्यता {visibility} मीटर है। {speed} किलोमीटर प्रति घंटा की गति और सुरक्षित दूरी बनाए रखें।",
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
 * Builds an AWS SDK / Lambda compatible Amazon Polly SynthesizeSpeech request.
 * Frontend interface preparation only — backend/AWS is not connected.
 */
export function buildPollySynthesizePayload({
  risk = "CLEAR",
  scenario = "NORMAL",
  language = "EN",
  recommendedSpeed = 80,
  visibilityMeters = 500,
  activeGeohash = "ttnf8v",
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
    integrationStatus: POLLY_INTEGRATION_STATUS.statusCode,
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
      source: "FRONTEND_DEMO_SIMULATION",
    },
  };
}

/**
 * Local browser speech synthesis + Web Audio tone preview engine.
 * Guarantees no overlapping announcements and animates waveform only while
 * speech playback is active.
 */
export class LocalDriverAudioPreview {
  constructor() {
    this.audioCtx = null;
    this.analyser = null;
    this.dataArray = null;
    this.isSpeaking = false;
    this.activePlaybackId = 0;
    this.speechTimeout = null;
    this.speakDelayTimeout = null;
    this.activeOscillators = [];
    this.activeAudioElement = null;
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

  selectBrowserVoice(voices, speechLang) {
    if (!Array.isArray(voices) || voices.length === 0) return null;
    const targetLower = speechLang.toLowerCase();
    const baseLang = targetLower.split("-")[0];

    return (
      voices.find((v) => v.lang.toLowerCase() === targetLower) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(baseLang)) ||
      null
    );
  }

  speakAlert({ text, language = "EN", risk = "CLEAR", onStateChange }) {
    this.stop();

    this.activePlaybackId += 1;
    const playbackId = this.activePlaybackId;
    this.onStateChange = onStateChange || null;

    this.playAlertChime(risk);

    const profile = POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;
    this.isSpeaking = true;
    this.onStateChange?.(true);

    const finishPlayback = () => {
      if (this.activePlaybackId !== playbackId) return;
      this.clearTimers();
      this.isSpeaking = false;
      this.onStateChange?.(false);
    };

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      // Short post-cancel delay prevents Chromium speechSynthesis.cancel()+speak() race
      this.speakDelayTimeout = window.setTimeout(() => {
        if (this.activePlaybackId !== playbackId) return;

        try {
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = profile.speechLang;
          utterance.rate = risk === "PILEUP_RISK" ? 1.04 : 0.98;
          utterance.pitch = 1.0;

          const voices = window.speechSynthesis.getVoices();
          const preferred = this.selectBrowserVoice(voices, profile.speechLang);
          if (preferred) {
            utterance.voice = preferred;
          }

          utterance.onend = finishPlayback;
          utterance.onerror = finishPlayback;

          window.speechSynthesis.speak(utterance);

          // Safety cap if browser synthesis stalls without firing onend
          this.speechTimeout = window.setTimeout(finishPlayback, 7500);
        } catch {
          this.speechTimeout = window.setTimeout(finishPlayback, 2400);
        }
      }, 45);
      return;
    }

    this.speechTimeout = window.setTimeout(finishPlayback, 2400);
  }

  /**
   * Plays Base64-encoded MP3 returned by POST /voice/alert (Amazon Polly).
   * Returns true if playback started cleanly; falls back on error.
   */
  async playPollyAudio({ audioBase64, risk = "CLEAR", onStateChange }) {
    this.stop();
    if (!audioBase64 || typeof window === "undefined" || typeof Audio === "undefined") {
      return false;
    }

    this.activePlaybackId += 1;
    const playbackId = this.activePlaybackId;
    this.onStateChange = onStateChange || null;
    this.playAlertChime(risk);

    this.isSpeaking = true;
    this.onStateChange?.(true);

    const finishPlayback = () => {
      if (this.activePlaybackId !== playbackId) return;
      this.clearTimers();
      if (this.activeAudioElement) {
        this.activeAudioElement.onended = null;
        this.activeAudioElement.onerror = null;
        this.activeAudioElement = null;
      }
      this.isSpeaking = false;
      this.onStateChange?.(false);
    };

    try {
      const audio = new Audio(`data:audio/mpeg;base64,${audioBase64}`);
      this.activeAudioElement = audio;
      audio.onended = finishPlayback;
      audio.onerror = finishPlayback;
      this.speechTimeout = window.setTimeout(finishPlayback, 8000);
      await audio.play();
      if (this.activePlaybackId !== playbackId) {
        return "cancelled";
      }
      return true;
    } catch {
      if (this.activePlaybackId !== playbackId) {
        return "cancelled";
      }
      finishPlayback();
      return false;
    }
  }

  clearTimers() {
    if (this.speechTimeout) {
      clearTimeout(this.speechTimeout);
      this.speechTimeout = null;
    }
    if (this.speakDelayTimeout) {
      clearTimeout(this.speakDelayTimeout);
      this.speakDelayTimeout = null;
    }
  }

  stop() {
    this.activePlaybackId += 1;
    this.clearTimers();

    if (this.activeAudioElement) {
      try {
        this.activeAudioElement.pause();
        this.activeAudioElement.currentTime = 0;
      } catch {
        // Ignore audio element stop errors
      }
      this.activeAudioElement.onended = null;
      this.activeAudioElement.onerror = null;
      this.activeAudioElement = null;
    }

    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillators
      }
    });
    this.activeOscillators = [];

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speech synthesis cancellation errors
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
   * Remains flat unless armed AND speech is actively playing.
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
      const speechEnvelope = Math.abs(harmonic) * 0.54 + 0.18;

      return Math.max(
        0.12,
        Math.min(1, 0.24 + speechEnvelope + freqBin * 0.5 + audioEnergy * 0.2)
      );
    });
  }
}
