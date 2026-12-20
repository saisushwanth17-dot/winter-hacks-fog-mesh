# ZeroVis — Expressway Black-Fog Convoy & Micro-Visibility Mesh

**Team Impact Titans (Team Code: 4FA66F)** — Winter Hacks 2026 (Bharat Builds Tour Event 03)

ZeroVis is an audio-first, zero-hardware black-fog safety co-pilot and expressway digital twin for truck and heavy-vehicle drivers on Indian expressways. It fuses **spatial-temporal GeoHash-6 vehicle consensus**, **live atmospheric fog intelligence (Open-Meteo WMO/visibility + NOAA ground-station METAR)**, and **hands-free Amazon Polly Hindi (`hi-IN`) & Indian English (`en-IN`) voice alerts** in a mobile-first PWA.

---

## Architecture (6 Core AWS Services in `ap-south-1`)

- **AWS Amplify (`amplify.yml`):** Hosts the React + Vite PWA over public HTTPS so mobile GPS and Web Push notifications work on any driver's phone.
- **Amazon API Gateway (`ZeroVisHttpApi`):** CORS-enabled HTTP API exposing `POST /telemetry`, `GET /corridor/{corridorId}/state`, `POST /voice/alert`, `POST /corridor/{corridorId}/reset`, and `/notifications/*`.
- **AWS Lambda (`backend/consensus/`, `backend/voice/`, `backend/notifications/`):** Pure-Python 3.11 GeoHash-6 bucketing, 180s exponential time-decay consensus, false-positive suppression, Amazon Polly synthesis, and Web Push dispatch.
- **Amazon DynamoDB:** `FogTelemetryEvents` (TTL enabled) and `CorridorSegmentState` (`CLEAR` | `PATCHY_FOG` | `PILEUP_RISK`), plus `PushSubscriptions` and `NotificationDeliveryRecords`.
- **AWS Step Functions (`infra/statemachine/fog_escalation.asl.json`):** `FogEscalationStateMachine` orchestrating corridor state transitions with live execution traces.
- **Amazon Polly:** Neural `Kajal` (`Aditi` standard fallback) synthesizing dynamic, place- and time-aware Hindi (`hi-IN`) and Indian English (`en-IN`) spoken warnings via `POST /voice/alert` (no browser speech synthesis fallback).

---

## Frontend Features

- **Driver Co-Pilot (PWA):** Destination routing, live GPS tracking, MapLibre corridor/fog overlays, Open-Meteo/NOAA weather sampling, and hands-free Amazon Polly alerts.
- **Expressway Digital Twin:** HiDPI 60fps canvas visualization with multi-lane traffic, volumetric fog, V2X mesh links, braking trails, and clickable vehicle selection.
- **GeoHash Segmentation:** Corridor monitoring through GeoHash-6 segments with risk status (`CLEAR`, `PATCHY_FOG`, `PILEUP_RISK`), visibility, vehicle count, and consensus score.
- **False-Positive Suppression:** Prevents unnecessary corridor-wide warnings for an isolated parked vehicle.
- **Driver Audio HUD:** Recommended safe speed, dynamic corridor advisories, real-time `AudioContext` / `AnalyserNode` waveform driven by Amazon Polly MP3 audio, and explicit error states when Polly audio is unavailable or mocked.
- **Proactive Notifications & AWS Pipeline Trace:** Web Push subscription settings, notification history, consensus sparkline, and live AWS service status strip.
- **Responsive Interface:** Desktop, tablet, and mobile layouts.

### Frontend Structure

```text
frontend/
├── public/                 # PWA manifest, service worker, icons
├── src/
│   ├── components/         # DriverCopilotView, RoutePlannerView, CorridorMapView,
│   │                       # ExpresswaySimulator, DriverAudioHud, AwsPipelineStrip,
│   │                       # ConsensusSparkline, NotificationSettings, NotificationHistory
│   ├── data/               # corridorConfig.js, corridorRoutes.js, demoScenarios.js
│   ├── hooks/              # useDriverGps.js
│   ├── services/           # apiClient.js, voiceHudService.js, routingAndMapService.js,
│   │                       # notificationApiClient.js, pushNotificationService.js, etc.
│   ├── tests/              # Vitest unit & component tests
│   ├── App.jsx
│   ├── App.css
│   ├── index.css
│   └── main.jsx
├── tests/e2e/              # Playwright E2E regression tests
├── index.html
├── package.json
└── vite.config.js
```

### Frontend Stack

- React, Vite, JavaScript
- MapLibre GL JS, Tailwind CSS, custom CSS
- Web Audio API (`AudioContext` + `AnalyserNode`) for Amazon Polly MP3 playback & waveform rendering

---

## Local Development Setup & Run Instructions

### Prerequisites
- **Python 3.11+**
- **Node.js 20+ & npm**

### 1. Install Dependencies
```bash
# Backend dev/test dependencies
pip install -r requirements-dev.txt

# Frontend dependencies
cd frontend
npm ci
```

### 2. Start the Local FastAPI Server (Port `8000`)
From the repository root:
```bash
python -m uvicorn backend.local_dev.server:app --reload --host 0.0.0.0 --port 8000
```
- Runs in-memory consensus, `GET /corridor/weather` (Open-Meteo + NOAA METAR), and `MOCK_POLLY=true` when AWS credentials are not configured locally.
- Note: The frontend enforces **Polly-only** voice playback (`en-IN` and `hi-IN`). When `MOCK_POLLY=true` returns a silent placeholder MP3, the UI reports an explicit error instead of falling back to browser speech synthesis. Configure real AWS Polly credentials or point `VITE_API_BASE_URL` at a live Polly-enabled API Gateway endpoint for spoken audio.

### 3. Start the Frontend PWA

#### Desktop (`http://localhost:5173`)
```bash
cd frontend
npm run dev
```

#### Mobile / Phone Testing over LAN HTTPS (`https://<YOUR_LAN_IP>:5173`)
Browser Geolocation (`navigator.geolocation`) and PWA Notifications require HTTPS on non-localhost origins. Enable the built-in dev SSL certificate and `/api` proxy:

**Windows (`cmd.exe`):**
```cmd
cd frontend
set VITE_HTTPS=true
set VITE_API_BASE_URL=/api
npm run dev -- --host 0.0.0.0 --port 5173
```

**Windows (`PowerShell`):**
```powershell
cd frontend
$env:VITE_HTTPS="true"
$env:VITE_API_BASE_URL="/api"
npm run dev -- --host 0.0.0.0 --port 5173
```
Open `https://<YOUR_LAN_IP>:5173` on your phone (accept the self-signed dev certificate once).

---

## Running Tests & Production Build

```bash
# Backend consensus & API tests
python -m pytest -p no:asyncio -p no:hypothesis backend/consensus/tests -v

# Frontend unit tests & production build
cd frontend
npm test
npm run build
```
