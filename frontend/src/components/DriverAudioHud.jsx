import { useEffect, useMemo, useRef, useState } from "react";
import { RISK_LEVELS } from "../data/corridorConfig";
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
  onRequestVoiceAlert,
  voiceRequestState = "idle",
  voiceError = null,
}) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showPollyPayload, setShowPollyPayload] = useState(false);
  const canvasRef = useRef(null);
  const audioEngineRef = useRef(null);
  const prevTriggerKeyRef = useRef("");
  const latestSpokenRef = useRef("");

  if (!audioEngineRef.current) {
    audioEngineRef.current = new LocalDriverAudioPreview();
  }

  const riskInfo = RISK_LEVELS[risk] || RISK_LEVELS.CLEAR;
  const voiceProfile =
    POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;

  const warning = useMemo(
    () =>
      getLocalizedWarning({
        risk,
        language,
        activeGeohash: activeGeohash || "—",
        recommendedSpeed:
          typeof recommendedSpeed === "number" ? recommendedSpeed : undefined,
        visibilityMeters:
          typeof visibilityMeters === "number" ? visibilityMeters : undefined,
      }),
    [risk, language, activeGeohash, recommendedSpeed, visibilityMeters]
  );

  latestSpokenRef.current = warning.spoken;

  const pollyPayload = useMemo(
    () =>
      buildPollySynthesizePayload({
        risk,
        scenario,
        language,
        recommendedSpeed:
          typeof recommendedSpeed === "number" ? recommendedSpeed : 80,
        visibilityMeters:
          typeof visibilityMeters === "number" ? visibilityMeters : 500,
        activeGeohash: activeGeohash || "ttnf8v",
      }),
    [risk, scenario, language, recommendedSpeed, visibilityMeters, activeGeohash]
  );

  const playVoiceAlert = async () => {
    const engine = audioEngineRef.current;
    if (!engine || !armed || !onRequestVoiceAlert) return;

    const responseData = await onRequestVoiceAlert({
      risk,
      language: voiceProfile.languageCode,
      geohash: activeGeohash,
      recommendedSpeedKmh: recommendedSpeed,
      visibilityMeters,
    });

    if (responseData?.audioBase64) {
      await engine.playAudioBase64({
        audioBase64: responseData.audioBase64,
        risk,
        onStateChange: setIsSpeaking,
      });
    }
  };

  const triggerVoiceAlert = () => {
    playVoiceAlert().catch(() => {
      setIsSpeaking(false);
    });
  };

  // Announce once per risk/language transition while armed;
  // stop immediately when disarmed and prevent overlapping requests.
  useEffect(() => {
    const engine = audioEngineRef.current;
    if (!armed) {
      engine?.stop();
      setIsSpeaking(false);
      prevTriggerKeyRef.current = "";
      return;
    }

    const triggerKey = `${scenario}|${risk}|${language}`;
    if (prevTriggerKeyRef.current === triggerKey) {
      return;
    }

    prevTriggerKeyRef.current = triggerKey;

    const timer = window.setTimeout(() => {
      playVoiceAlert().catch(() => {
        setIsSpeaking(false);
      });
    }, 80);

    return () => {
      clearTimeout(timer);
    };
  }, [armed, scenario, risk, language]);

  // Cleanup audio on unmount
  useEffect(() => {
    const engine = audioEngineRef.current;
    return () => {
      engine?.stop();
    };
  }, []);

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

      // Center baseline
      ctx.strokeStyle = "rgba(161, 161, 170, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      const samples = audioEngineRef.current.sampleWaveformBars(
        WAVEFORM_BAR_COUNT,
        {
          armed,
          isSpeaking,
          tick,
        }
      );

      const gap = 3;
      const barWidth = Math.max(
        2,
        (width - gap * (WAVEFORM_BAR_COUNT - 1)) / WAVEFORM_BAR_COUNT
      );

      const activeWaveColor =
        risk === "CLEAR" ? "#10b981" : riskInfo.color;

      samples.forEach((level, idx) => {
        const barHeight = Math.max(2, level * (height - 8));
        const x = idx * (barWidth + gap);
        const y = (height - barHeight) / 2;

        ctx.fillStyle =
          armed && isSpeaking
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

    if (!armed || !isSpeaking) {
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
  }, [armed, isSpeaking, risk, riskInfo.color]);

  const handleArmClick = () => {
    if (!armed) {
      audioEngineRef.current?.ensureAudioContext();
    } else {
      audioEngineRef.current?.stop();
      setIsSpeaking(false);
    }
    onToggleArm();
  };

  const cockpitState = !armed
    ? "IDLE"
    : isSpeaking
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
          <span className="hud-sector-badge">
            {activeGeohash ? `#${activeGeohash}` : "NO CELL"}
          </span>
        </div>

        {voiceError && (
          <div className="api-error-text" role="alert">
            {voiceError}
          </div>
        )}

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
              disabled={!armed || voiceRequestState === "fetching"}
              onClick={triggerVoiceAlert}
              title={
                armed
                  ? "Request POST /voice/alert"
                  : "Arm Audio HUD first to play alert"
              }
            >
              {voiceRequestState === "fetching"
                ? "FETCHING..."
                : "▶ TEST VOICE"}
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
