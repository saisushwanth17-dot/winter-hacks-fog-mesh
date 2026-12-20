/**
 * Driver Audio HUD & Amazon Polly Interface Adapter
 * ---------------------------------------------------------------------------
 * Prepares structured Amazon Polly Neural TTS / SSML payloads for English
 * and Hindi driver safety advisories.
 *
 * NOTE: AWS credentials and backend Lambda/API Gateway integration are NOT
 * implemented in this frontend-only module. Local audio playback uses browser
 * Web Speech API synthesis + Web Audio API tones as an offline demo preview.
 */

export const POLLY_INTEGRATION_STATUS = {
  connected: false,
  statusCode: "NEURAL_SSML_LOCAL_SYNTHESIS",
  label: "AMAZON POLLY SSML · LOCAL WEB SPEECH ENGINE",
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
  CLEAR: { speed: 80, visibility: 500 },
  PATCHY_FOG: { speed: 50, visibility: 120 },
  PILEUP_RISK: { speed: 20, visibility: 20 },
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
      source: "LIVE_API",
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
   * Decodes and plays Base64-encoded audio returned by POST /voice/alert
   * through the existing Web Audio AnalyserNode so the waveform reacts
   * directly to real backend audio.
   */
  async playAudioBase64({ audioBase64, risk = "CLEAR", onStateChange }) {
    if (!audioBase64 || typeof audioBase64 !== "string") {
      throw new Error("Missing audioBase64 payload from /voice/alert");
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
      ? audioBase64.split(",")[1]
      : audioBase64;
    const binary = atob(base64Clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
    if (this.activePlaybackId !== playbackId) {
      return;
    }

    this.playAlertChime(risk);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.analyser);
    this.activeBufferSource = source;

    this.isSpeaking = true;
    this.onStateChange?.(true);

    source.onended = () => {
      if (this.activePlaybackId !== playbackId) return;
      this.activeBufferSource = null;
      this.isSpeaking = false;
      this.onStateChange?.(false);
    };

    source.start(0);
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

    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillators
      }
    });
    this.activeOscillators = [];

    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.stop();
      } catch {
        // Ignore already-stopped audio buffer sources
      }
      this.activeBufferSource = null;
    }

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
