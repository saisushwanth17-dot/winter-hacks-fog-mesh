"use strict";

const {
  CORRIDOR_LABELS,
  HAZARD_EVENT_SCHEMA_VERSION,
  MAX_PAYLOAD_BYTES,
  SUPPORTED_LANGUAGES,
} = require("./config");
const { ValidationError } = require("./errors");

const TEMPLATES = Object.freeze({
  "en-IN": {
    PATCHY_FOG: {
      title: "ZeroVis Simulation Advisory",
      body: (corridorName) =>
        `Simulated patchy fog has been detected on ${corridorName}. Prototype exercise alert.`,
    },
    PILEUP_RISK: {
      title: "ZeroVis Simulation Alert",
      body: (corridorName) =>
        `A high-risk simulated fog condition has been reported on ${corridorName}. Prototype exercise alert.`,
    },
  },
  "hi-IN": {
    PATCHY_FOG: {
      title: "ZeroVis सिमुलेशन सूचना",
      body: (corridorName) =>
        `${corridorName} पर सिमुलेटेड आंशिक कोहरे की स्थिति दर्ज की गई है।`,
    },
    PILEUP_RISK: {
      title: "ZeroVis सिमुलेशन अलर्ट",
      body: (corridorName) =>
        `${corridorName} पर सिमुलेटेड गंभीर कोहरे की स्थिति दर्ज की गई है।`,
    },
  },
});

function buildNotificationPayload(event, language = "en-IN") {
  const lang = SUPPORTED_LANGUAGES.includes(language) ? language : "en-IN";
  const langTemplates = TEMPLATES[lang];
  const tpl = langTemplates[event.newState];
  if (!tpl) {
    throw new ValidationError(`No notification template for severity ${event.newState}`);
  }

  const corridorLabels = CORRIDOR_LABELS[event.corridorId] || {
    "en-IN": event.corridorId,
    "hi-IN": event.corridorId,
  };
  const corridorName = corridorLabels[lang] || corridorLabels["en-IN"];

  const payload = {
    schemaVersion: HAZARD_EVENT_SCHEMA_VERSION,
    eventId: event.eventId,
    title: tpl.title,
    body: tpl.body(corridorName),
    severity: event.newState,
    corridorId: event.corridorId,
    geohash: event.geohash,
    transitionVersion: event.transitionVersion,
    resetGeneration: event.resetGeneration,
    language: lang,
    occurredAtMs: event.occurredAtMs,
    expiresAtMs: event.expiresAtMs,
    tag: `zerovis-${event.corridorId}-${event.geohash}`,
    simulation: true,
  };

  const serialized = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(serialized, "utf8");
  if (byteLength > MAX_PAYLOAD_BYTES) {
    throw new ValidationError(
      `Notification payload exceeds ${MAX_PAYLOAD_BYTES} UTF-8 bytes (${byteLength})`
    );
  }

  return { payload, serialized, byteLength };
}

module.exports = {
  TEMPLATES,
  buildNotificationPayload,
};
