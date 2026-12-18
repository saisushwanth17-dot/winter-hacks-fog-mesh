ZeroVis — Expressway Black-Fog Convoy & Micro-Visibility Mesh

ZeroVis is an intelligent expressway visibility and safety monitoring platform designed to identify hazardous road conditions, monitor vehicle movement and provide timely driver advisories.

Overview

The platform combines a geospatial expressway digital twin with a Driver Audio HUD to visualize corridor conditions and communicate safety advisories.

Frontend Features

- **Expressway Digital Twin:** Visual representation of expressway lanes and vehicle movement.
- **GeoHash Segmentation:** Corridor monitoring through individual geographic segments.
- **Vehicle Tracking:** Vehicle selection and telemetry inspection.
- **Corridor Risk Monitoring:** CLEAR, PATCHY_FOG and PILEUP_RISK indicators.
- **False-Positive Suppression:** Prevents unnecessary corridor-wide warnings for an isolated parked vehicle.
- **Driver Audio HUD:** Displays recommended speed and corridor safety advisories.
- **Bilingual Voice Alerts:** English and Hindi browser-based voice announcements.
- **Responsive Interface:** Desktop and mobile layouts.

Technology Stack

- React
- Vite
- JavaScript
- Tailwind CSS
- CSS
- Web Speech API

Project Structure

frontend/
├── public/
├── src/
│   ├── assets/
│   ├── components/
│   │   ├── DriverAudioHud.jsx
│   │   └── ExpresswaySimulator.jsx
│   ├── data/
│   │   └── demoScenarios.js
│   ├── services/
│   │   └── voiceHudService.js
│   ├── App.jsx
│   ├── App.css
│   ├── index.css
│   └── main.jsx
├── index.html
├── package.json
└── vite.config.js
 Getting Started

Prerequisites
- Node.js
- npm
Installation

cd frontend
npm install

Run Development Server
npm run dev

Production Build
npm run build


Project

**ZeroVis — Expressway Black-Fog Convoy & Micro-Visibility Mesh**

Winter Hacks 2026