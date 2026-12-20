import { RISK_LEVELS } from "../data/corridorConfig";

const LANE_CENTERS = {
  1: "23%",
  2: "50%",
  3: "77%",
};

const KM_MARKERS = [
  { label: "KM 42.0", left: "1.5%" },
  { label: "KM 42.5", left: "25%" },
  { label: "KM 43.0", left: "50%" },
  { label: "KM 43.5", left: "75%" },
  { label: "KM 44.0", left: "98.5%" },
];

const ROADSIDE_LIGHTS = ["12.5%", "37.5%", "62.5%", "87.5%"];

function getVehicleCategory(vehicle) {
  if (vehicle.state === "STOPPED") return "PARKED";
  if (vehicle.tag.includes("TRUCK") || vehicle.tag.includes("BUS")) return "TRUCK";
  if (vehicle.tag.includes("SUV")) return "SUV";
  return "CAR";
}

function VehicleSilhouette({ category, isConvoy, isBraking }) {
  const isParked = category === "PARKED";
  const hullFill = isParked
    ? "#2c200d"
    : isConvoy
      ? "#2d1215"
      : "#181b21";
  const hullStroke = isParked
    ? "#F59E0B"
    : isConvoy
      ? "#EF4444"
      : "#E2E8F0";

  if (category === "TRUCK") {
    return (
      <svg
        className="vehicle-svg vehicle-svg-truck"
        viewBox="0 0 58 24"
        aria-hidden="true"
      >
        <polygon points="53,4 74,0 74,24 53,20" className="headlight-cone" />
        <rect
          x="1"
          y="4"
          width="2.5"
          height="4.5"
          rx="0.8"
          className={`tail-lamp ${isBraking ? "brake-active" : ""}`}
        />
        <rect
          x="1"
          y="15.5"
          width="2.5"
          height="4.5"
          rx="0.8"
          className={`tail-lamp ${isBraking ? "brake-active" : ""}`}
        />
        {/* Cargo trailer */}
        <rect
          x="3.5"
          y="3"
          width="34"
          height="18"
          rx="2"
          fill={hullFill}
          stroke={hullStroke}
          strokeWidth="1.3"
        />
        <line x1="12" y1="4.5" x2="12" y2="19.5" stroke={hullStroke} strokeOpacity="0.24" />
        <line x1="21.5" y1="4.5" x2="21.5" y2="19.5" stroke={hullStroke} strokeOpacity="0.24" />
        <line x1="31" y1="4.5" x2="31" y2="19.5" stroke={hullStroke} strokeOpacity="0.24" />
        {/* Tractor cab */}
        <rect
          x="39"
          y="4"
          width="14"
          height="16"
          rx="2.8"
          fill={hullFill}
          stroke={hullStroke}
          strokeWidth="1.3"
        />
        <path
          d="M46.5 5.8 L50.5 7.2 L50.5 16.8 L46.5 18.2 Z"
          fill="#060709"
          stroke={hullStroke}
          strokeOpacity="0.45"
          strokeWidth="0.8"
        />
        <rect x="52" y="5" width="2" height="3.5" rx="0.7" className="head-lamp" />
        <rect x="52" y="15.5" width="2" height="3.5" rx="0.7" className="head-lamp" />
      </svg>
    );
  }

  if (category === "SUV") {
    return (
      <svg
        className="vehicle-svg vehicle-svg-suv"
        viewBox="0 0 46 24"
        aria-hidden="true"
      >
        <polygon points="43,4 64,0 64,24 43,20" className="headlight-cone" />
        <rect
          x="1"
          y="4.2"
          width="2.4"
          height="4.4"
          rx="0.8"
          className={`tail-lamp ${isBraking ? "brake-active" : ""}`}
        />
        <rect
          x="1"
          y="15.4"
          width="2.4"
          height="4.4"
          rx="0.8"
          className={`tail-lamp ${isBraking ? "brake-active" : ""}`}
        />
        {/* Broad SUV silhouette */}
        <rect
          x="3"
          y="2.8"
          width="39"
          height="18.4"
          rx="4.5"
          fill={hullFill}
          stroke={hullStroke}
          strokeWidth="1.35"
        />
        {/* Mirrors */}
        <rect x="27" y="1.2" width="3" height="1.8" rx="0.6" fill={hullStroke} />
        <rect x="27" y="21" width="3" height="1.8" rx="0.6" fill={hullStroke} />
        {/* Extended SUV cabin & roof rails */}
        <rect
          x="8.5"
          y="5.2"
          width="24"
          height="13.6"
          rx="2.6"
          fill="#060709"
          stroke={hullStroke}
          strokeOpacity="0.42"
          strokeWidth="0.9"
        />
        <line x1="11" y1="6.8" x2="25" y2="6.8" stroke={hullStroke} strokeOpacity="0.3" strokeWidth="0.8" />
        <line x1="11" y1="17.2" x2="25" y2="17.2" stroke={hullStroke} strokeOpacity="0.3" strokeWidth="0.8" />
        <line x1="26" y1="5.6" x2="26" y2="18.4" stroke={hullStroke} strokeOpacity="0.35" strokeWidth="0.9" />
        <rect x="41" y="4.8" width="2" height="3.6" rx="0.7" className="head-lamp" />
        <rect x="41" y="15.6" width="2" height="3.6" rx="0.7" className="head-lamp" />
      </svg>
    );
  }

  return (
    <svg
      className="vehicle-svg vehicle-svg-car"
      viewBox="0 0 42 22"
      aria-hidden="true"
    >
      {!isParked && (
        <polygon points="39,4 60,0 60,22 39,18" className="headlight-cone" />
      )}
      <rect
        x="1"
        y="4.2"
        width="2.2"
        height="4"
        rx="0.8"
        className={`tail-lamp ${isParked ? "hazard-blink" : ""} ${
          isBraking ? "brake-active" : ""
        }`}
      />
      <rect
        x="1"
        y="13.8"
        width="2.2"
        height="4"
        rx="0.8"
        className={`tail-lamp ${isParked ? "hazard-blink" : ""} ${
          isBraking ? "brake-active" : ""
        }`}
      />
      <rect
        x="2.5"
        y="3.2"
        width="36"
        height="15.6"
        rx="5.5"
        fill={hullFill}
        stroke={hullStroke}
        strokeWidth="1.35"
      />
      <rect x="24" y="1.5" width="2.8" height="1.8" rx="0.6" fill={hullStroke} />
      <rect x="24" y="18.7" width="2.8" height="1.8" rx="0.6" fill={hullStroke} />
      <rect
        x="10.5"
        y="5.4"
        width="18.5"
        height="11.2"
        rx="3.2"
        fill="#060709"
        stroke={hullStroke}
        strokeOpacity="0.45"
        strokeWidth="0.9"
      />
      <line
        x1="23.5"
        y1="5.8"
        x2="23.5"
        y2="16.2"
        stroke={hullStroke}
        strokeOpacity="0.35"
        strokeWidth="0.9"
      />
      <rect
        x="37.2"
        y="4.6"
        width="2"
        height="3.4"
        rx="0.7"
        className={isParked ? "hazard-lamp hazard-blink" : "head-lamp"}
      />
      <rect
        x="37.2"
        y="14"
        width="2"
        height="3.4"
        rx="0.7"
        className={isParked ? "hazard-lamp hazard-blink" : "head-lamp"}
      />
    </svg>
  );
}

export default function ExpresswaySimulator({
  simulation,
  onSelectVehicle,
  liveHasData = false,
}) {
  const {
    risk,
    vehicles,
    selectedVehicleId,
    geohashSegments,
    activeGeohash,
    fogZones,
    falsePositiveSuppressed,
  } = simulation;

  const selectedVehicle =
    vehicles.find((v) => v.id === selectedVehicleId) || vehicles[0] || null;

  return (
    <div
      className={`expressway-map ${
        risk === "PILEUP_RISK"
          ? "fog-active"
          : risk === "PATCHY_FOG"
            ? "patchy-active"
            : "clear-active"
      }`}
    >
      {/* CONTINUOUS GEOSPATIAL GEOHASH TELEMETRY STRIP */}
      <div
        className="geohash-strip"
        aria-label="Continuous GeoHash corridor telemetry strip"
      >
        {geohashSegments.map((segment) => {
          const segRisk = RISK_LEVELS[segment.risk] || RISK_LEVELS.CLEAR;
          const isAffected =
            segment.risk === "PILEUP_RISK" || segment.risk === "PATCHY_FOG";
          const containsSelected = selectedVehicle?.geohash === segment.id;
          const hasConsensusScore =
            typeof segment.consensusScore === "number" &&
            !Number.isNaN(segment.consensusScore);
          const visibilityLabel =
            typeof segment.visibilityMeters === "number"
              ? `VIS ${segment.visibilityMeters}m`
              : "VIS —";

          return (
            <div
              key={segment.id}
              className={`geohash-cell ${
                segment.risk === "PILEUP_RISK"
                  ? "geohash-danger"
                  : segment.risk === "PATCHY_FOG"
                    ? "geohash-amber"
                    : "geohash-clear"
              } ${containsSelected ? "geohash-selected-node" : ""}`}
            >
              <div className="geohash-head">
                <span className="geohash-id-wrap">
                  <i
                    className="geohash-dot"
                    style={{
                      backgroundColor: isAffected ? segRisk.color : "#10B981",
                    }}
                  />
                  <code>#{segment.id}</code>
                </span>
                <span
                  className="geohash-risk-label"
                  style={{
                    color: isAffected ? segRisk.color : "#A1A1AA",
                  }}
                >
                  {segment.risk}
                </span>
              </div>

              <div className="geohash-meta">
                <span>{visibilityLabel}</span>
                <span>{segment.vehicleCount} VEH</span>
                {hasConsensusScore && (
                  <span>CONS {Math.round(segment.consensusScore * 100)}%</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* MULTI-LANE DIGITAL TWIN HIGHWAY */}
      <div
        className={`highway highway-${risk.toLowerCase()}`}
        role="region"
        aria-label="Multi-lane expressway digital twin"
      >
        {/* SUBTLE ASPHALT TEXTURE, TIRE TRACKS & DEPTH LIGHTING */}
        <div className="asphalt-texture" aria-hidden="true" />
        <div className="lane-wear-tracks" aria-hidden="true" />
        <div className="road-perspective-glow" aria-hidden="true" />

        {/* ROADSIDE LIGHTING LUMINAIRES */}
        <div className="roadside-lights" aria-hidden="true">
          {ROADSIDE_LIGHTS.map((pos) => (
            <span
              key={pos}
              className="roadside-luminaire"
              style={{ left: pos }}
            />
          ))}
        </div>

        {/* GEOHASH GRID OVERLAY COLUMNS (1:1 ALIGNED WITH STRIP) */}
        <div className="geohash-columns" aria-hidden="true">
          {geohashSegments.map((segment) => {
            const isDanger = segment.risk === "PILEUP_RISK";
            const isAmber = segment.risk === "PATCHY_FOG";
            return (
              <div
                key={segment.id}
                className={`geohash-column-divider ${
                  isDanger
                    ? "col-danger"
                    : isAmber
                      ? "col-amber"
                      : "col-clear"
                }`}
              >
                {isDanger && <span className="radar-pulse-ring" />}
                {isAmber && <span className="radar-pulse-ring radar-amber" />}
                <span className="col-badge">
                  #{segment.id} · {segment.vehicleCount}
                </span>
              </div>
            );
          })}
        </div>

        {/* SHOULDERS & KM MARKERS */}
        <div className="shoulder shoulder-top">
          <span>MEDIAN BARRIER</span>
          <span className="direction-flow">NORTHBOUND › › ›</span>
        </div>

        {KM_MARKERS.map((km) => (
          <div
            key={km.label}
            className="km-marker"
            style={{ left: km.left }}
            aria-hidden="true"
          >
            <i />
            <span>{km.label}</span>
          </div>
        ))}

        {/* LANE LABELS & CHEVRONS */}
        <div className="lane-tag lane-tag-1">L1</div>
        <div className="lane-tag lane-tag-2">L2</div>
        <div className="lane-tag lane-tag-3">L3</div>

        <div className="lane-chevrons lane-chevrons-1" aria-hidden="true">
          › &nbsp; › &nbsp; ›
        </div>
        <div className="lane-chevrons lane-chevrons-2" aria-hidden="true">
          › &nbsp; › &nbsp; ›
        </div>
        <div className="lane-chevrons lane-chevrons-3" aria-hidden="true">
          › &nbsp; › &nbsp; ›
        </div>

        <div className="shoulder shoulder-bottom">
          <span>EMERGENCY SHOULDER</span>
          <span>YAMUNA EXPRESSWAY</span>
        </div>

        {/* ANIMATED LANE DIVIDERS */}
        <div className="lane-divider lane-divider-1" />
        <div className="lane-divider lane-divider-2" />

        {/* ATMOSPHERIC FOG / VISIBILITY ZONES */}
        {fogZones.map((zone, idx) => (
          <div
            key={`${zone.intensity}-${idx}`}
            className={`fog-zone fog-zone-${zone.intensity}`}
            style={{
              left: `${zone.startPct}%`,
              width: `${zone.widthPct}%`,
            }}
          >
            <div className="fog-mist-layer" aria-hidden="true" />
            {zone.intensity === "black" ? (
              <div className="fog-overlay">
                <i />
                <span>BLACK-FOG BANK · 20 m VISIBILITY · PILE-UP RISK</span>
              </div>
            ) : (
              <div className="fog-patch-label">
                <span>PATCHY FOG POCKET · 120 m</span>
              </div>
            )}
          </div>
        ))}

        {/* VEHICLES */}
        {vehicles.map((vehicle) => {
          const category = getVehicleCategory(vehicle);
          const isParked = category === "PARKED";
          const isConvoy = vehicle.isConvoy;
          const isMoving = vehicle.state === "MOVING";
          const isSelected = selectedVehicle?.id === vehicle.id;
          const displaySpeed = vehicle.effectiveSpeedKmh ?? vehicle.speedKmh;
          const isBraking =
            isParked ||
            (typeof vehicle.effectiveSpeedKmh === "number" &&
              vehicle.effectiveSpeedKmh < vehicle.speedKmh);

          return (
            <button
              key={vehicle.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onSelectVehicle(vehicle.id)}
              className={`sim-vehicle ${isParked ? "parked" : "moving"} ${
                isConvoy ? "convoy-vehicle" : ""
              } ${isSelected ? "selected-vehicle" : ""}`}
              style={{
                left: `${vehicle.position}%`,
                top: LANE_CENTERS[vehicle.lane] || "50%",
              }}
              title={`${vehicle.id} (${vehicle.tag}) · ${displaySpeed} km/h · GeoHash #${vehicle.geohash}`}
            >
              {isParked && (
                <span className="stopped-beacon-ring" aria-hidden="true" />
              )}

              <span className="vehicle-chassis-row">
                {isSelected && (
                  <span className="selection-brackets" aria-hidden="true" />
                )}
                {isMoving && (
                  <span className="vehicle-motion-trail" aria-hidden="true" />
                )}
                <VehicleSilhouette
                  category={category}
                  isConvoy={isConvoy}
                  isBraking={isBraking}
                />
              </span>

              <span className="vehicle-id-tag">
                <strong>{vehicle.id}</strong>
                <small>
                  {isParked
                    ? falsePositiveSuppressed
                      ? "STOPPED · SUPPRESSED"
                      : "STOPPED"
                    : isBraking
                      ? `${displaySpeed} km/h · BRK`
                      : `${displaySpeed} km/h`}
                </small>
              </span>
            </button>
          );
        })}

        {/* EMPTY LIVE STATE NOTICE (NO FABRICATED VEHICLES) */}
        {(!liveHasData || vehicles.length === 0) && (
          <div className="live-empty-overlay">
            <span>
              {!liveHasData
                ? "AWAITING LIVE CORRIDOR STATE"
                : "NO ACTIVE VEHICLES REPORTED"}
            </span>
          </div>
        )}

        {/* STATIONARY HAZARD MARKER */}
        {falsePositiveSuppressed && selectedVehicle?.state === "STOPPED" && (
          <div className="incident-marker suppression-marker">
            <span>
              SINGLE NODE STOPPED · #{activeGeohash} · FALSE POSITIVE SUPPRESSED
            </span>
          </div>
        )}
      </div>

      {/* INLINE SELECTED NODE TELEMETRY BAR */}
      {selectedVehicle ? (
        <div className="selected-node-panel" aria-label="Selected Node panel">
          <div className="selected-node-header">
            <span className="eyebrow">NODE TELEMETRY</span>
            <div className="node-quick-select">
              {vehicles.map((vehicle) => (
                <button
                  key={vehicle.id}
                  type="button"
                  className={`node-chip ${
                    selectedVehicle.id === vehicle.id ? "active" : ""
                  }`}
                  onClick={() => onSelectVehicle(vehicle.id)}
                >
                  {vehicle.id}
                </button>
              ))}
            </div>
          </div>

          <div className="vehicle-telemetry-bar">
            <div className="telemetry-item">
              <span>VEHICLE ID</span>
              <strong>{selectedVehicle.id}</strong>
            </div>
            <div className="telemetry-item">
              <span>VEHICLE TYPE</span>
              <strong>{selectedVehicle.tag}</strong>
            </div>
            <div className="telemetry-item">
              <span>LANE</span>
              <strong>LANE 0{selectedVehicle.lane}</strong>
            </div>
            <div className="telemetry-item">
              <span>CURRENT SPEED</span>
              <strong>
                {selectedVehicle.hasRawSpeed === false
                  ? "—"
                  : `${selectedVehicle.effectiveSpeedKmh ?? selectedVehicle.speedKmh} km/h`}
              </strong>
            </div>
            <div className="telemetry-item">
              <span>GEOHASH CELL</span>
              <code>#{selectedVehicle.geohash}</code>
            </div>
            <div className="telemetry-item">
              <span>VEHICLE STATE</span>
              <strong
                style={{
                  color:
                    selectedVehicle.state === "STOPPED" ? "#F59E0B" : "#10B981",
                }}
              >
                {selectedVehicle.state}
              </strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="selected-node-panel">
          <div className="selected-node-header">
            <span className="eyebrow">NODE TELEMETRY</span>
            <span className="inspector-empty">
              No live node selected — awaiting backend state.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
