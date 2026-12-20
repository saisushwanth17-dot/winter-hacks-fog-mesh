import { useEffect, useState } from "react";

/**
 * Compact 5-node horizontal AWS pipeline pulse trace displaying live invocation
 * status and metadata across API Gateway -> Lambda -> DynamoDB -> Step Functions -> Polly.
 */
export default function AwsPipelineStrip({
  backendStatus,
  awsTelemetry,
  risk,
  pulseTimestamps = {},
}) {
  const [freshMap, setFreshMap] = useState({});

  useEffect(() => {
    const keys = Object.keys(pulseTimestamps).filter((k) => Boolean(pulseTimestamps[k]));
    if (!keys.length) {
      return undefined;
    }

    const activeTimer = window.setTimeout(() => {
      setFreshMap((prev) => ({
        ...prev,
        ...Object.fromEntries(keys.map((k) => [k, true])),
      }));
    }, 0);

    const expireTimer = window.setTimeout(() => {
      setFreshMap({});
    }, 3000);

    return () => {
      clearTimeout(activeTimer);
      clearTimeout(expireTimer);
    };
  }, [pulseTimestamps]);

  const isFresh = (key) => Boolean(freshMap[key]);
  const isOnline = backendStatus === "LIVE";

  const nodes = [
    {
      id: "apigw",
      label: "API GW",
      meta: isOnline
        ? awsTelemetry.latencyMs !== null
          ? `${awsTelemetry.latencyMs}ms`
          : "200 OK"
        : "SIM",
      active: isOnline,
      pulsing: isFresh("apigw"),
      tone: "emerald",
    },
    {
      id: "lambda",
      label: "Lambda",
      meta: `#${awsTelemetry.geohash || "ttnf8v"}`,
      active: isOnline,
      pulsing: isFresh("lambda"),
      tone: risk === "PILEUP_RISK" ? "crimson" : risk === "PATCHY_FOG" ? "amber" : "emerald",
    },
    {
      id: "ddb",
      label: "DynamoDB",
      meta:
        typeof awsTelemetry.consensusScore === "number"
          ? awsTelemetry.consensusScore.toFixed(2)
          : "0.00",
      active: isOnline,
      pulsing: isFresh("ddb"),
      tone: risk === "PILEUP_RISK" ? "crimson" : "emerald",
    },
    {
      id: "sfn",
      label: "Step Fn",
      meta: awsTelemetry.stepFunctionExecutionArn ? "EXEC" : "READY",
      active: Boolean(awsTelemetry.stepFunctionExecutionArn),
      pulsing: isFresh("sfn") || Boolean(awsTelemetry.stepFunctionExecutionArn),
      tone: awsTelemetry.stepFunctionExecutionArn ? "crimson" : "muted",
    },
    {
      id: "polly",
      label: "Polly",
      meta:
        awsTelemetry.voiceStatus === "CONNECTED"
          ? awsTelemetry.voiceId || "Kajal"
          : awsTelemetry.voiceStatus === "MOCK"
            ? "MOCK"
            : awsTelemetry.voiceStatus === "ERROR"
              ? "ERROR"
              : "STANDBY",
      active: awsTelemetry.voiceStatus === "CONNECTED",
      pulsing: isFresh("polly") && awsTelemetry.voiceStatus === "CONNECTED",
      tone:
        awsTelemetry.voiceStatus === "CONNECTED"
          ? "emerald"
          : awsTelemetry.voiceStatus === "MOCK"
            ? "amber"
            : awsTelemetry.voiceStatus === "ERROR"
              ? "crimson"
              : "muted",
    },
  ];

  return (
    <div className="aws-pipeline-strip" aria-label="Live AWS pipeline trace">
      {nodes.map((node, index) => (
        <div key={node.id} className="aws-pipe-step">
          <div
            className={`aws-pipe-node tone-${node.tone} ${
              node.active ? "is-active" : "is-idle"
            } ${node.pulsing ? "is-pulsing" : ""}`}
            title={`${node.label}: ${node.meta}`}
          >
            <span className="aws-pipe-title">{node.label}</span>
            <code className="aws-pipe-meta">{node.meta}</code>
          </div>
          {index < nodes.length - 1 && (
            <span className="aws-pipe-arrow" aria-hidden="true">
              →
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
