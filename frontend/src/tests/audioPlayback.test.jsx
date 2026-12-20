import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DriverAudioHud from "../components/DriverAudioHud";
import {
  AUDIO_PRIORITIES,
  createAudioPlaybackManager,
  getLocalPollyMp3Url,
  getSharedAudioManager,
} from "../services/voiceHudService";

function installAudioElementMocks() {
  const audioPlayMock = vi.fn(async () => {});
  const audioInstances = [];
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.preload = "";
      this.volume = 1;
      this.currentTime = 0;
      this.paused = false;
      this.ended = false;
      this.onended = null;
      this.onerror = null;
      this.pause = vi.fn(() => {
        this.paused = true;
      });
      this.play = audioPlayMock;
      audioInstances.push(this);
    }
  }

  Object.defineProperty(window, "Audio", {
    value: FakeAudio,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "Audio", {
    value: FakeAudio,
    configurable: true,
    writable: true,
  });

  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    scale: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
  }));

  return { audioPlayMock, audioInstances };
}

describe("ZeroVis Driver Audio HUD — HTML Audio (/english.mp3 & /hindi.mp3)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    getSharedAudioManager().stopAll();
  });

  afterEach(() => {
    getSharedAudioManager().stopAll();
    cleanup();
    vi.useRealTimers();
  });

  it("maps EN to /english.mp3 and HI to /hindi.mp3 without Web Speech API", () => {
    expect(getLocalPollyMp3Url("EN")).toBe("/english.mp3");
    expect(getLocalPollyMp3Url("HI")).toBe("/hindi.mp3");
  });

  it("plays /english.mp3 when EN is selected and /hindi.mp3 when HI is selected, never showing Polly connected", async () => {
    const mocks = installAudioElementMocks();
    const onSelectLanguage = vi.fn();
    const onVoiceTelemetry = vi.fn();

    const { rerender } = render(
      <DriverAudioHud
        armed
        onToggleArm={vi.fn()}
        language="EN"
        onSelectLanguage={onSelectLanguage}
        risk="CLEAR"
        scenario="NORMAL"
        recommendedSpeed={90}
        visibilityMeters={500}
        activeGeohash="ttnf8v"
        onVoiceTelemetry={onVoiceTelemetry}
        onToggleVoiceGuidance={vi.fn()}
        voiceSettings={{
          voiceGuidance: true,
          volume: 0.9,
          soundEnabled: false,
          repeatCritical: false,
          announcementStyle: "detailed",
        }}
        backendStatus="LIVE"
      />
    );

    // Minimal voice indicator displays ONLY selected voice and language
    expect(screen.getByText("VOICE: KAJAL · ENGLISH (EN-IN)")).toBeInTheDocument();
    expect(screen.queryByText(/english\.mp3/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live Polly API/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/downloaded/i)).not.toBeInTheDocument();

    // Accurate status: LOCAL POLLY MP3, never POLLY CONNECTED or POLLY SYNTHESIS READY
    expect(screen.getByText("LOCAL POLLY MP3")).toBeInTheDocument();
    expect(screen.queryByText("POLLY CONNECTED")).not.toBeInTheDocument();
    expect(screen.queryByText("POLLY SYNTHESIS READY")).not.toBeInTheDocument();

    // Test Voice in EN plays /english.mp3
    fireEvent.click(screen.getByRole("button", { name: /TEST VOICE/i }));
    await waitFor(() => {
      expect(mocks.audioPlayMock).toHaveBeenCalledTimes(1);
    });
    expect(mocks.audioInstances[0].src).toBe("/english.mp3");
    expect(mocks.audioInstances[0].volume).toBeCloseTo(0.9);
    expect(screen.getByText("SPEAKING · EN-IN")).toBeInTheDocument();
    expect(screen.getByText("VOICE: KAJAL · ENGLISH (EN-IN)")).toBeInTheDocument();
    expect(screen.queryByText(/english\.mp3/i)).not.toBeInTheDocument();
    expect(onVoiceTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ voiceId: "Kajal MP3 (EN)", voiceFallback: true })
    );

    // Switching language to HI stops the active English MP3 immediately
    fireEvent.click(screen.getByRole("button", { name: /HI · हिंदी/i }));
    expect(onSelectLanguage).toHaveBeenCalledWith("HI");
    expect(mocks.audioInstances[0].pause).toHaveBeenCalledTimes(1);
    expect(getSharedAudioManager().isSpeaking).toBe(false);

    rerender(
      <DriverAudioHud
        armed
        onToggleArm={vi.fn()}
        language="HI"
        onSelectLanguage={onSelectLanguage}
        risk="CLEAR"
        scenario="NORMAL"
        recommendedSpeed={90}
        visibilityMeters={500}
        activeGeohash="ttnf8v"
        onVoiceTelemetry={onVoiceTelemetry}
        onToggleVoiceGuidance={vi.fn()}
        voiceSettings={{
          voiceGuidance: true,
          volume: 0.85,
          soundEnabled: false,
          repeatCritical: false,
          announcementStyle: "detailed",
        }}
        backendStatus="LIVE"
      />
    );

    // Indicator updates immediately when language changes
    expect(screen.getByText("VOICE: KAJAL · HINDI (HI-IN)")).toBeInTheDocument();
    expect(screen.queryByText(/hindi\.mp3/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live Polly API/i)).not.toBeInTheDocument();

    // Test Voice in HI plays /hindi.mp3
    fireEvent.click(screen.getByRole("button", { name: /TEST VOICE/i }));
    await waitFor(() => {
      expect(mocks.audioPlayMock).toHaveBeenCalledTimes(2);
    });
    expect(mocks.audioInstances[1].src).toBe("/hindi.mp3");
    expect(mocks.audioInstances[1].volume).toBeCloseTo(0.85);
    expect(screen.getByText("SPEAKING · HI-IN")).toBeInTheDocument();

    // Completes cleanly when `ended` fires
    act(() => {
      mocks.audioInstances[1].onended?.();
    });
    expect(getSharedAudioManager().isSpeaking).toBe(false);
    expect(screen.getByText("ARMED · MONITORING")).toBeInTheDocument();
  });

  it("prevents overlapping audio on repeated clicks and stops playback on DISARM or MUTED", async () => {
    const mocks = installAudioElementMocks();
    const onToggleArm = vi.fn();
    const onToggleVoice = vi.fn();

    const { rerender } = render(
      <DriverAudioHud
        armed
        onToggleArm={onToggleArm}
        language="EN"
        onSelectLanguage={vi.fn()}
        risk="PILEUP_RISK"
        scenario="BLACK FOG CONVOY"
        recommendedSpeed={25}
        visibilityMeters={20}
        activeGeohash="ttnf8v"
        onToggleVoiceGuidance={onToggleVoice}
        voiceSettings={{
          voiceGuidance: true,
          volume: 1,
          soundEnabled: false,
          repeatCritical: false,
          announcementStyle: "detailed",
        }}
        backendStatus="LIVE"
      />
    );

    await waitFor(() => expect(mocks.audioInstances).toHaveLength(1));
    expect(mocks.audioInstances[0].src).toBe("/english.mp3");

    // Clicking Test Voice while already playing stops the previous clip first (no overlap)
    fireEvent.click(screen.getByRole("button", { name: /TEST VOICE/i }));
    await waitFor(() => expect(mocks.audioInstances).toHaveLength(2));
    expect(mocks.audioInstances[0].pause).toHaveBeenCalledTimes(1);

    // Clicking DISARM stops the active audio immediately
    fireEvent.click(screen.getByRole("button", { name: /DISARM AUDIO HUD/i }));
    expect(onToggleArm).toHaveBeenCalledTimes(1);
    expect(mocks.audioInstances[1].pause).toHaveBeenCalledTimes(1);
    expect(getSharedAudioManager().isSpeaking).toBe(false);

    // Disarmed disables Test Voice and ignores hazards
    rerender(
      <DriverAudioHud
        armed={false}
        onToggleArm={onToggleArm}
        language="HI"
        onSelectLanguage={vi.fn()}
        risk="PILEUP_RISK"
        scenario="BLACK FOG CONVOY"
        recommendedSpeed={25}
        visibilityMeters={20}
        activeGeohash="ttnf8v"
        onToggleVoiceGuidance={onToggleVoice}
        voiceSettings={{
          voiceGuidance: true,
          volume: 1,
          soundEnabled: false,
          repeatCritical: false,
          announcementStyle: "detailed",
        }}
        backendStatus="LIVE"
      />
    );
    expect(screen.getByRole("button", { name: /TEST VOICE/i })).toBeDisabled();
    expect(mocks.audioInstances).toHaveLength(2);

    // Armed + muted suppresses audio and disables Test Voice
    rerender(
      <DriverAudioHud
        armed
        onToggleArm={onToggleArm}
        language="HI"
        onSelectLanguage={vi.fn()}
        risk="PILEUP_RISK"
        scenario="BLACK FOG CONVOY"
        recommendedSpeed={25}
        visibilityMeters={20}
        activeGeohash="ttnf8v"
        onToggleVoiceGuidance={onToggleVoice}
        voiceSettings={{
          voiceGuidance: false,
          volume: 1,
          soundEnabled: false,
          repeatCritical: false,
          announcementStyle: "detailed",
        }}
        backendStatus="LIVE"
      />
    );
    expect(screen.getByText("ARMED · MUTED")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /TEST VOICE/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "MUTED" }));
    expect(onToggleVoice).toHaveBeenCalledWith(true);
    expect(mocks.audioInstances).toHaveLength(2);
  });

  it("queues concurrent alerts without overlapping via AudioPlaybackManager", async () => {
    const mocks = installAudioElementMocks();
    const manager = createAudioPlaybackManager();

    manager.enqueue({
      audioUrl: "/english.mp3",
      language: "EN",
      risk: "PATCHY_FOG",
      priority: AUDIO_PRIORITIES.FOG_VISIBILITY,
      dedupeKey: "fog-en",
      soundEnabled: false,
    });
    expect(
      manager.enqueue({
        audioUrl: "/hindi.mp3",
        language: "HI",
        risk: "PATCHY_FOG",
        priority: AUDIO_PRIORITIES.FOG_VISIBILITY,
        dedupeKey: "fog-hi",
        soundEnabled: false,
      }).action
    ).toBe("queued");
    expect(mocks.audioInstances).toHaveLength(1);

    act(() => {
      mocks.audioInstances[0].onended?.();
    });
    await waitFor(() => expect(mocks.audioInstances).toHaveLength(2));
    expect(mocks.audioInstances[1].src).toBe("/hindi.mp3");
    manager.dispose();
  });
});
