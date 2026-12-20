# ZeroVis — Expressway Black-Fog Convoy & Micro-Visibility Mesh

**Team Impact Titans (Team Code: 4FA66F)** — Winter Hacks 2026 (Bharat Builds Tour Event 03)

ZeroVis is an audio-first, zero-hardware black-fog safety co-pilot for truck and heavy-vehicle drivers on Indian expressways. It fuses **spatial-temporal GeoHash-6 vehicle consensus**, **live atmospheric fog intelligence (Open-Meteo WMO/visibility + NOAA ground-station METAR)**, and **hands-free Amazon Polly Hindi & Indian English voice alerts** in a mobile-first PWA.

---

## Architecture (6 Core AWS Services in `ap-south-1`)

- **AWS Amplify (`amplify.yml`):** Hosts the React + Vite PWA over public HTTPS so mobile GPS and Web Push notifications work on any driver's phone.
- **Amazon API Gateway (`ZeroVisHttpApi`):** CORS-enabled HTTP API exposing `POST /telemetry`, `GET /corridor/{corridorId}/state`, `POST /voice/alert`, `POST /corridor/{corridorId}/reset`, and `/notifications/*`.
- **AWS Lambda (`backend/consensus/`, `backend/voice/`, `backend/notifications/`):** Pure-Python 3.11 GeoHash-6 bucketing, 180s exponential time-decay consensus, false-positive suppression, Amazon Polly synthesis, and Web Push dispatch.
- **Amazon DynamoDB:** `FogTelemetryEvents` (TTL enabled) and `CorridorSegmentState` (`CLEAR` | `PATCHY_FOG` | `PILEUP_RISK`), plus `PushSubscriptions` and `NotificationDeliveryRecords`.
- **AWS Step Functions (`infra/statemachine/fog_escalation.asl.json`):** `FogEscalationStateMachine` orchestrating corridor state transitions with live execution traces.
- **Amazon Polly:** Neural `Kajal` (`Aditi` fallback) synthesizing dynamic, place- and time-aware Hindi (`hi-IN`) and Indian English (`en-IN`) spoken warnings.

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
- Runs in-memory consensus, `GET /corridor/weather` (Open-Meteo + NOAA METAR), and `MOCK_POLLY=true` voice alerts when AWS credentials are not configured locally.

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
