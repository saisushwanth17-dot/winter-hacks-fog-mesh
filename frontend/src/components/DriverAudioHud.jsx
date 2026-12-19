import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_CORRIDOR_ID, RISK_LEVELS } from "../data/demoScenarios";
import { requestVoiceAlert } from "../services/apiClient";
import {
  LocalDriverAudioPreview,
  POLLY_VOICE_PROFILES,
  buildPollySynthesizePayload,
  getLocalizedWarning,
} from "../services/voiceHudService";

const WAVEFORM_BAR_COUNT = 36;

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
  corridorId = DEFAULT_CORRIDOR_ID,
  onVoiceTelemetry,
}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showPollyPayload, setShowPollyPayload] = useState(false);
  const [liveVoiceMeta, setLiveVoiceMeta] = useState(null);
  const canvasRef = useRef(null);
  const audioEngineRef = useRef(null);
  const prevTriggerKeyRef = useRef("");
  const latestContextRef = useRef(null);
  const voiceReqTokenRef = useRef(0);
  const isMountedRef = useRef(true);

  const getAudioEngine = useCallback(() => {
    if (!audioEngineRef.current) {
      audioEngineRef.current = new LocalDriverAudioPreview();
    }
    return audioEngineRef.current;
  }, []);

  const riskInfo = RISK_LEVELS[risk] || RISK_LEVELS.CLEAR;
  const voiceProfile =
    POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;

  const warning = useMemo(
    () =>
      getLocalizedWarning({
        risk,
        language,
        activeGeohash,
        recommendedSpeed,
        visibilityMeters,
      }),
    [risk, language, activeGeohash, recommendedSpeed, visibilityMeters]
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

  const triggerPollyOrFallback = useCallback(
    async (ctx) => {
      const reqToken = ++voiceReqTokenRef.current;
      const engine = getAudioEngine();
      const safeHandleState = (speakingNow) => {
        if (isMountedRef.current) {
          setIsSpeaking(speakingNow);
        }
      };

      try {
        const distanceMeters =
          ctx.visibilityMeters > 0 ? Math.max(50, ctx.visibilityMeters) : 400;
        const resp = await requestVoiceAlert({
          corridorId: ctx.corridorId,
          geohash: ctx.activeGeohash,
          state: ctx.risk,
          language: ctx.languageCode,
          distanceMeters,
          recommendedSpeedKmph: Math.max(1, Math.min(250, ctx.recommendedSpeed)),
        });

        if (!isMountedRef.current || voiceReqTokenRef.current !== reqToken) {
          return;
        }
        setLiveVoiceMeta(
          resp.alertText
            ? { text: resp.alertText, language: ctx.language, risk: ctx.risk }
            : null
        );
        onVoiceTelemetry?.({
          voiceId: resp.voiceId || "Kajal",
          voiceLatencyMs: resp.latencyMs,
          voiceCached: Boolean(resp.cached),
          voiceFallback: false,
        });

        const playResult = await engine.playPollyAudio({
          audioBase64: resp.audioBase64,
          risk: ctx.risk,
          onStateChange: safeHandleState,
        });
        if (
          !isMountedRef.current ||
          voiceReqTokenRef.current !== reqToken ||
          playResult === true ||
          playResult === "cancelled"
        ) {
          return;
        }
      } catch {
        if (!isMountedRef.current || voiceReqTokenRef.current !== reqToken) {
          return;
        }
        // Backend unreachable or autoplay blocked: fall back cleanly to Web Speech API
      }

      if (!isMountedRef.current || voiceReqTokenRef.current !== reqToken) {
        return;
      }
      setLiveVoiceMeta(null);
      onVoiceTelemetry?.({
        voiceId: "WebSpeech",
        voiceLatencyMs: null,
        voiceCached: false,
        voiceFallback: true,
      });
      engine.speakAlert({
        text: ctx.fallbackSpoken,
        language: ctx.language,
        risk: ctx.risk,
        onStateChange: safeHandleState,
      });
    },
    [getAudioEngine, onVoiceTelemetry]
  );

  useEffect(() => {
    latestContextRef.current = {
      corridorId,
      activeGeohash,
      risk,
      language,
      languageCode: voiceProfile.languageCode,
      visibilityMeters,
      recommendedSpeed,
      fallbackSpoken: warning.spoken,
    };
  }, [
    corridorId,
    activeGeohash,
    risk,
    language,
    voiceProfile.languageCode,
    visibilityMeters,
    recommendedSpeed,
    warning.spoken,
  ]);

  const triggerLocalVoicePreview = () => {
    if (!armed || !latestContextRef.current) return;
    void triggerPollyOrFallback(latestContextRef.current);
  };

  // Announce automatically when armed on PATCHY_FOG / PILEUP_RISK transitions or language switch
  useEffect(() => {
    const engine = getAudioEngine();
    if (!armed) {
      voiceReqTokenRef.current += 1;
      engine.stop();
      prevTriggerKeyRef.current = "";
      return;
    }

    if (risk !== "PATCHY_FOG" && risk !== "PILEUP_RISK") {
      if (scenario === "NORMAL") {
        voiceReqTokenRef.current += 1;
        engine.stop();
      }
      prevTriggerKeyRef.current = "";
      return;
    }

    const triggerKey = `${scenario}|${risk}|${language}`;
    if (prevTriggerKeyRef.current === triggerKey) {
      return;
    }
    prevTriggerKeyRef.current = triggerKey;

    const timer = window.setTimeout(() => {
      if (latestContextRef.current) {
        void triggerPollyOrFallback(latestContextRef.current);
      }
    }, 110);

    return () => {
      clearTimeout(timer);
    };
  }, [armed, scenario, risk, language, getAudioEngine, triggerPollyOrFallback]);

  // Cleanup audio on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      audioEngineRef.current?.stop();
    };
  }, []);

  const speakingActive = armed && isSpeaking;

  // Waveform visualizer: animates ONLY while armed AND speech is playing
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

      const samples = getAudioEngine().sampleWaveformBars(WAVEFORM_BAR_COUNT, {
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
            : armed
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
  }, [armed, speakingActive, risk, riskInfo.color, getAudioEngine]);

  const handleArmClick = () => {
    const engine = getAudioEngine();
    if (!armed) {
      engine.ensureAudioContext();
    } else {
      engine.stop();
      setIsSpeaking(false);
    }
    onToggleArm();
  };

  const cockpitState = !armed
    ? "IDLE"
    : speakingActive
      ? "SPEAKING"
      : "ARMED";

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
          <p>
            {liveVoiceMeta &&
            liveVoiceMeta.language === language &&
            liveVoiceMeta.risk === risk
              ? liveVoiceMeta.text
              : warning.instruction}
          </p>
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

        {/* COMPACT LANGUAGE + ARM + TEST VOICE CONTROLS */}
        <div className="cockpit-controls">
          <div className="language-control">
            <span>LANGUAGE</span>
            <div className="language-buttons">
              <button
                type="button"
                className={language === "EN" ? "selected" : ""}
                onClick={() => onSelectLanguage("EN")}
              >
                EN · ENGLISH
              </button>
              <button
                type="button"
                className={language === "HI" ? "selected" : ""}
                onClick={() => onSelectLanguage("HI")}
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
              disabled={!armed}
              onClick={triggerLocalVoicePreview}
              title={
                armed
                  ? "Synthesize & play live Polly voice alert"
                  : "Arm Audio HUD first to play alert"
              }
            >
              ▶ TEST VOICE
            </button>
          </div>
        </div>

        {/* COMPACT VOICE PROFILE / SSML INSPECTOR */}
        <div className="polly-card">
          <div className="polly-card-header">
            <div className="polly-inline-meta">
              <span>POLLY</span>
              <code>{pollyPayload.request.VoiceId}</code>
              <code>{pollyPayload.request.LanguageCode}</code>
              <code>{pollyPayload.request.Engine}</code>
            </div>
            <button
              type="button"
              className="polly-toggle"
              onClick={() => setShowPollyPayload((prev) => !prev)}
            >
              {showPollyPayload ? "HIDE SSML" : "SSML"}
            </button>
          </div>

          {showPollyPayload && (
            <pre className="polly-payload-preview">
              {JSON.stringify(pollyPayload, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
