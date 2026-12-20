import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RISK_LEVELS } from "../data/demoScenarios";
import {
  AUDIO_PRIORITIES,
  POLLY_AWS_REGION,
  POLLY_VOICE_PROFILES,
  buildPollySynthesizePayload,
  formatPollyStatusPill,
  getAlertPriority,
  getLocalPollyMp3Url,
  getLocalizedWarning,
  getSharedAudioManager,
} from "../services/voiceHudService";

const WAVEFORM_BAR_COUNT = 36;
const CRITICAL_REPEAT_MS = 25000;

export default function DriverAudioHud({
  armed,
  onToggleArm,
  language,
  onSelectLanguage,
  risk,
  scenario,
  recommendedSpeed,
  visibilityMeters,
  activeGeohash,
  onVoiceTelemetry,
  voiceSettings = null,
  onToggleVoiceGuidance = null,
  backendStatus = "CONNECTING",
  getLastSpokenAlertKey = null,
  setLastSpokenAlertKey = null,
}) {
  const voiceGuidance = voiceSettings ? voiceSettings.voiceGuidance !== false : true;
  const volume =
    voiceSettings && typeof voiceSettings.volume === "number"
      ? voiceSettings.volume
      : 1;
  const soundEnabled = voiceSettings ? voiceSettings.soundEnabled !== false : true;
  const repeatCritical = Boolean(voiceSettings?.repeatCritical);
  const announcementStyle = voiceSettings?.announcementStyle || "detailed";

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showPollyPayload, setShowPollyPayload] = useState(false);

  const canvasRef = useRef(null);
  const localLastAlertRef = useRef({ key: "", lastSpokenAt: 0 });
  const readLastAlertKey = useCallback(
    () => (getLastSpokenAlertKey ? getLastSpokenAlertKey() : localLastAlertRef.current.key),
    [getLastSpokenAlertKey]
  );
  const writeLastAlertKey = useCallback(
    (key) => {
      if (setLastSpokenAlertKey) {
        setLastSpokenAlertKey(key);
      } else {
        localLastAlertRef.current = { key: key || "", lastSpokenAt: key ? Date.now() : 0 };
      }
    },
    [setLastSpokenAlertKey]
  );

  const latestContextRef = useRef(null);
  const isMountedRef = useRef(true);
  const isSpeakingRef = useRef(false);
  const prevArmedRef = useRef(armed);
  const prevVoiceGuidanceRef = useRef(voiceGuidance);
  const prevLanguageRef = useRef(language);
  const voiceGuidanceRef = useRef(voiceGuidance);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    voiceGuidanceRef.current = voiceGuidance;
  }, [voiceGuidance]);

  const getAudioManager = useCallback(() => getSharedAudioManager(), []);

  // Subscribe to shared HTML Audio playback manager WITHOUT stopping audio on tab switch
  useEffect(() => {
    isMountedRef.current = true;
    const manager = getAudioManager();
    const unsubscribeState = manager.subscribeState((snapshot) => {
      if (isMountedRef.current) {
        setIsSpeaking(snapshot.isSpeaking);
      }
    });
    return () => {
      isMountedRef.current = false;
      unsubscribeState();
    };
  }, [getAudioManager]);

  const riskInfo = RISK_LEVELS[risk] || RISK_LEVELS.CLEAR;
  const voiceProfile =
    POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;
  const voiceIndicatorText =
    language === "HI"
      ? "VOICE: KAJAL · HINDI (HI-IN)"
      : "VOICE: KAJAL · ENGLISH (EN-IN)";

  const warning = useMemo(
    () =>
      getLocalizedWarning({
        risk,
        language,
        activeGeohash,
        recommendedSpeed,
        visibilityMeters,
        announcementStyle,
      }),
    [risk, language, activeGeohash, recommendedSpeed, visibilityMeters, announcementStyle]
  );

  const pollyPayload = useMemo(
    () =>
      buildPollySynthesizePayload({
        risk,
        scenario,
        language,
        recommendedSpeed,
        visibilityMeters,
        activeGeohash,
      }),
    [risk, scenario, language, recommendedSpeed, visibilityMeters, activeGeohash]
  );

  const playLocalMp3 = useCallback(
    (ctx, { manual = false, allowDuplicate = false } = {}) => {
      if (!voiceGuidanceRef.current || volume <= 0.005) {
        return;
      }

      const manager = getAudioManager();
      const audioUrl = getLocalPollyMp3Url(ctx.language);
      const priority = manual ? AUDIO_PRIORITIES.GENERAL_INFO : getAlertPriority(ctx.risk);
      const dedupeKey = manual
        ? `local-mp3-test-${ctx.language}`
        : `${ctx.risk}|${ctx.activeGeohash}|${ctx.language}`;

      // Stop any currently playing audio when manually triggering Test Voice so clips never overlap
      if (manual && manager.isSpeaking) {
        manager.stopAll();
      }

      manager.enqueue({
        audioUrl,
        language: ctx.language,
        risk: ctx.risk,
        priority,
        dedupeKey,
        manual,
        allowDuplicate,
        volume,
        soundEnabled,
        onStart: () => {
          onVoiceTelemetry?.({
            voiceId: `Kajal MP3 (${ctx.language})`,
            voiceLatencyMs: 0,
            voiceCached: true,
            voiceFallback: true,
          });
        },
      });
    },
    [volume, soundEnabled, getAudioManager, onVoiceTelemetry]
  );

  useEffect(() => {
    latestContextRef.current = {
      activeGeohash,
      risk,
      language,
      languageCode: voiceProfile.languageCode,
    };
  }, [activeGeohash, risk, language, voiceProfile.languageCode]);

  const triggerTestVoice = () => {
    if (!armed || !latestContextRef.current) return;
    getAudioManager().unlockAudio();
    playLocalMp3(latestContextRef.current, {
      manual: true,
      allowDuplicate: true,
    });
  };

  // Stop current audio immediately on explicit DISARM, MUTE, or language switch
  useEffect(() => {
    const manager = getAudioManager();
    if (prevArmedRef.current && !armed) {
      manager.stopAll();
      writeLastAlertKey("");
    } else if (prevVoiceGuidanceRef.current && !voiceGuidance) {
      manager.stopAll();
    } else if (prevLanguageRef.current !== language) {
      manager.stopAll();
      writeLastAlertKey("");
    }
    prevArmedRef.current = armed;
    prevVoiceGuidanceRef.current = voiceGuidance;
    prevLanguageRef.current = language;
  }, [armed, voiceGuidance, language, getAudioManager, writeLastAlertKey]);

  // Trigger selected MP3 automatically on armed PATCHY_FOG / PILEUP_RISK transitions
  useEffect(() => {
    if (!armed || !voiceGuidance) {
      return;
    }

    if (risk !== "PATCHY_FOG" && risk !== "PILEUP_RISK") {
      writeLastAlertKey("");
      return;
    }

    const triggerKey = `${risk}|${activeGeohash}|${language}`;
    if (readLastAlertKey() === triggerKey) {
      return;
    }
    writeLastAlertKey(triggerKey);

    if (latestContextRef.current) {
      playLocalMp3(latestContextRef.current);
    }
  }, [
    armed,
    voiceGuidance,
    risk,
    activeGeohash,
    language,
    readLastAlertKey,
    writeLastAlertKey,
    playLocalMp3,
  ]);

  // Honor "Repeat important alerts" for ongoing PILEUP_RISK without overlapping
  useEffect(() => {
    if (!armed || !voiceGuidance || !repeatCritical || risk !== "PILEUP_RISK") {
      return undefined;
    }
    const intervalId = window.setInterval(() => {
      if (isSpeakingRef.current || !latestContextRef.current) return;
      playLocalMp3(latestContextRef.current, {
        allowDuplicate: true,
      });
    }, CRITICAL_REPEAT_MS);

    return () => window.clearInterval(intervalId);
  }, [armed, voiceGuidance, repeatCritical, risk, playLocalMp3]);

  const speakingActive = armed && isSpeaking;

  // Waveform visualizer: animates ONLY while armed AND MP3 audio is actively playing
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frameId = null;
    let tick = 0;

    const drawFrame = () => {
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.clientWidth || 320;
      const height = canvas.clientHeight || 42;

      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      ctx.strokeStyle = "rgba(161, 161, 170, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      const samples = getAudioManager().sampleWaveformBars(WAVEFORM_BAR_COUNT, {
        armed,
        isSpeaking: speakingActive,
        tick,
      });

      const gap = 3;
      const barWidth = Math.max(
        2,
        (width - gap * (WAVEFORM_BAR_COUNT - 1)) / WAVEFORM_BAR_COUNT
      );

      const activeWaveColor = risk === "CLEAR" ? "#10b981" : riskInfo.color;

      samples.forEach((level, idx) => {
        const barHeight = Math.max(2, level * (height - 8));
        const x = idx * (barWidth + gap);
        const y = (height - barHeight) / 2;

        ctx.fillStyle =
          armed && speakingActive
            ? activeWaveColor
            : armed && voiceGuidance
              ? "rgba(16, 185, 129, 0.34)"
              : "rgba(113, 113, 122, 0.28)";

        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(x, y, barWidth, barHeight, 1.5);
        } else {
          ctx.rect(x, y, barWidth, barHeight);
        }
        ctx.fill();
      });

      ctx.restore();
    };

    if (!armed || !speakingActive) {
      drawFrame();
      window.addEventListener("resize", drawFrame);
      return () => {
        window.removeEventListener("resize", drawFrame);
      };
    }

    const animate = () => {
      tick += 1;
      drawFrame();
      frameId = requestAnimationFrame(animate);
    };

    animate();
    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
    };
  }, [armed, voiceGuidance, speakingActive, risk, riskInfo.color, getAudioManager]);

  const handleArmClick = () => {
    const manager = getAudioManager();
    if (!armed) {
      manager.unlockAudio();
    } else {
      manager.stopAll();
      writeLastAlertKey("");
    }
    onToggleArm();
  };

  const handleLanguageClick = (nextLang) => {
    if (nextLang !== language) {
      getAudioManager().stopAll();
      writeLastAlertKey("");
    }
    onSelectLanguage(nextLang);
  };

  const handleMuteToggle = () => {
    const manager = getAudioManager();
    if (voiceGuidance) {
      manager.stopAll();
    } else {
      manager.unlockAudio();
    }
    onToggleVoiceGuidance?.(!voiceGuidance);
  };

  const cockpitState = !armed
    ? "IDLE"
    : !voiceGuidance || volume <= 0.005
      ? "MUTED"
      : speakingActive
        ? "SPEAKING"
        : "ARMED";

  // Never report Polly as connected unless live integration is actually verified
  const statusPill = formatPollyStatusPill(
    { mode: "local_mp3" },
    backendStatus === "OFFLINE" ? "LIVE" : backendStatus
  );

  return (
    <div className="panel hud">
      <div
        className={`hud-screen cockpit-${cockpitState.toLowerCase()} ${
          risk === "PILEUP_RISK"
            ? "fog-active"
            : risk === "PATCHY_FOG"
              ? "patchy-active"
              : "clear-active"
        }`}
      >
        {/* COCKPIT VOICE STATE BAR */}
        <div className="hud-status-row">
          <div className={`hud-status state-${cockpitState.toLowerCase()}`}>
            <span
              className={`live-dot ${
                cockpitState === "SPEAKING"
                  ? "dot-speaking"
                  : cockpitState === "ARMED"
                    ? "dot-armed"
                    : "dot-standby"
              }`}
            />
            {cockpitState === "SPEAKING"
              ? `SPEAKING · ${voiceProfile.languageCode.toUpperCase()}`
              : cockpitState === "ARMED"
                ? "ARMED · MONITORING"
                : cockpitState === "MUTED"
                  ? volume <= 0.005
                    ? "ARMED · VOLUME 0%"
                    : "ARMED · MUTED"
                  : "IDLE · AUDIO DISARMED"}
          </div>
          <span className="hud-sector-badge">#{activeGeohash}</span>
        </div>

        {/* MINIMAL ADVISORY BANNER */}
        <div
          className="warning"
          style={{
            borderLeftColor: risk === "CLEAR" ? "#10b981" : riskInfo.color,
          }}
        >
          <div
            className="warning-kicker"
            style={{ color: risk === "CLEAR" ? "#10b981" : riskInfo.color }}
          >
            <span>{risk === "CLEAR" ? "●" : "▲"}</span>
            <span>ADVISORY · {risk}</span>
          </div>

          <strong>{warning.headline}</strong>
          <p>{warning.instruction}</p>
        </div>

        {/* REFINED WAVEFORM */}
        <div className="waveform-box">
          <div className="waveform-header">
            <span>VOICE WAVEFORM</span>
            <span className={`waveform-state state-${cockpitState.toLowerCase()}`}>
              {cockpitState === "SPEAKING"
                ? `ACTIVE · ${voiceProfile.languageCode}`
                : cockpitState === "ARMED"
                  ? "READY · SILENT"
                  : "MUTED"}
            </span>
          </div>

          <canvas
            ref={canvasRef}
            className="waveform-canvas"
            aria-label="Driver Audio HUD waveform visualization"
          />
        </div>

        {/* COMPACT LANGUAGE + ARM + MUTE + TEST VOICE CONTROLS */}
        <div className="cockpit-controls">
          <div className="language-control">
            <span>LANGUAGE</span>
            <div className="language-buttons">
              <button
                type="button"
                className={language === "EN" ? "selected" : ""}
                onClick={() => handleLanguageClick("EN")}
              >
                EN · ENGLISH
              </button>
              <button
                type="button"
                className={language === "HI" ? "selected" : ""}
                onClick={() => handleLanguageClick("HI")}
              >
                HI · हिंदी
              </button>
            </div>
          </div>

          <div className="hud-actions">
            <button
              type="button"
              className={`arm-button ${armed ? "armed" : ""}`}
              onClick={handleArmClick}
            >
              {armed ? "DISARM AUDIO HUD" : "ARM AUDIO HUD"}
            </button>

            <button
              type="button"
              className="replay-button"
              disabled={!armed || !voiceGuidance || volume <= 0.005}
              onClick={triggerTestVoice}
              title={
                !armed
                  ? "Arm Audio HUD first to play alert"
                  : !voiceGuidance
                    ? "Unmute Voice first to play alert"
                    : volume <= 0.005
                      ? "Increase Alert volume in Settings first"
                      : "Test selected voice"
              }
            >
              ▶ TEST VOICE
            </button>

            {onToggleVoiceGuidance && (
              <button
                type="button"
                className={`hud-mute-btn ${voiceGuidance ? "is-unmuted" : "is-muted"}`}
                aria-pressed={!voiceGuidance}
                onClick={handleMuteToggle}
                title={
                  voiceGuidance
                    ? "Mute voice announcements"
                    : "Unmute voice announcements"
                }
              >
                {voiceGuidance ? "VOICE ON" : "MUTED"}
              </button>
            )}
          </div>

          <p className="hud-audio-status hud-voice-indicator" role="status">
            {voiceIndicatorText}
          </p>
        </div>

        {/* COMPACT VOICE PROFILE / SSML INSPECTOR */}
        <div className="polly-card">
          <div className="polly-card-header">
            <div className="polly-inline-meta">
              <span>POLLY</span>
              <code>{pollyPayload.request.VoiceId}</code>
              <code>{pollyPayload.request.LanguageCode}</code>
              <code>{pollyPayload.request.Engine}</code>
              <code>{POLLY_AWS_REGION}</code>
              {statusPill && (
                <span className={`polly-status-pill tone-${statusPill.tone}`}>
                  {statusPill.label}
                </span>
              )}
            </div>
            <button
              type="button"
              className="polly-toggle"
              aria-expanded={showPollyPayload}
              onClick={() => setShowPollyPayload((prev) => !prev)}
            >
              {showPollyPayload ? "HIDE SSML" : "SSML"}
            </button>
          </div>

          <div
            className={`polly-payload-drawer ${showPollyPayload ? "is-open" : ""}`}
            aria-hidden={!showPollyPayload}
          >
            <div className="polly-payload-drawer-inner">
              <pre className="polly-payload-preview">
                {JSON.stringify(pollyPayload, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
