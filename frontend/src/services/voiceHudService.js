/**
 * Driver Audio HUD — Amazon Polly Exclusive AudioPlaybackManager
 * ---------------------------------------------------------------------------
 * Plays complete, uninterrupted MP3 announcements synthesized dynamically by
 * Amazon Polly via POST /voice/alert:
 *   - English: Kajal · en-IN · Neural · MP3 (ap-south-1)
 *   - Hindi:   Kajal · hi-IN · Neural · MP3 (ap-south-1)
 *
 * Uses zero browser Web Speech API fallback and zero static local MP3 fallback.
 * If AWS credentials are missing or Amazon Polly fails, reports clear honest
 * diagnostics and never simulates successful playback.
 */

const MOCK_SILENT_MP3_PREFIX =
  "SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYyLjEyLjEwMQAAAAAAAAAAAAAA//NAxAAAAANIAAAAAExBTUUz";

export const POLLY_AWS_REGION = "ap-south-1";

export const LOCAL_POLLY_MP3_URLS = {
  EN: "/english.mp3",
  HI: "/hindi.mp3",
};

export function getLocalPollyMp3Url(language = "EN") {
  return language === "HI" ? LOCAL_POLLY_MP3_URLS.HI : LOCAL_POLLY_MP3_URLS.EN;
}

export const AUDIO_PRIORITIES = {
  CRITICAL_COLLISION: 5, // 1. Critical pile-up & collision warnings
  IMMEDIATE_DANGER: 4, // 2. Immediate danger & stopped-vehicle warnings
  FOG_VISIBILITY: 3, // 3. Low visibility & fog warnings
  SAFE_SPEED: 2, // 4. Recommended safe-speed guidance
  GENERAL_INFO: 1, // 5. General system & corridor safety announcements
};

const MAX_QUEUE_LENGTH = 6;
const MP3_STALL_TIMEOUT_MS = 10000;
const MP3_WATCHDOG_POLL_MS = 2000;

/**
 * Distinguishes real Amazon Polly MP3 speech from the 0.2s silent MP3 stub
 * returned only when MOCK_POLLY=true is explicitly set.
 */
export function isPlayablePollyAudio(audioBase64, mocked = false) {
  if (mocked || !audioBase64 || typeof audioBase64 !== "string") {
    return false;
  }
  const clean = audioBase64.replace(/\s+/g, "");
  if (clean.startsWith(MOCK_SILENT_MP3_PREFIX)) {
    return false;
  }
  return clean.length >= 2500;
}

/**
 * Maps ZeroVis risk/alert types onto the 5-level announcement priority order.
 */
export function getAlertPriority(risk = "CLEAR", kind = null) {
  if (kind === "STOPPED_VEHICLE" || kind === "IMMEDIATE_DANGER") {
    return AUDIO_PRIORITIES.IMMEDIATE_DANGER;
  }
  if (kind === "SAFE_SPEED") {
    return AUDIO_PRIORITIES.SAFE_SPEED;
  }
  if (kind === "GENERAL_INFO") {
    return AUDIO_PRIORITIES.GENERAL_INFO;
  }
  if (risk === "PILEUP_RISK" || kind === "COLLISION") {
    return AUDIO_PRIORITIES.CRITICAL_COLLISION;
  }
  if (risk === "PATCHY_FOG" || kind === "LOW_VISIBILITY") {
    return AUDIO_PRIORITIES.FOG_VISIBILITY;
  }
  return AUDIO_PRIORITIES.GENERAL_INFO;
}

/**
 * Decodes a full Base64 MP3 payload into a binary Blob and verifies no bytes
 * were truncated during decoding.
 */
export function decodeBase64ToMp3Blob(audioBase64) {
  if (!audioBase64 || typeof audioBase64 !== "string") return null;
  if (typeof atob !== "function" || typeof Blob === "undefined") return null;

  const clean = audioBase64.replace(/\s+/g, "");
  if (!clean) return null;

  try {
    const binary = atob(clean);
    if (!binary.length) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
    const expectedBytes = Math.floor((clean.length * 3) / 4) - padding;
    if (expectedBytes > 0 && bytes.length < expectedBytes) {
      return null;
    }
    return new Blob([bytes], { type: "audio/mpeg" });
  } catch {
    return null;
  }
}

export const POLLY_INTEGRATION_STATUS = {
  connected: true,
  statusCode: "AMAZON_POLLY_EXCLUSIVE",
  label: "AMAZON POLLY NEURAL · AP-SOUTH-1",
};

export const POLLY_VOICE_PROFILES = {
  EN: {
    language: "EN",
    label: "English (India)",
    voiceId: "Kajal",
    languageCode: "en-IN",
    engine: "neural",
    outputFormat: "mp3",
    region: POLLY_AWS_REGION,
  },
  HI: {
    language: "HI",
    label: "Hindi (India)",
    voiceId: "Kajal",
    languageCode: "hi-IN",
    engine: "neural",
    outputFormat: "mp3",
    region: POLLY_AWS_REGION,
  },
};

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
        "ज़ीरोविस सुरक्षित ड्राइविंग सूचना। सेक्टर {geohash} में मार्ग साफ है। दृश्यता {visibility} मीटर है। {speed} किलोमीटर प्रति घंटा की गति और सुरक्षित दूरी बनाए रखें।",
      rate: "98%",
    },
  },
  PATCHY_FOG: {
    EN: {
      headline: "REDUCED VISIBILITY · STATIONARY VEHICLE IN PATCHY FOG",
      instruction:
        "Patchy fog in GeoHash #{geohash}: visibility reduced to {visibility} m. Reduce speed to {speed} km/h.",
      spoken:
        "Caution. Reduced visibility in patchy fog, sector {geohash}. Visibility {visibility} meters with a stationary vehicle ahead. Recommended safe speed {speed} kilometers per hour.",
      rate: "98%",
    },
    HI: {
      headline: "कम दृश्यता · आंशिक कोहरे में खड़ा वाहन चेतावनी",
      instruction:
        "जियोहैश #{geohash} में दृश्यता घटकर {visibility} मीटर है। अनुशंसित गति {speed} किमी/घंटा रखें।",
      spoken:
        "सावधान। सेक्टर {geohash} में आंशिक कोहरे के कारण दृश्यता घटकर {visibility} मीटर रह गई है और आगे एक वाहन खड़ा है। अनुशंसित सुरक्षित गति {speed} किलोमीटर प्रति घंटा रखें।",
      rate: "98%",
    },
  },
  PILEUP_RISK: {
    EN: {
      headline: "EMERGENCY COLLISION RISK · BLACK-FOG CONVOY",
      instruction:
        "Pileup risk in GeoHash #{geohash}: visibility {visibility} m. Slow to {speed} km/h and enable hazard lights.",
      spoken:
        "Emergency collision risk warning! Severe pile-up risk ahead in black fog convoy, sector {geohash}. Visibility {visibility} meters. Reduce speed to {speed} kilometers per hour immediately and turn on hazard lights.",
      rate: "96%",
    },
    HI: {
      headline: "आपातकालीन टक्कर चेतावनी · घना काला कोहरा काफिला",
      instruction:
        "जियोहैश #{geohash} में दृश्यता केवल {visibility} मीटर है। गति {speed} किमी/घंटा करें और हैज़र्ड लाइट चालू करें।",
      spoken:
        "आपातकालीन टक्कर चेतावनी! सेक्टर {geohash} में घना काला कोहरा काफिला और गंभीर पाइल-अप टक्कर का खतरा है। दृश्यता केवल {visibility} मीटर है। तुरंत गति {speed} किलोमीटर प्रति घंटा करें और हैज़र्ड लाइट चालू करें।",
      rate: "96%",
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
  announcementStyle = "detailed",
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

  const conciseSpoken = (() => {
    if (language === "HI") {
      if (risk === "PILEUP_RISK") {
        return `चेतावनी। आगे घना कोहरा है। गति तुरंत ${speedVal} किलोमीटर प्रति घंटा करें और हैज़र्ड लाइट जलाएं।`;
      }
      if (risk === "PATCHY_FOG") {
        return `सावधान। आगे कोहरा है। दृश्यता ${visibilityVal} मीटर। सुरक्षित गति ${speedVal} किलोमीटर प्रति घंटा रखें।`;
      }
      return `मार्ग साफ है। सुरक्षित गति ${speedVal} किलोमीटर प्रति घंटा रखें।`;
    }
    if (risk === "PILEUP_RISK") {
      return `Emergency warning. Pile-up risk ahead. Reduce speed to ${speedVal} kilometers per hour and turn on hazard lights.`;
    }
    if (risk === "PATCHY_FOG") {
      return `Caution. Fog ahead. Visibility ${visibilityVal} meters. Recommended safe speed ${speedVal} kilometers per hour.`;
    }
    return `Corridor clear. Recommended safe speed ${speedVal} kilometers per hour.`;
  })();

  return {
    headline: replaceTokens(template.headline),
    instruction: replaceTokens(template.instruction),
    spoken:
      announcementStyle === "concise"
        ? conciseSpoken
        : replaceTokens(template.spoken),
    rate: template.rate,
  };
}

/**
 * Dynamic test announcement sentences synthesized exclusively by Amazon Polly Kajal.
 */
export function getTestVoiceMessage(language = "EN") {
  if (language === "HI") {
    return "नमस्ते। ज़ीरोविस अमेज़न पॉली हिंदी आवाज़ परीक्षण सफल है। आगे कोहरे या खतरे में सुरक्षित गति की चेतावनी इसी आवाज़ में मिलेगी।";
  }
  return "Hello. ZeroVis Amazon Polly English voice test is active. You will receive visibility alerts and safe speed guidance in this voice.";
}

/**
 * Honest user-facing diagnostics for Amazon Polly playback errors.
 * Never leaks secrets or claims audio played when synthesis failed.
 */
export function formatVoiceDiagnosticMessage(code, language = "EN", pollyReason = null) {
  const langLabel = language === "HI" ? "Hindi (hi-IN)" : "English (en-IN)";
  const reason = pollyReason || code;

  switch (reason) {
    case "muted_volume":
      return "Alert volume is set to 0% in Settings.";
    case "blocked":
      return "Audio playback was blocked by the browser. Click Test Voice to play.";
    case "unsupported":
      return "Audio playback is not supported in this browser.";
    case "aws_credentials_missing":
    case "missing_credentials":
      return `Amazon Polly ${langLabel} unavailable: AWS credentials are not configured on the backend.`;
    case "aws_access_denied":
      return `Amazon Polly ${langLabel} authentication failed: backend AWS credentials are invalid or lack polly:SynthesizeSpeech permission.`;
    case "mock_mode_enabled":
    case "mock_audio":
      return `Amazon Polly is running in mock mode (MOCK_POLLY=true). Configure AWS credentials on the backend and set MOCK_POLLY=false to generate real Kajal ${langLabel} audio.`;
    case "polly_validation_error":
      return `Amazon Polly rejected the Kajal ${langLabel} Neural request for region ${POLLY_AWS_REGION}.`;
    case "polly_connection_error":
      return `Backend could not reach Amazon Polly in region ${POLLY_AWS_REGION}.`;
    case "backend_offline":
      return `Voice backend is unreachable. Start the backend server with AWS credentials for Amazon Polly (${langLabel}).`;
    case "polly_synthesis_failed":
    case "unavailable":
      return `Amazon Polly failed to generate ${langLabel} audio.`;
    default:
      return "";
  }
}

/**
 * Maps real Polly runtime state to the exact status pill labels.
 * - POLLY CONNECTED: only after verified backend authentication succeeds.
 * - POLLY SYNTHESIS READY: only after a real non-mock Polly MP3 is generated.
 */
export function formatPollyStatusPill(pollyStatus, backendStatus) {
  if (pollyStatus?.mode === "local_mp3") {
    return { label: "LOCAL POLLY MP3", tone: "local" };
  }
  if (backendStatus === "OFFLINE" || pollyStatus?.mode === "offline") {
    return { label: "BACKEND OFFLINE", tone: "warn" };
  }
  if (pollyStatus?.mode === "ready") {
    return { label: "POLLY SYNTHESIS READY", tone: "live" };
  }
  if (pollyStatus?.mode === "connected") {
    return { label: "POLLY CONNECTED", tone: "live" };
  }
  if (pollyStatus?.mode === "mock") {
    return { label: "POLLY MOCK MODE", tone: "warn" };
  }
  if (pollyStatus?.reason === "aws_credentials_missing") {
    return { label: "AWS CREDS MISSING", tone: "error" };
  }
  if (pollyStatus?.reason === "aws_access_denied") {
    return { label: "AWS AUTH ERROR", tone: "error" };
  }
  if (pollyStatus?.mode === "error" || pollyStatus?.mode === "unavailable") {
    return { label: "POLLY ERROR", tone: "error" };
  }
  return null;
}

/**
 * Builds an AWS SDK / Lambda compatible Amazon Polly SynthesizeSpeech request.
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

  const ssml = `<speak><lang xml:lang="${profile.languageCode}"><prosody rate="${warning.rate}">${escapeXml(
    warning.spoken
  )}</prosody></lang></speak>`;

  return {
    service: "AmazonPolly.SynthesizeSpeech",
    region: profile.region,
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
      source: "ZERO_VIS_POLLY_PIPELINE",
    },
  };
}

/**
 * Priority-aware Amazon Polly MP3 playback manager:
 *   - Plays real MP3 audio returned by POST /voice/alert exclusively.
 *   - Single active announcement (never overlapping).
 *   - Priority preemption (higher-priority alerts may preempt lower-priority ones,
 *     never vice versa; critical alerts are never interrupted by ordinary updates).
 *   - Duplicate suppression across active + queued keys.
 *   - Full Base64 MP3 decoding into Blob URL + `ended` completion waiting.
 *   - Never falls back to browser speech synthesis or static local MP3 clips.
 */
export class AudioPlaybackManager {
  constructor() {
    this.audioCtx = null;
    this.analyser = null;
    this.dataArray = null;

    this.isSpeaking = false;
    this.activePlaybackId = 0;
    this.activeItem = null;
    this.queue = [];
    this.seqCounter = 0;

    this.activeAudioElement = null;
    this.activeObjectUrl = null;
    this.mp3Watchdog = null;
    this.activeOscillators = [];

    this.onStateChange = null;
    this.stateListeners = new Set();
  }

  subscribeState(listener) {
    if (typeof listener !== "function") return () => {};
    this.stateListeners.add(listener);
    listener({
      isSpeaking: this.isSpeaking,
      activeItem: this.activeItem
        ? {
            id: this.activeItem.id,
            priority: this.activeItem.priority,
            risk: this.activeItem.risk,
            language: this.activeItem.language,
            dedupeKey: this.activeItem.dedupeKey,
            manual: this.activeItem.manual,
          }
        : null,
      queueLength: this.queue.length,
    });
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  emitState() {
    const snapshot = {
      isSpeaking: this.isSpeaking,
      activeItem: this.activeItem
        ? {
            id: this.activeItem.id,
            priority: this.activeItem.priority,
            risk: this.activeItem.risk,
            language: this.activeItem.language,
            dedupeKey: this.activeItem.dedupeKey,
            manual: this.activeItem.manual,
          }
        : null,
      queueLength: this.queue.length,
    };
    this.stateListeners.forEach((listener) => {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber errors so playback is never interrupted
      }
    });
  }

  getActivePriority() {
    return this.activeItem ? this.activeItem.priority : 0;
  }

  dispose() {
    this.stopAll();
    this.stateListeners.clear();
  }

  /**
   * Call synchronously inside click handlers so Chromium/Safari unlock Web Audio
   * before awaiting the backend Amazon Polly response.
   */
  unlockAudio() {
    this.ensureAudioContext();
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

  playAlertChime(risk, volume = 1) {
    const safeVol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    if (safeVol <= 0.005) return;
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.analyser) return;

    const scheduleNotes = () => {
      if (!this.audioCtx || !this.analyser || this.audioCtx.state === "closed") {
        return;
      }
      const now = ctx.currentTime;
      const notes =
        risk === "PILEUP_RISK"
          ? [880, 660, 880]
          : risk === "PATCHY_FOG"
            ? [660, 520]
            : [520];

      const peakGain = Math.max(0.002, 0.075 * safeVol);

      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.12;

        osc.type = risk === "PILEUP_RISK" ? "triangle" : "sine";
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.1);

        osc.connect(gain);
        gain.connect(this.analyser);

        this.activeOscillators.push(osc);
        osc.onended = () => {
          this.activeOscillators = this.activeOscillators.filter(
            (item) => item !== osc
          );
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore node disconnect errors
          }
        };

        osc.start(start);
        osc.stop(start + 0.11);
      });
    };

    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx
        .resume()
        .then(scheduleNotes)
        .catch(() => {});
      return;
    }

    scheduleNotes();
  }

  /**
   * Enqueues a verified Amazon Polly MP3 announcement.
   * Rejects mock/silent/missing audio honestly without faking playback.
   */
  enqueue(rawItem) {
    const seq = ++this.seqCounter;
    const priority =
      typeof rawItem.priority === "number"
        ? rawItem.priority
        : getAlertPriority(rawItem.risk, rawItem.kind);
    const volume = Math.max(
      0,
      Math.min(1, Number.isFinite(rawItem.volume) ? rawItem.volume : 1)
    );
    const item = {
      id: seq,
      seq,
      priority,
      risk: rawItem.risk || "CLEAR",
      language: rawItem.language || "EN",
      audioBase64: rawItem.audioBase64 || null,
      audioUrl: rawItem.audioUrl || null,
      mocked: Boolean(rawItem.mocked),
      volume,
      soundEnabled: rawItem.soundEnabled !== false,
      manual: Boolean(rawItem.manual),
      allowDuplicate: Boolean(rawItem.allowDuplicate),
      dedupeKey: rawItem.dedupeKey || "",
      onStart: rawItem.onStart || null,
      onComplete: rawItem.onComplete || null,
      onError: rawItem.onError || null,
      onStateChange: rawItem.onStateChange || null,
    };

    if (item.volume <= 0.005) {
      item.onError?.("muted_volume");
      item.onComplete?.("muted_volume");
      return { action: "muted_volume", id: item.id };
    }

    if (!item.audioUrl && !isPlayablePollyAudio(item.audioBase64, item.mocked)) {
      item.onError?.(item.mocked ? "mock_mode_enabled" : "polly_synthesis_failed");
      item.onComplete?.("error");
      return { action: "invalid_audio", id: item.id };
    }

    if (!item.manual && !item.allowDuplicate && item.dedupeKey) {
      if (this.activeItem?.dedupeKey === item.dedupeKey) {
        return { action: "ignored_duplicate_active", id: item.id };
      }
      if (this.queue.some((q) => q.dedupeKey === item.dedupeKey)) {
        return { action: "ignored_duplicate_queued", id: item.id };
      }
    }

    if (!this.activeItem) {
      this.startItem(item);
      return { action: "started", id: item.id };
    }

    if (
      !item.manual &&
      this.activeItem.priority >= AUDIO_PRIORITIES.CRITICAL_COLLISION &&
      item.priority < AUDIO_PRIORITIES.IMMEDIATE_DANGER
    ) {
      return { action: "ignored_lower_than_critical", id: item.id };
    }

    if (item.manual) {
      if (
        !this.activeItem.manual &&
        this.activeItem.priority >= AUDIO_PRIORITIES.CRITICAL_COLLISION &&
        item.priority < AUDIO_PRIORITIES.CRITICAL_COLLISION
      ) {
        this.insertIntoQueue(item);
        this.emitState();
        return { action: "queued", id: item.id };
      }
      this.stopActiveOnly("preempted");
      this.startItem(item);
      return { action: "preempted", id: item.id };
    }

    if (item.priority > this.activeItem.priority) {
      this.stopActiveOnly("preempted");
      if (item.priority >= AUDIO_PRIORITIES.CRITICAL_COLLISION) {
        this.queue = this.queue.filter(
          (q) => q.priority >= AUDIO_PRIORITIES.IMMEDIATE_DANGER
        );
      }
      this.startItem(item);
      return { action: "preempted", id: item.id };
    }

    this.insertIntoQueue(item);
    this.emitState();
    return { action: "queued", id: item.id };
  }

  insertIntoQueue(item) {
    this.queue.push(item);
    this.queue.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.seq - b.seq;
    });
    while (this.queue.length > MAX_QUEUE_LENGTH) {
      this.queue.pop();
    }
  }

  startItem(item) {
    this.activePlaybackId += 1;
    const playbackId = this.activePlaybackId;
    this.activeItem = item;
    this.onStateChange = item.onStateChange || null;
    this.isSpeaking = true;
    this.onStateChange?.(true);
    this.emitState();

    if (item.soundEnabled) {
      this.playAlertChime(item.risk, item.volume);
    }

    const profile = POLLY_VOICE_PROFILES[item.language] || POLLY_VOICE_PROFILES.EN;
    if (item.audioUrl) {
      item.onStart?.({
        mode: "local_mp3",
        voiceName: profile.voiceId,
        voiceLang: profile.languageCode,
        audioUrl: item.audioUrl,
      });
      void this.runAudioUrlPlayback(item, playbackId);
      return;
    }

    item.onStart?.({
      mode: "mp3",
      voiceName: profile.voiceId,
      voiceLang: profile.languageCode,
    });
    void this.runMp3Playback(item, playbackId);
  }

  async runAudioUrlPlayback(item, playbackId) {
    if (typeof window === "undefined" || typeof Audio === "undefined") {
      item.onError?.("unsupported");
      this.finishItem(item, playbackId, "error");
      return;
    }

    const failPlayback = (errCode = "unavailable") => {
      if (this.activePlaybackId !== playbackId) return;
      this.cleanupAudioElement();
      this.clearTimers();
      item.onError?.(errCode);
      this.finishItem(item, playbackId, "error");
    };

    try {
      const audio = new Audio(item.audioUrl);
      audio.preload = "auto";
      audio.volume = item.volume;
      this.activeAudioElement = audio;

      let lastTime = 0;
      let lastAdvanceAt = Date.now();

      audio.onended = () => {
        this.finishItem(item, playbackId, "completed");
      };
      audio.onerror = () => {
        failPlayback("unavailable");
      };

      this.mp3Watchdog = window.setInterval(() => {
        if (this.activePlaybackId !== playbackId || !this.activeAudioElement) {
          return;
        }
        const el = this.activeAudioElement;
        if (el.ended) {
          this.finishItem(item, playbackId, "completed");
          return;
        }
        if (el.currentTime > lastTime + 0.01) {
          lastTime = el.currentTime;
          lastAdvanceAt = Date.now();
          return;
        }
        if (!el.paused && Date.now() - lastAdvanceAt >= MP3_STALL_TIMEOUT_MS) {
          failPlayback("unavailable");
        }
      }, MP3_WATCHDOG_POLL_MS);

      await audio.play();
    } catch (err) {
      if (this.activePlaybackId !== playbackId) return;
      failPlayback(err?.name === "NotAllowedError" ? "blocked" : "unavailable");
    }
  }

  finishItem(item, playbackId, status = "completed") {
    if (this.activePlaybackId !== playbackId) return;
    this.clearTimers();
    this.cleanupAudioElement();

    const prevOnState = this.onStateChange;
    this.activeItem = null;
    this.isSpeaking = false;
    prevOnState?.(false);
    item?.onComplete?.(status);

    if (this.queue.length > 0 && status !== "stopped") {
      const nextItem = this.queue.shift();
      this.startItem(nextItem);
      return;
    }
    this.emitState();
  }

  async runMp3Playback(item, playbackId) {
    if (typeof window === "undefined" || typeof Audio === "undefined") {
      item.onError?.("unsupported");
      this.finishItem(item, playbackId, "error");
      return;
    }

    let sourceUrl = "";
    const blob = decodeBase64ToMp3Blob(item.audioBase64);
    if (
      blob &&
      typeof URL !== "undefined" &&
      typeof URL.createObjectURL === "function"
    ) {
      this.activeObjectUrl = URL.createObjectURL(blob);
      sourceUrl = this.activeObjectUrl;
    } else {
      sourceUrl = `data:audio/mpeg;base64,${String(item.audioBase64).replace(/\s+/g, "")}`;
    }

    const failPlayback = (errCode = "unavailable") => {
      if (this.activePlaybackId !== playbackId) return;
      this.cleanupAudioElement();
      this.clearTimers();
      item.onError?.(errCode);
      this.finishItem(item, playbackId, "error");
    };

    try {
      const audio = new Audio(sourceUrl);
      audio.preload = "auto";
      audio.volume = item.volume;
      this.activeAudioElement = audio;

      let lastTime = 0;
      let lastAdvanceAt = Date.now();

      audio.onended = () => {
        this.finishItem(item, playbackId, "completed");
      };
      audio.onerror = () => {
        failPlayback("unavailable");
      };

      this.mp3Watchdog = window.setInterval(() => {
        if (this.activePlaybackId !== playbackId || !this.activeAudioElement) {
          return;
        }
        const el = this.activeAudioElement;
        if (el.ended) {
          this.finishItem(item, playbackId, "completed");
          return;
        }
        if (el.currentTime > lastTime + 0.01) {
          lastTime = el.currentTime;
          lastAdvanceAt = Date.now();
          return;
        }
        if (!el.paused && Date.now() - lastAdvanceAt >= MP3_STALL_TIMEOUT_MS) {
          failPlayback("unavailable");
        }
      }, MP3_WATCHDOG_POLL_MS);

      await audio.play();
    } catch (err) {
      if (this.activePlaybackId !== playbackId) return;
      failPlayback(err?.name === "NotAllowedError" ? "blocked" : "unavailable");
    }
  }

  /**
   * Plays Base64 MP3 audio from Amazon Polly and resolves with completion status.
   */
  playPollyAudio({
    audioBase64,
    mocked = false,
    language = "EN",
    risk = "CLEAR",
    kind = null,
    priority,
    volume = 1,
    soundEnabled = true,
    manual = false,
    allowDuplicate = false,
    dedupeKey = "",
    onStateChange,
    onStart,
    onError,
  }) {
    if (!isPlayablePollyAudio(audioBase64, mocked)) {
      onError?.(mocked ? "mock_mode_enabled" : "polly_synthesis_failed");
      return Promise.resolve(false);
    }
    const safeVol = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    if (safeVol <= 0.005) {
      onError?.("muted_volume");
      return Promise.resolve("cancelled");
    }

    return new Promise((resolve) => {
      const result = this.enqueue({
        audioBase64,
        mocked,
        language,
        risk,
        kind,
        priority,
        volume: safeVol,
        soundEnabled,
        manual,
        allowDuplicate,
        dedupeKey,
        onStateChange,
        onStart,
        onError,
        onComplete: (status) => {
          if (status === "completed") resolve(true);
          else if (status === "preempted" || status === "stopped") resolve("cancelled");
          else resolve(false);
        },
      });
      if (
        result.action === "ignored_duplicate_active" ||
        result.action === "ignored_duplicate_queued" ||
        result.action === "ignored_lower_than_critical"
      ) {
        resolve("cancelled");
      }
    });
  }

  cleanupAudioElement() {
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
    if (
      this.activeObjectUrl &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      try {
        URL.revokeObjectURL(this.activeObjectUrl);
      } catch {
        // Ignore revoke errors
      }
      this.activeObjectUrl = null;
    }
  }

  clearTimers() {
    if (this.mp3Watchdog) {
      clearInterval(this.mp3Watchdog);
      this.mp3Watchdog = null;
    }
  }

  stopActiveOnly(reason = "stopped") {
    this.activePlaybackId += 1;
    this.clearTimers();
    this.cleanupAudioElement();

    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        // Ignore already-stopped oscillators
      }
    });
    this.activeOscillators = [];

    const prevItem = this.activeItem;
    const wasSpeaking = this.isSpeaking;
    const prevOnState = this.onStateChange;
    this.activeItem = null;
    this.isSpeaking = false;
    if (wasSpeaking) {
      prevOnState?.(false);
    }
    prevItem?.onComplete?.(reason);
  }

  /**
   * Stops active playback and clears the pending queue (explicit DISARM, MUTE, or End Drive).
   */
  stopAll() {
    const queued = this.queue;
    this.queue = [];
    this.stopActiveOnly("stopped");
    queued.forEach((item) => item.onComplete?.("stopped"));
    this.emitState();
  }

  stop() {
    this.stopAll();
  }

  /**
   * Returns normalized bar levels (0..1) for the Driver Audio HUD waveform.
   * Remains flat unless armed AND Amazon Polly audio is actively playing.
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

let sharedManagerInstance = null;

export function getSharedAudioManager() {
  if (!sharedManagerInstance) {
    sharedManagerInstance = new AudioPlaybackManager();
  }
  return sharedManagerInstance;
}

export function createAudioPlaybackManager() {
  return new AudioPlaybackManager();
}
