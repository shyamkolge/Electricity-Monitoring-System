import { config } from '../config.js';
import { badRequest } from './errors.js';

const MIN_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
const MAX_TIMESTAMP_MS = Date.UTC(2100, 0, 1);

function fail(field, message) {
  throw badRequest(message, { field });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function requireObject(value, field = 'body') {
  if (!isPlainObject(value)) fail(field, `${field} must be a JSON object.`);
  return value;
}

export function requireString(value, field, { min = 1, max = 500, trim = true } = {}) {
  if (typeof value !== 'string') fail(field, `${field} must be a string.`);
  const result = trim ? value.trim() : value;
  if (result.length < min) fail(field, `${field} must contain at least ${min} characters.`);
  if (result.length > max) fail(field, `${field} must contain at most ${max} characters.`);
  return result;
}

export function optionalString(value, field, options) {
  if (value === undefined || value === null || value === '') return null;
  return requireString(value, field, options);
}

export function requireNumber(value, field, { min, max, integer = false } = {}) {
  let candidate = value;

  if (typeof candidate === 'string' && candidate.trim() !== '') {
    candidate = Number(candidate);
  }

  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) {
    fail(field, `${field} must be a finite number.`);
  }
  if (integer && !Number.isInteger(candidate)) fail(field, `${field} must be an integer.`);
  if (min !== undefined && candidate < min) fail(field, `${field} must be >= ${min}.`);
  if (max !== undefined && candidate > max) fail(field, `${field} must be <= ${max}.`);
  return candidate;
}

export function optionalNumber(value, field, options) {
  if (value === undefined || value === null || value === '') return null;
  return requireNumber(value, field, options);
}

export function optionalBoolean(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') fail(field, `${field} must be a boolean.`);
  return value;
}

export function optionalInteger(value, field, options = {}) {
  return optionalNumber(value, field, { ...options, integer: true });
}

export function normalizeTimestamp(value, field = 'timestamp') {
  if (typeof value !== 'string') fail(field, `${field} must be an ISO 8601 string.`);
  const raw = value.trim();

  const pattern = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?$/;
  if (!pattern.test(raw)) {
    fail(
      field,
      `${field} must look like YYYY-MM-DDTHH:mm:ssZ (missing timezone is treated as UTC).`,
    );
  }

  let normalized = raw.replace(' ', 'T');
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
    normalized += 'Z';
  }

  const parsed = new Date(normalized);
  const time = parsed.getTime();
  if (!Number.isFinite(time)) fail(field, `${field} is not a valid date/time.`);
  if (time < MIN_TIMESTAMP_MS || time > MAX_TIMESTAMP_MS) {
    fail(field, `${field} is outside the supported range (2020-2100). Check the device RTC.`);
  }

  return parsed.toISOString();
}

function pick(body, ...keys) {
  for (const key of keys) {
    if (body[key] !== undefined && body[key] !== null && body[key] !== '') return body[key];
  }
  return undefined;
}

export function normalizeStorage(raw, field = 'storage') {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) fail(field, `${field} must be an object.`);

  const storage = {};
  const sdReady = pick(raw, 'sdReady', 'sd_ready');
  if (sdReady !== undefined) storage.sdReady = optionalBoolean(sdReady, `${field}.sdReady`);

  const pendingRecords = pick(raw, 'pendingRecords', 'pending_records');
  if (pendingRecords !== undefined) {
    storage.pendingRecords = optionalInteger(pendingRecords, `${field}.pendingRecords`, {
      min: 0,
      max: 1_000_000_000,
    });
  }

  const totalRecords = pick(raw, 'totalRecords', 'total_records', 'logRecords', 'log_records');
  if (totalRecords !== undefined) {
    storage.totalRecords = optionalInteger(totalRecords, `${field}.totalRecords`, {
      min: 0,
      max: 1_000_000_000,
    });
  }

  const freeBytes = pick(raw, 'freeBytes', 'free_bytes');
  if (freeBytes !== undefined) {
    storage.freeBytes = optionalInteger(freeBytes, `${field}.freeBytes`, {
      min: 0,
      max: 1_000_000_000_000,
    });
  }

  const logFileSize = pick(raw, 'logFileSize', 'log_file_size');
  if (logFileSize !== undefined) {
    storage.logFileSize = optionalInteger(logFileSize, `${field}.logFileSize`, {
      min: 0,
      max: 1_000_000_000_000,
    });
  }

  return Object.keys(storage).length > 0 ? storage : null;
}

const CHANNEL_KEYS = {
  1: {
    measured: ['measuredRmsVoltage', 'measured_rms_voltage', 'measuredRMSV'],
    corrected: ['correctedRmsVoltage', 'corrected_rms_voltage', 'correctedRMSV'],
    current: ['current', 'currentA', 'current_a', 'current_amps'],
  },
  2: {
    measured: ['measuredRmsVoltage2', 'measured_rms_voltage_2', 'measuredRMSV2'],
    corrected: ['correctedRmsVoltage2', 'corrected_rms_voltage_2', 'correctedRMSV2'],
    current: ['current2', 'current_2', 'currentA2', 'current_amps_2'],
  },
};

/**
 * Reads one CT channel. A channel is all-or-nothing: either all three measured
 * values are present, or the channel is reported as unavailable (null). This
 * keeps a faulty sensor from blocking the other channel.
 */
function normalizeChannel(body, field, channel) {
  const keys = CHANNEL_KEYS[channel];
  const suffix = channel === 2 ? '2' : '';

  const measuredValue = pick(body, ...keys.measured);
  const correctedValue = pick(body, ...keys.corrected);
  const currentValue = pick(body, ...keys.current);
  const present = [measuredValue, correctedValue, currentValue].filter(
    (value) => value !== undefined,
  ).length;

  if (present === 0) {
    return { measuredRmsVoltage: null, correctedRmsVoltage: null, current: null };
  }

  if (present !== 3) {
    fail(
      `${field}.current${suffix}`,
      `CT${channel} must include measuredRmsVoltage${suffix}, correctedRmsVoltage${suffix} and current${suffix}, or none of them.`,
    );
  }

  return {
    measuredRmsVoltage: requireNumber(
      measuredValue,
      `${field}.measuredRmsVoltage${suffix}`,
      { min: 0, max: 10 },
    ),
    correctedRmsVoltage: requireNumber(
      correctedValue,
      `${field}.correctedRmsVoltage${suffix}`,
      { min: 0, max: 10 },
    ),
    current: requireNumber(currentValue, `${field}.current${suffix}`, {
      min: 0,
      max: 5000,
    }),
  };
}

/**
 * Normalizes a reading for the two independent CT channels. The firmware only
 * measures current and the two RMS voltage values taken from each CT burden
 * resistor. No power/energy/PF fields are accepted, by design.
 */
export function normalizeReading(
  body,
  { requireSequence = false, field = 'body', allowEmptyChannels = false } = {},
) {
  requireObject(body, field);

  const timestampValue = pick(body, 'timestamp', 'recordedAt', 'recorded_at');
  let timestamp;
  if (timestampValue !== undefined) {
    timestamp = normalizeTimestamp(timestampValue, `${field}.timestamp`);
  } else {
    const date = pick(body, 'date');
    const time = pick(body, 'time');
    if (typeof date !== 'string' || typeof time !== 'string') {
      fail(`${field}.timestamp`, `${field}.timestamp (or date + time) is required.`);
    }
    timestamp = normalizeTimestamp(`${date}T${time}`, `${field}.timestamp`);
  }

  const channel1 = normalizeChannel(body, field, 1);
  const channel2 = normalizeChannel(body, field, 2);

  if (!allowEmptyChannels && channel1.current === null && channel2.current === null) {
    fail(
      `${field}.current`,
      `At least one CT channel is required (${field}.current or ${field}.current2).`,
    );
  }

  const sequenceValue = pick(body, 'sequence', 'sequenceNumber', 'sequence_number');
  const sequence = optionalInteger(sequenceValue, `${field}.sequence`, {
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  });
  if (requireSequence && sequence === null) {
    fail(`${field}.sequence`, `${field}.sequence is required for historical records.`);
  }

  const rtcValue = pick(body, 'rtcValid', 'rtc_valid');
  const latestSequenceValue = pick(body, 'latestSequence', 'latest_sequence', 'logLastSequence', 'log_last_sequence');

  return {
    sequence,
    timestamp,
    measuredRmsVoltage: channel1.measuredRmsVoltage,
    correctedRmsVoltage: channel1.correctedRmsVoltage,
    current: channel1.current,
    measuredRmsVoltage2: channel2.measuredRmsVoltage,
    correctedRmsVoltage2: channel2.correctedRmsVoltage,
    current2: channel2.current,
    rtcValid: optionalBoolean(rtcValue, `${field}.rtcValid`),
    storage: normalizeStorage(pick(body, 'storage', 'sd'), `${field}.storage`),
    firmwareVersion: optionalString(
      pick(body, 'firmwareVersion', 'firmware_version'),
      `${field}.firmwareVersion`,
      { max: 64 },
    ),
    latestSequence: optionalInteger(latestSequenceValue, `${field}.latestSequence`, {
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
    }),
  };
}

export function normalizeBatch(body) {
  requireObject(body, 'body');

  const sessionId = requireString(body.sessionId ?? body.session_id, 'sessionId', { max: 100 });
  const rawRecords = body.records;
  if (!Array.isArray(rawRecords) || rawRecords.length === 0) {
    fail('records', 'records must be a non-empty array.');
  }
  if (rawRecords.length > config.sync.maxRecordsPerBatch) {
    fail('records', `records must contain at most ${config.sync.maxRecordsPerBatch} entries.`);
  }

  const records = rawRecords.map((record, index) =>
    normalizeReading(record, { requireSequence: true, field: `records[${index}]` }),
  );

  for (let index = 1; index < records.length; index += 1) {
    const previous = records[index - 1].sequence;
    const current = records[index].sequence;
    if (current <= previous) {
      fail(
        `records[${index}].sequence`,
        'Record sequences must be strictly increasing inside a batch.',
      );
    }
    if (current !== previous + 1) {
      fail(
        `records[${index}].sequence`,
        `Sequence gap inside batch: expected ${previous + 1}, received ${current}.`,
      );
    }
  }

  const latestSequenceValue = pick(
    body,
    'latestSequence',
    'latest_sequence',
    'logLastSequence',
    'log_last_sequence',
  );
  const latestSequence = optionalInteger(latestSequenceValue, 'latestSequence', {
    min: records.at(-1).sequence,
    max: Number.MAX_SAFE_INTEGER,
  });

  return {
    sessionId,
    records,
    latestSequence: latestSequence ?? null,
    isFinalBatch:
      optionalBoolean(
        pick(body, 'isFinalBatch', 'is_final_batch', 'final'),
        'isFinalBatch',
      ) ?? false,
  };
}

export function parseBooleanQuery(value) {
  if (value === undefined) return undefined;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw badRequest('Boolean query parameters must be true, false, 1 or 0.');
}

/**
 * Validates credentials entered in the app before they are relayed to an
 * ESP32. The password is returned unchanged (no trimming) and must never be
 * logged or included in an app-facing status response.
 */
export function normalizeWifiCredentials(body, field = 'body') {
  requireObject(body, field);

  const ssid = requireString(body.ssid, `${field}.ssid`, { min: 1, max: 64, trim: true });
  if (Buffer.byteLength(ssid, 'utf8') > 32) {
    fail(`${field}.ssid`, `${field}.ssid must be at most 32 bytes (the Wi-Fi SSID limit).`);
  }

  const passwordValue = body.password === undefined || body.password === null ? '' : body.password;
  if (typeof passwordValue !== 'string') {
    fail(`${field}.password`, `${field}.password must be a string.`);
  }
  if (passwordValue.length > 0) {
    if (passwordValue.length < 8 || passwordValue.length > 63) {
      fail(
        `${field}.password`,
        `${field}.password must be 8-63 characters for WPA/WPA2, or empty for an open network.`,
      );
    }
  }

  return { ssid, password: passwordValue };
}
