#define ARDUINOJSON_USE_LONG_LONG 1
#define ARDUINOJSON_USE_DOUBLE 1

#include <Arduino.h>
#include <math.h>
#include <Wire.h>
#include <SPI.h>
#include <SD.h>
#include <RTClib.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <time.h>

// ==========================================
// USER CONFIGURATION — edit these directly in this sketch.
// No separate secrets header is used.
// ==========================================

// Optional initial Wi-Fi network credentials. Leave empty to boot straight
// into the local setup hotspot and enter Wi-Fi from the app. Credentials saved
// from the app are stored in NVS and override these compile-time values.
#define WIFI_SSID ""
#define WIFI_PASSWORD ""

// Backend URL reachable from the ESP32 (no trailing slash).
// Hosted default: https://electricity-monitoring-system-0sfu.onrender.com
// Local examples: http://192.168.1.10:3000, https://monitor.example.lan
#define API_BASE_URL "https://electricity-monitoring-system-0sfu.onrender.com"

// Optional: override the auto-derived device ID (cmp_<chip MAC>). Leave empty
// to use the chip-derived ID.
#define DEVICE_ID ""

// Optional: WPA2 password (8-63 characters) for the local setup hotspot.
// Leave empty for an open setup hotspot.
#define SETUP_AP_PASSWORD ""

// Name of the ESP32 setup hotspot shown during first-time setup or recovery.
#define SETUP_AP_SSID "Compressor_Monitor_Setup"

// Optional: PEM-encoded CA certificate for HTTPS certificate validation.
// Leave empty to use setInsecure() on https URLs (the sketch logs a warning).
#define TLS_CA_CERT ""

// ==========================================
// NETWORK / LOG CONFIGURATION
// Measurement and calibration constants below are copied verbatim from
// FINAL_WORKING.ino. Nothing about the CT physics is changed here.
// ==========================================

static const char *FIRMWARE_VERSION = "2.4.3";
static const char *LOG_FILE_V2 = "/current_log_v2.csv";
static const char *CSV_HEADER_V2 =
  "Sequence,Timestamp_ISO,Date,Time,"
  "Measured_RMS_V,Corrected_RMS_V,Current_A,"
  "Measured_RMS_V_2,Corrected_RMS_V_2,Current_A_2";

static const uint32_t LIVE_INTERVAL_MS = 1000;
static const uint32_t SYNC_POLL_INTERVAL_MS = 3000;
static const uint32_t HEARTBEAT_INTERVAL_MS = 15000;
static const uint32_t WIFI_RETRY_MS = 15000;
static const uint32_t WIFI_CONFIG_POLL_MS = 5000;
static const uint32_t WIFI_APPLY_TIMEOUT_MS = 45000;
static const uint32_t WIFI_VERIFY_RETRY_MS = 2000;
// Keep the setup hotspot and local API up briefly after a successful local
// apply so the app can read lastApplyStatus and show a confirmed success
// message before the hotspot closes.
static const uint32_t SETUP_SUCCESS_HOLD_MS = 8000;
static const uint8_t WIFI_AP_AFTER_FAILURES = 2;
static const uint32_t NTP_RETRY_MS = 300000;
static const uint32_t NTP_RESYNC_MS = 6UL * 3600UL * 1000UL;
static const uint32_t NVS_SEQ_PERSIST_MS = 30000;
static const int HTTP_TIMEOUT_MS = 4000;
static const int SYNC_DEVICE_BATCH_SIZE = 100;

// ==========================================
// CT CHANNEL CONFIGURATION
// Each channel is fully independent:
//  - own pin, burden resistor, calibration factor
//  - own no-load calibration (startup or by serial command)
//  - own fault detection (unplugged sensor does not stop the other)
//  - unified dual-channel CSV log with one shared sequence stream
// ==========================================

#define NUM_CT 2

struct CTChannel {
  const char *name;
  int pin;
  float burden;               // ohms
  float calibrationFactor;
  bool calibrateAtStartup;    // set false to skip startup calibration for this CT
  const char *logFile;        // legacy per-channel file (preserved, not synced)

  double noiseVariance;
  bool calibrated;
  bool fault;
};

CTChannel ct[NUM_CT] = {
  // name,  pin, burden, calFactor, startupCal, logFile
  {"CT1",   34,  22.0,   1.0,       true,       "/ct1_log.csv", 0, false, false},
  {"CT2",   35,  22.0,   1.0,       true,       "/ct2_log.csv", 0, false, false}
};

const float CT_RATIO = 2000.0;

const int NUM_SAMPLES = 2000;
const uint32_t SAMPLE_INTERVAL_US = 200;

const int CALIBRATION_WINDOWS = 5;
const float CURRENT_THRESHOLD = 0.15;

// Sensor-fault detection: the biased signal should sit near mid-supply
// (about 1650 mV). If the average is far from that, the sensor / bias
// circuit is disconnected or faulty.
const double BIAS_MIN_MV = 500.0;
const double BIAS_MAX_MV = 2800.0;

// ==========================================
// RTC CONFIGURATION - DS3231
// ==========================================

#define RTC_SDA 21
#define RTC_SCL 22

RTC_DS3231 rtc;
bool rtcReady = false;

// ==========================================
// SD CARD CONFIGURATION - SPI
// ==========================================

#define SD_CS   5
#define SD_SCK  18
#define SD_MISO 19
#define SD_MOSI 23

bool sdReady = false;

// ==========================================
// DATA TYPES (declared before first function so Arduino prototypes can see them)
// ==========================================

struct ChannelSample {
  double measuredRMS;
  double correctedRMS;
  double primaryCurrent;
};

struct CsvRow {
  uint32_t sequence;
  char timestamp[24];
  bool valid1;
  double m1, c1, i1;
  bool valid2;
  double m2, c2, i2;
};

static CsvRow batchRows[SYNC_DEVICE_BATCH_SIZE];

// ==========================================
// CT MEASUREMENT (returns mean and variance)
// ==========================================

void measureChannel(int pin, double &mean, double &variance) {

  uint64_t sum = 0;
  uint64_t sumSquares = 0;

  uint32_t nextSample = micros();

  for (int i = 0; i < NUM_SAMPLES; i++) {

    uint32_t mv = analogReadMilliVolts(pin);

    sum += mv;
    sumSquares += (uint64_t)mv * mv;

    nextSample += SAMPLE_INTERVAL_US;

    while ((int32_t)(micros() - nextSample) < 0) {
      // Wait for next sample
    }
  }

  mean = (double)sum / NUM_SAMPLES;

  double meanSquare = (double)sumSquares / NUM_SAMPLES;
  variance = meanSquare - mean * mean;

  if (variance < 0) variance = 0;
}

bool biasLooksValid(double mean) {
  return (mean >= BIAS_MIN_MV && mean <= BIAS_MAX_MV);
}

// ==========================================
// NO-LOAD CALIBRATION FOR ONE CHANNEL
// ==========================================

bool calibrateChannel(CTChannel &c) {

  Serial.print(c.name);
  Serial.println(" NO-LOAD CALIBRATION STARTED");
  Serial.print("Ensure primary current of ");
  Serial.print(c.name);
  Serial.println(" is ZERO.");

  double totalVariance = 0;
  double totalMean = 0;

  for (int i = 0; i < CALIBRATION_WINDOWS; i++) {

    double mean, variance;
    measureChannel(c.pin, mean, variance);

    totalVariance += variance;
    totalMean += mean;

    Serial.print(c.name);
    Serial.print(" calibration window ");
    Serial.print(i + 1);
    Serial.println(" completed.");
  }

  double avgMean = totalMean / CALIBRATION_WINDOWS;

  if (!biasLooksValid(avgMean)) {
    c.fault = true;
    c.calibrated = false;

    Serial.print(c.name);
    Serial.print(" FAULT: signal mean is ");
    Serial.print(avgMean, 0);
    Serial.println(" mV. Check sensor / burden / bias circuit.");
    return false;
  }

  c.fault = false;
  c.noiseVariance = totalVariance / CALIBRATION_WINDOWS;
  c.calibrated = true;

  Serial.print(c.name);
  Serial.print(" calibration done. Noise RMS: ");
  Serial.print(sqrt(c.noiseVariance), 3);
  Serial.println(" mV");

  return true;
}

// ==========================================
// INITIALIZE RTC
// Networked behavior: a DS3231 that lost power is NOT set to compile time.
// It stays invalid until SNTP (or a manual set) provides a real UTC time.
// ==========================================

void initializeRTC() {

  Wire.begin(RTC_SDA, RTC_SCL);

  if (rtc.begin()) {

    rtcReady = true;
    Serial.println("RTC detected successfully.");

    if (rtc.lostPower()) {
      Serial.println("RTC lost power. History logging waits for SNTP or a manual time set.");
    }

  } else {

    rtcReady = false;
    Serial.println("ERROR: RTC not detected.");
  }
}

// ==========================================
// TIMESTAMP HELPERS
// The DS3231 is treated as UTC.
// ==========================================

bool clockIsValid() {
  if (!rtcReady) return false;
  DateTime now = rtc.now();
  int year = now.year();
  return (year >= 2020 && year <= 2100);
}

bool getUtcTimestamp(char *isoBuffer, char *dateBuffer, char *timeBuffer) {
  strcpy(dateBuffer, "RTC_ERROR");
  strcpy(timeBuffer, "RTC_ERROR");
  if (isoBuffer[0] != '\0') isoBuffer[0] = '\0';

  if (!rtcReady) return false;

  DateTime now = rtc.now();
  int year = now.year();
  if (year < 2020 || year > 2100) return false;

  snprintf(dateBuffer, 16, "%04d-%02d-%02d", year, now.month(), now.day());
  snprintf(timeBuffer, 16, "%02d:%02d:%02d", now.hour(), now.minute(), now.second());
  snprintf(isoBuffer, 32, "%sT%sZ", dateBuffer, timeBuffer);
  return true;
}

// ==========================================
// SD CARD / CSV v2
// ==========================================

void createUnifiedLogIfNeeded() {
  if (SD.exists(LOG_FILE_V2)) return;

  File file = SD.open(LOG_FILE_V2, FILE_WRITE);
  if (file) {
    file.println(CSV_HEADER_V2);
    file.flush();
    file.close();
    Serial.print("CSV file created: ");
    Serial.println(LOG_FILE_V2);
  } else {
    Serial.print("ERROR: Could not create ");
    Serial.println(LOG_FILE_V2);
  }
}

void initializeSD() {

  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);

  SPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);

  if (SD.begin(SD_CS, SPI, 4000000)) {

    sdReady = true;
    Serial.println("SD card initialized successfully.");
    createUnifiedLogIfNeeded();

  } else {

    sdReady = false;
    Serial.println("ERROR: SD card initialization failed.");
  }
}

static int splitCsvFields(char *line, char **fields, int maxFields) {
  int count = 0;
  char *p = line;
  while (count < maxFields) {
    fields[count++] = p;
    char *comma = strchr(p, ',');
    if (!comma) break;
    *comma = '\0';
    p = comma + 1;
  }
  return count;
}

static bool parseNumberField(const char *text, double &out) {
  if (text[0] == '\0') return false;
  char *endp = nullptr;
  double value = strtod(text, &endp);
  if (endp == text || *endp != '\0') return false;
  if (!isfinite(value)) return false;
  out = value;
  return true;
}

static void parseChannelTriple(
  char *fields[10],
  int start,
  bool &valid,
  double &measured,
  double &corrected,
  double &current
) {
  valid = false;
  bool any = fields[start][0] != '\0' || fields[start + 1][0] != '\0' || fields[start + 2][0] != '\0';
  if (!any) return;

  if (!parseNumberField(fields[start], measured)) return;
  if (!parseNumberField(fields[start + 1], corrected)) return;
  if (!parseNumberField(fields[start + 2], current)) return;
  if (measured < 0 || corrected < 0 || current < 0) return;
  valid = true;
}

static bool parseCsvRow(char *line, CsvRow &row) {
  size_t len = strlen(line);
  while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) {
    line[--len] = '\0';
  }
  if (len == 0) return false;

  char *fields[10];
  int count = splitCsvFields(line, fields, 10);
  if (count < 10) return false;

  char *endp = nullptr;
  unsigned long seq = strtoul(fields[0], &endp, 10);
  if (endp == fields[0] || *endp != '\0' || seq == 0) return false;
  if (fields[1][0] == '\0') return false;

  row.sequence = (uint32_t)seq;
  strncpy(row.timestamp, fields[1], sizeof(row.timestamp) - 1);
  row.timestamp[sizeof(row.timestamp) - 1] = '\0';

  parseChannelTriple(fields, 4, row.valid1, row.m1, row.c1, row.i1);
  parseChannelTriple(fields, 7, row.valid2, row.m2, row.c2, row.i2);
  if (!row.valid1 && !row.valid2) return false;

  return true;
}

static bool appendUnifiedRow(
  uint32_t sequence,
  const char *iso,
  const char *date,
  const char *timeBuf,
  const ChannelSample &s1,
  bool v1,
  const ChannelSample &s2,
  bool v2
) {
  if (!sdReady) return false;

  char ch1[64];
  char ch2[64];
  if (v1) {
    snprintf(ch1, sizeof(ch1), "%.5f,%.5f,%.2f", s1.measuredRMS, s1.correctedRMS, s1.primaryCurrent);
  } else {
    snprintf(ch1, sizeof(ch1), ",,");
  }
  if (v2) {
    snprintf(ch2, sizeof(ch2), "%.5f,%.5f,%.2f", s2.measuredRMS, s2.correctedRMS, s2.primaryCurrent);
  } else {
    snprintf(ch2, sizeof(ch2), ",,");
  }

  char line[192];
  int n = snprintf(
    line,
    sizeof(line),
    "%lu,%s,%s,%s,%s,%s\n",
    (unsigned long)sequence,
    iso,
    date,
    timeBuf,
    ch1,
    ch2
  );
  if (n <= 0 || n >= (int)sizeof(line)) {
    Serial.println("ERROR: CSV row formatting failed.");
    return false;
  }

  File file = SD.open(LOG_FILE_V2, FILE_APPEND);
  if (!file) {
    Serial.print("ERROR: Cannot open ");
    Serial.println(LOG_FILE_V2);
    return false;
  }

  size_t written = file.print(line);
  file.flush();
  file.close();

  if (written != (size_t)n) {
    Serial.println("ERROR: SD append failed (card full or removed?).");
    return false;
  }
  return true;
}

static int readCsvBatch(uint32_t fromSeq, int maxRecords, CsvRow *rows) {
  if (!sdReady || maxRecords <= 0) return 0;
  File file = SD.open(LOG_FILE_V2, FILE_READ);
  if (!file) return 0;

  char line[256];
  int count = 0;

  // Skip header line.
  int headerLen = file.readBytesUntil('\n', line, sizeof(line) - 1);
  line[headerLen > 0 ? headerLen : 0] = '\0';

  while (file.available() && count < maxRecords) {
    int len = file.readBytesUntil('\n', line, sizeof(line) - 1);
    if (len <= 0) break;
    line[len] = '\0';

    CsvRow row;
    if (!parseCsvRow(line, row)) continue;
    if (row.sequence < fromSeq) continue;

    if (count == 0) {
      if (row.sequence != fromSeq) break; // never skip a missing row
    } else {
      if (row.sequence != rows[count - 1].sequence + 1) break; // stop at first gap
    }

    rows[count++] = row;
  }

  file.close();
  return count;
}

// ==========================================
// NVS CONFIGURATION
// ==========================================

Preferences prefs;
String apiBaseUrl;
String deviceId;
String wifiSsid;
String wifiPassword;
String lastWifiRequestId;
String setupApSsid;
bool setupModeRequested = false;
uint32_t lastAckedSequence = 0;
uint32_t nextSequence = 1;
uint32_t lastLoggedSequence = 0;
uint32_t totalRecords = 0;
uint32_t lastPersistedNextSequence = 0;
unsigned long lastNextSeqPersistMs = 0;

static void loadConfig() {
  prefs.begin("compressor", false);

  String storedUrl = prefs.getString("api_base_url", "");
  if (storedUrl.length() > 0) {
    apiBaseUrl = storedUrl;
  } else {
    apiBaseUrl = API_BASE_URL;
  }
  while (apiBaseUrl.endsWith("/")) {
    apiBaseUrl.remove(apiBaseUrl.length() - 1);
  }

  String storedId = prefs.getString("device_id", "");
  if (storedId.length() > 0) {
    deviceId = storedId;
  } else if (strlen(DEVICE_ID) > 0) {
    deviceId = DEVICE_ID;
  } else {
    uint64_t mac = ESP.getEfuseMac();
    char idBuffer[32];
    snprintf(idBuffer, sizeof(idBuffer), "cmp_%012llx", (unsigned long long)(mac & 0xFFFFFFFFFFFFULL));
    deviceId = idBuffer;
  }

  if (strlen(SETUP_AP_SSID) > 0) {
    setupApSsid = SETUP_AP_SSID;
  } else {
    setupApSsid = "Compressor_Monitor_Setup";
  }
  setupModeRequested = prefs.getBool("setup_mode_requested", false);

  // Wi-Fi credentials saved by the app (NVS) override the compile-time
  // defaults. If neither exists, the device starts its local setup hotspot.
  String storedSsid = prefs.getString("wifi_ssid", "");
  if (storedSsid.length() > 0) {
    wifiSsid = storedSsid;
    wifiPassword = prefs.getString("wifi_password", "");
  } else if (strlen(WIFI_SSID) > 0) {
    wifiSsid = WIFI_SSID;
    wifiPassword = WIFI_PASSWORD;
  } else {
    wifiSsid = "";
    wifiPassword = "";
  }
  lastWifiRequestId = prefs.getString("wifi_req_id", "");

  lastAckedSequence = prefs.getUInt("last_acked_sequence", 0);
  nextSequence = prefs.getUInt("next_sequence", 1);
  if (nextSequence < 1) nextSequence = 1;
  lastPersistedNextSequence = nextSequence;

  Serial.print("[cfg] Device ID: ");
  Serial.println(deviceId);
  Serial.print("[cfg] API base URL: ");
  Serial.println(apiBaseUrl);
  Serial.print("[cfg] Wi-Fi SSID: ");
  if (wifiSsid.length() > 0) {
    Serial.println(wifiSsid);
  } else {
    Serial.println("(not set; local setup hotspot will start)");
  }
}

static void persistWifiCredentials(const String &ssid, const String &password, const String &requestId) {
  prefs.putString("wifi_ssid", ssid);
  prefs.putString("wifi_password", password);
  prefs.putString("wifi_req_id", requestId);
  lastWifiRequestId = requestId;
}

static void loadLogStateFromSD() {
  totalRecords = 0;
  lastLoggedSequence = 0;
  if (!sdReady || !SD.exists(LOG_FILE_V2)) return;

  File file = SD.open(LOG_FILE_V2, FILE_READ);
  if (!file) return;

  uint32_t size = (uint32_t)file.size();
  if (size > 0) {
    file.seek(0);
    uint8_t buffer[256];
    uint32_t newlineCount = 0;
    int n;
    while ((n = file.read(buffer, sizeof(buffer))) > 0) {
      for (int i = 0; i < n; i++) {
        if (buffer[i] == '\n') newlineCount++;
      }
    }
    totalRecords = newlineCount > 0 ? newlineCount - 1 : 0;
  }

  uint32_t tailStart = size > 4096 ? size - 4096 : 0;
  if (!file.seek(tailStart)) {
    file.close();
    return;
  }

  char line[256];
  if (tailStart > 0) {
    // Partial first line of the tail window; discard it.
    file.readBytesUntil('\n', line, sizeof(line) - 1);
  }

  while (file.available()) {
    int len = file.readBytesUntil('\n', line, sizeof(line) - 1);
    if (len <= 0) break;
    line[len] = '\0';

    CsvRow row;
    if (parseCsvRow(line, row) && row.sequence > lastLoggedSequence) {
      lastLoggedSequence = row.sequence;
    }
  }

  file.close();

  Serial.print("[sd] CSV v2 rows: ");
  Serial.print((unsigned long)totalRecords);
  Serial.print(", last sequence: ");
  Serial.println((unsigned long)lastLoggedSequence);
}

static void maybePersistNextSequence() {
  if (nextSequence == lastPersistedNextSequence) return;
  unsigned long now = millis();
  if (lastNextSeqPersistMs != 0 && now - lastNextSeqPersistMs < NVS_SEQ_PERSIST_MS) return;

  prefs.putUInt("next_sequence", nextSequence);
  lastPersistedNextSequence = nextSequence;
  lastNextSeqPersistMs = now;
}

// ==========================================
// CHANNEL PROCESSING (measurement math unchanged)
// A problem on one channel never blocks the other.
// ==========================================

bool processChannel(CTChannel &c, ChannelSample &out) {

  out.measuredRMS = 0;
  out.correctedRMS = 0;
  out.primaryCurrent = 0;

  double mean, variance;
  measureChannel(c.pin, mean, variance);

  Serial.print("[");
  Serial.print(c.name);
  Serial.println("]");

  // Fault check (sensor unplugged / bias missing)
  if (!biasLooksValid(mean)) {
    c.fault = true;
    Serial.print("  FAULT: no valid signal (mean ");
    Serial.print(mean, 0);
    Serial.println(" mV). Skipping this sensor.");
    return false;
  }

  // Sensor came back after a fault
  if (c.fault) {
    c.fault = false;
    Serial.println("  Sensor detected again.");
  }

  if (!c.calibrated) {
    Serial.println("  WARNING: not calibrated. Send its number on Serial to calibrate.");
  }

  // Remove baseline noise contribution
  double actualVariance = variance - c.noiseVariance;
  if (actualVariance < 0) actualVariance = 0;

  // Actual AC RMS voltage
  double voltageRMS = sqrt(actualVariance) / 1000.0;

  // Secondary current
  double secondaryCurrent = voltageRMS / c.burden;

  // Primary current
  double primaryCurrent = secondaryCurrent * CT_RATIO;
  primaryCurrent *= c.calibrationFactor;

  // Noise threshold
  if (primaryCurrent < CURRENT_THRESHOLD) {
    primaryCurrent = 0;
  }

  double measuredRMS = sqrt(variance) / 1000.0;

  out.measuredRMS = measuredRMS;
  out.correctedRMS = voltageRMS;
  out.primaryCurrent = primaryCurrent;

  Serial.print("  Measured AC RMS: ");
  Serial.print(measuredRMS, 5);
  Serial.println(" V");

  Serial.print("  Corrected AC RMS: ");
  Serial.print(voltageRMS, 5);
  Serial.println(" V");

  Serial.print("  Current: ");
  Serial.print(primaryCurrent, 2);
  Serial.println(" A RMS");

  return true;
}

// ==========================================
// SERIAL COMMANDS
// Send '1' to recalibrate CT1, '2' for CT2.
// Do this only when THAT sensor has zero current;
// the other sensor can stay under load.
// ==========================================

void handleSerialCommands() {

  while (Serial.available()) {

    char cmd = Serial.read();

    if (cmd >= '1' && cmd < '1' + NUM_CT) {
      Serial.println();
      calibrateChannel(ct[cmd - '1']);
      Serial.println();
    }
  }
}

// ==========================================
// NETWORK: Wi-Fi, SNTP, HTTP
// ==========================================

bool wifiWasConnected = false;
uint8_t wifiConnectAttempts = 0;
unsigned long lastWifiAttemptMs = 0;
unsigned long lastWifiConfigPollMs = 0;
unsigned long lastNtpAttemptMs = 0;
unsigned long lastNtpSyncOkMs = 0;

static bool deadlineActive(unsigned long deadline, unsigned long now) {
  return deadline != 0 && (int32_t)(now - deadline) < 0;
}

static bool deadlinePassed(unsigned long deadline, unsigned long now) {
  return deadline != 0 && (int32_t)(now - deadline) >= 0;
}

static bool actionDue(unsigned long last, uint32_t interval, unsigned long now) {
  return last == 0 || (uint32_t)(now - last) >= interval;
}

void maybeSyncClockWithSNTP() {
  if (WiFi.status() != WL_CONNECTED) return;

  unsigned long now = millis();
  bool clockOk = clockIsValid();

  if (!clockOk) {
    if (lastNtpAttemptMs != 0 && now - lastNtpAttemptMs < NTP_RETRY_MS) return;
  } else {
    if (lastNtpSyncOkMs != 0 && now - lastNtpSyncOkMs < NTP_RESYNC_MS) return;
    if (lastNtpAttemptMs != 0 && now - lastNtpAttemptMs < NTP_RETRY_MS) return;
  }

  lastNtpAttemptMs = now;
  configTime(0, 0, "pool.ntp.org", "time.google.com");

  struct tm timeInfo;
  if (getLocalTime(&timeInfo, 1500)) {
    int year = timeInfo.tm_year + 1900;
    if (year >= 2020 && year <= 2100) {
      rtc.adjust(DateTime(
        year,
        timeInfo.tm_mon + 1,
        timeInfo.tm_mday,
        timeInfo.tm_hour,
        timeInfo.tm_min,
        timeInfo.tm_sec
      ));
      lastNtpSyncOkMs = millis();
      Serial.print("[time] SNTP synced RTC to UTC: ");
      Serial.print(year);
      Serial.print("-");
      Serial.print(timeInfo.tm_mon + 1);
      Serial.print("-");
      Serial.print(timeInfo.tm_mday);
      Serial.print("T");
      Serial.print(timeInfo.tm_hour);
      Serial.print(":");
      Serial.print(timeInfo.tm_min);
      Serial.print(":");
      Serial.println(timeInfo.tm_sec);
      return;
    }
  }
  Serial.println("[time] SNTP not available yet; will retry.");
}

static int httpRequest(bool isPost, const String &path, const String &body, String *responseOut) {
  if (WiFi.status() != WL_CONNECTED) return -1000;

  bool https = apiBaseUrl.startsWith("https://");
  WiFiClient plainClient;
  WiFiClientSecure secureClient;
  WiFiClient *client;

  if (https) {
    if (strlen(TLS_CA_CERT) > 0) {
      secureClient.setCACert(TLS_CA_CERT);
    } else {
      secureClient.setInsecure();
    }
    client = &secureClient;
  } else {
    client = &plainClient;
  }

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);

  String url = apiBaseUrl + path;
  if (!http.begin(*client, url)) {
    return -2;
  }
  if (isPost) {
    http.addHeader("Content-Type", "application/json");
  }

  int code = isPost ? http.POST(body) : http.GET();
  if (responseOut) {
    *responseOut = (code > 0) ? http.getString() : String("");
  }
  http.end();
  return code;
}

unsigned long netPausedUntil = 0;
unsigned long syncPausedUntil = 0;
unsigned long backoffMs = 1000;

static void logPause(const char *label, unsigned long ms) {
  Serial.print("[net] ");
  Serial.print(label);
  Serial.print(" paused for ");
  Serial.print(ms / 1000);
  Serial.println(" s.");
}

static bool handleHttpCode(int code, const char *label, const String *response) {
  if (code >= 200 && code < 300) {
    backoffMs = 1000;
    return true;
  }

  unsigned long now = millis();

  if (code == 403) {
    netPausedUntil = now + 300000UL;
    Serial.print("[net] ");
    Serial.print(label);
    Serial.println(": device disabled by backend (403). Pausing 5 min.");
    logPause(label, 300000UL);
  } else if (code == 401) {
    netPausedUntil = now + 300000UL;
    Serial.print("[net] ");
    Serial.print(label);
    Serial.println(": unauthorized (401). Check API_BASE_URL/proxy. Pausing 5 min.");
  } else if (code == 409) {
    syncPausedUntil = now + 5000UL;
    Serial.print("[net] ");
    Serial.print(label);
    Serial.print(": sequence gap (409). ");
    if (response && response->length() > 0) {
      JsonDocument errDoc;
      if (!deserializeJson(errDoc, *response)) {
        JsonVariant expected = errDoc["error"]["details"]["expectedSequence"];
        if (!expected.isNull()) {
          Serial.print("Backend expected sequence ");
          Serial.print((unsigned long)expected.as<uint32_t>());
          Serial.print(". ");
        }
      }
    }
    Serial.println("Waiting 5 s; rows are never skipped.");
  } else if (code == 429) {
    netPausedUntil = now + 15000UL;
    Serial.print("[net] ");
    Serial.print(label);
    Serial.println(": rate limited (429). Waiting 15 s.");
  } else {
    backoffMs = backoffMs < 1000 ? 1000 : backoffMs;
    backoffMs = backoffMs * 2 > 60000UL ? 60000UL : backoffMs * 2;
    netPausedUntil = now + backoffMs;
    Serial.print("[net] ");
    Serial.print(label);
    Serial.print(" failed (code ");
    Serial.print(code);
    Serial.print("). Backoff ");
    Serial.print(backoffMs / 1000);
    Serial.println(" s.");
  }
  return false;
}

// ==========================================
// NETWORK: Wi-Fi PROVISIONING
// ==========================================

enum WifiApplyPhase {
  WIFI_PHASE_IDLE = 0,
  WIFI_PHASE_CONNECTING,
  WIFI_PHASE_VERIFYING
};

WifiApplyPhase wifiPhase = WIFI_PHASE_IDLE;
String candidateSsid;
String candidatePassword;
String candidateRequestId;
String previousSsid;
String previousPassword;
String previousRequestId;
bool candidateIsLocal = false;
bool candidateNvsCommitted = false;
unsigned long candidateDeadlineMs = 0;
unsigned long lastCandidateProbeMs = 0;

bool pendingWifiAck = false;
unsigned long lastPendingAckMs = 0;
String pendingWifiAckRequestId;
String pendingWifiAckStatus;
String pendingWifiAckMessage;

bool localWifiQueued = false;
String queuedLocalSsid;
String queuedLocalPassword;

bool setupApActive = false;
bool setupServerStarted = false;
bool setupRoutesRegistered = false;
String setupLastError;
String setupLastApplyStatus;
unsigned long setupSuccessHoldUntilMs = 0;
WebServer setupServer(80);

static String wifiJoinFailureDetail(const String &ssid) {
  String detail;
  wl_status_t status = WiFi.status();
  switch (status) {
    case WL_IDLE_STATUS:
      detail = "The ESP32 timed out before the join completed (status 0).";
      break;
    case WL_NO_SSID_AVAIL:
      detail = "The network was not found.";
      break;
    case WL_CONNECT_FAILED:
      detail = "The router rejected the password or security settings.";
      break;
    case WL_CONNECTION_LOST:
      detail = "The connection was lost during authentication.";
      break;
    default:
      detail = "The ESP32 could not finish joining the network (status " + String(static_cast<int>(status)) + ").";
      break;
  }

  int count = WiFi.scanNetworks(false, false);
  int matches = 0;
  int bestRssi = -127;
  int bestChannel = 0;
  if (count > 0) {
    for (int i = 0; i < count; i++) {
      if (WiFi.SSID(i) == ssid) {
        matches++;
        int rssi = WiFi.RSSI(i);
        if (rssi > bestRssi) {
          bestRssi = rssi;
          bestChannel = WiFi.channel(i);
        }
      }
    }
  }
  WiFi.scanDelete();

  if (matches > 0) {
    detail += " The network is visible (signal " + String(bestRssi) + " dBm, channel " + String(bestChannel) + ").";
  } else {
    detail += " The network was not visible in the ESP32's scan; check the exact SSID and that the router is broadcasting it on a band supported by this ESP32.";
  }
  return detail;
}

static String wifiFailureText(const String &ssid, bool connected, bool local) {
  if (!connected) {
    return "Could not join Wi-Fi \"" + ssid + "\". " + wifiJoinFailureDetail(ssid) + " Check the password and try again.";
  }
  if (local) {
    return "Joined Wi-Fi \"" + ssid + "\" but the backend at " + apiBaseUrl + " was not reachable.";
  }
  return "Joined Wi-Fi \"" + ssid + "\" but the backend did not confirm the change.";
}

static bool validateWifiInput(const String &rawSsid, const String &password, String &ssid, String &error) {
  ssid = rawSsid;
  ssid.trim();
  if (ssid.length() < 1 || ssid.length() > 32) {
    error = "ssid must be 1-32 bytes (the Wi-Fi SSID limit).";
    return false;
  }
  if (password.length() != 0 && (password.length() < 8 || password.length() > 63)) {
    error = "password must be 8-63 characters for a secured network, or empty for an open network.";
    return false;
  }
  return true;
}

static bool sendWifiAck(const String &requestId, const String &status, const String &message) {
  JsonDocument doc;
  doc["requestId"] = requestId;
  doc["status"] = status;
  if (message.length() > 0) doc["message"] = message;

  String body;
  serializeJson(doc, body);
  String response;
  int code = httpRequest(true, "/api/devices/" + deviceId + "/wifi-ack", body, &response);
  return code >= 200 && code < 300;
}

// ---- setup hotspot HTTP API ----

static void sendSetupJson(int code, const String &body) {
  setupServer.sendHeader("Access-Control-Allow-Origin", "*");
  setupServer.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  setupServer.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  setupServer.sendHeader("Cache-Control", "no-store");
  setupServer.send(code, "application/json", body);
}

static void sendSetupError(int code, const String &message) {
  JsonDocument doc;
  doc["error"] = message;
  String body;
  serializeJson(doc, body);
  sendSetupJson(code, body);
}

static void handleSetupRoot() {
  JsonDocument doc;
  doc["name"] = "Compressor Monitor setup";
  doc["deviceId"] = deviceId;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["endpoints"] = "GET /api/status, GET /api/scan, POST /api/wifi";
  String body;
  serializeJson(doc, body);
  sendSetupJson(200, body);
}

static void handleSetupOptions() {
  setupServer.sendHeader("Access-Control-Allow-Origin", "*");
  setupServer.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  setupServer.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  setupServer.send(204, "text/plain", String(""));
}

static void handleSetupStatus() {
  JsonDocument doc;
  doc["deviceId"] = deviceId;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  doc["configured"] = wifiSsid.length() > 0;
  doc["setupMode"] = setupApActive;
  doc["setupApSsid"] = setupApActive ? setupApSsid : "";
  doc["connecting"] = wifiPhase != WIFI_PHASE_IDLE || localWifiQueued;
  doc["staConnected"] = WiFi.status() == WL_CONNECTED;
  doc["supports5GHz"] = wifiSupports5GHz();
  doc["bandMode"] = wifiBandModeText();
  if (setupLastError.length() > 0) {
    doc["lastError"] = setupLastError;
  } else {
    doc["lastError"] = nullptr;
  }
  if (setupLastApplyStatus.length() > 0) {
    doc["lastApplyStatus"] = setupLastApplyStatus;
  } else {
    doc["lastApplyStatus"] = nullptr;
  }
  String body;
  serializeJson(doc, body);
  sendSetupJson(200, body);
}

static void handleSetupWifiPost() {
  if (wifiPhase != WIFI_PHASE_IDLE || localWifiQueued) {
    sendSetupError(409, "A Wi-Fi change is already in progress.");
    return;
  }
  if (!setupServer.hasArg("plain")) {
    sendSetupError(400, "Request body must be JSON.");
    return;
  }

  JsonDocument doc;
  DeserializationError parseError = deserializeJson(doc, setupServer.arg("plain"));
  if (parseError || !doc.is<JsonObject>()) {
    sendSetupError(400, "Request body must be a JSON object.");
    return;
  }
  if (!doc["ssid"].is<const char*>()) {
    sendSetupError(400, "ssid must be a string.");
    return;
  }
  if (!doc["password"].isNull() && !doc["password"].is<const char*>()) {
    sendSetupError(400, "password must be a string.");
    return;
  }

  String rawSsid = doc["ssid"].as<const char*>();
  String password = doc["password"].is<const char*>() ? String(doc["password"].as<const char*>()) : String("");
  String ssid;
  String error;
  if (!validateWifiInput(rawSsid, password, ssid, error)) {
    sendSetupError(400, error);
    return;
  }

  queuedLocalSsid = ssid;
  queuedLocalPassword = password;
  localWifiQueued = true;
  setupLastError = "";
  setupLastApplyStatus = "";
  setupSuccessHoldUntilMs = 0;

  JsonDocument response;
  response["accepted"] = true;
  response["message"] = "Testing Wi-Fi credentials. The setup hotspot closes after the device joins.";
  String body;
  serializeJson(response, body);
  sendSetupJson(202, body);
}

static void handleSetupScan() {
  JsonDocument doc;
  JsonArray networks = doc["networks"].to<JsonArray>();
  int count = WiFi.scanNetworks(false, false);
  if (count > 0) {
    for (int i = 0; i < count; i++) {
      String ssid = WiFi.SSID(i);
      if (ssid.length() == 0 || ssid == setupApSsid) continue;

      // Keep the strongest entry when the router advertises the same SSID
      // from several access points.
      JsonObject existing;
      bool duplicate = false;
      for (size_t j = 0; j < networks.size(); j++) {
        JsonObject item = networks[j];
        const char *itemSsid = item["ssid"].as<const char*>();
        if (itemSsid != nullptr && ssid == itemSsid) {
          existing = item;
          duplicate = true;
          break;
        }
      }
      int rssi = WiFi.RSSI(i);
      if (duplicate) {
        if (rssi > existing["rssi"].as<int>()) {
          existing["rssi"] = rssi;
          existing["channel"] = WiFi.channel(i);
          existing["secure"] = WiFi.encryptionType(i) != WIFI_AUTH_OPEN;
        }
        continue;
      }

      JsonObject item = networks.add<JsonObject>();
      item["ssid"] = ssid;
      item["rssi"] = rssi;
      item["channel"] = WiFi.channel(i);
      item["secure"] = WiFi.encryptionType(i) != WIFI_AUTH_OPEN;
    }
  }
  WiFi.scanDelete();
  String body;
  serializeJson(doc, body);
  sendSetupJson(200, body);
}

static void handleSetupNotFound() {
  sendSetupError(404, "Not found.");
}

static void registerSetupRoutes() {
  setupServer.on("/", HTTP_GET, handleSetupRoot);
  setupServer.on("/api/status", HTTP_OPTIONS, handleSetupOptions);
  setupServer.on("/api/status", HTTP_GET, handleSetupStatus);
  setupServer.on("/api/scan", HTTP_OPTIONS, handleSetupOptions);
  setupServer.on("/api/scan", HTTP_GET, handleSetupScan);
  setupServer.on("/api/wifi", HTTP_OPTIONS, handleSetupOptions);
  setupServer.on("/api/wifi", HTTP_POST, handleSetupWifiPost);
  setupServer.onNotFound(handleSetupNotFound);
  setupRoutesRegistered = true;
}

void updateSetupServer() {
  if (setupApActive && setupServerStarted) {
    setupServer.handleClient();
  }
}

static void startSetupAP() {
  if (setupApActive) return;
  WiFi.mode(wifiSsid.length() > 0 ? WIFI_AP_STA : WIFI_AP);
  enableWifiBands();
  size_t apPasswordLength = strlen(SETUP_AP_PASSWORD);
  bool protectedAp = apPasswordLength >= 8 && apPasswordLength <= 63;
  if (protectedAp) {
    WiFi.softAP(setupApSsid.c_str(), SETUP_AP_PASSWORD);
  } else {
    if (apPasswordLength > 0) {
      Serial.println("[wifi] SETUP_AP_PASSWORD must be 8-63 characters; starting an open setup hotspot.");
    }
    WiFi.softAP(setupApSsid.c_str());
  }
  setupApActive = true;
  if (!setupRoutesRegistered) {
    registerSetupRoutes();
  }
  if (!setupServerStarted) {
    setupServer.begin();
    setupServerStarted = true;
  }
  Serial.print("[wifi] Setup hotspot started: ");
  Serial.print(setupApSsid);
  Serial.println(protectedAp ? " (WPA2)" : " (open)");
  Serial.print("[wifi] Local setup API: http://");
  Serial.println(WiFi.softAPIP());
}

static void stopSetupAP() {
  if (!setupApActive) return;
  if (setupServerStarted) {
    setupServer.stop();
    setupServerStarted = false;
  }
  WiFi.softAPdisconnect(true);
  setupApActive = false;
  setupLastApplyStatus = "";
  setupSuccessHoldUntilMs = 0;
  WiFi.mode(WIFI_STA);
  Serial.println("[wifi] Setup hotspot stopped.");
}

// ---- candidate apply / revert ----

// Dual-band ESP32 variants (ESP32-C5) can use both 2.4 GHz and 5 GHz. The
// 2.4 GHz-only variants compile this as a no-op, so the same sketch works on
// both radio types.
static bool wifiSupports5GHz() {
#if defined(SOC_WIFI_SUPPORT_5G) && SOC_WIFI_SUPPORT_5G
  return true;
#else
  return false;
#endif
}

static void enableWifiBands() {
#if defined(SOC_WIFI_SUPPORT_5G) && SOC_WIFI_SUPPORT_5G
  WiFi.setBandMode(WIFI_BAND_MODE_AUTO);
#endif
}

static const char *wifiBandModeText() {
#if defined(SOC_WIFI_SUPPORT_5G) && SOC_WIFI_SUPPORT_5G
  if (!WiFi.STA.started() && !WiFi.AP.started()) return "2.4 + 5 GHz (auto)";
  switch (WiFi.getBandMode()) {
    case WIFI_BAND_MODE_5G_ONLY:
      return "5 GHz only";
    case WIFI_BAND_MODE_2G_ONLY:
      return "2.4 GHz only";
    default:
      return "2.4 + 5 GHz (auto)";
  }
#else
  return "2.4 GHz only";
#endif
}

static void beginWifiCandidate(const String &ssid, const String &password, const String &requestId, bool local) {
  setupLastApplyStatus = "";
  setupSuccessHoldUntilMs = 0;
  previousSsid = wifiSsid;
  previousPassword = wifiPassword;
  previousRequestId = lastWifiRequestId;
  candidateSsid = ssid;
  candidatePassword = password;
  candidateRequestId = requestId;
  candidateIsLocal = local;
  candidateNvsCommitted = false;
  candidateDeadlineMs = millis() + WIFI_APPLY_TIMEOUT_MS;
  lastCandidateProbeMs = 0;
  wifiPhase = WIFI_PHASE_CONNECTING;
  wifiWasConnected = false;
  wifiConnectAttempts = 0;

  Serial.print("[wifi] Testing new credentials for SSID ");
  Serial.println(candidateSsid);
  if (setupApActive) {
    WiFi.mode(WIFI_AP_STA);
  } else {
    WiFi.mode(WIFI_STA);
  }
  enableWifiBands();
  WiFi.disconnect();
  WiFi.begin(candidateSsid.c_str(), candidatePassword.length() > 0 ? candidatePassword.c_str() : nullptr);
}

static void clearWifiCandidateSecrets() {
  candidateSsid = "";
  candidatePassword = "";
  candidateRequestId = "";
  previousSsid = "";
  previousPassword = "";
  previousRequestId = "";
  candidateIsLocal = false;
  candidateNvsCommitted = false;
  candidateDeadlineMs = 0;
  lastCandidateProbeMs = 0;
}

static void finishWifiCandidateSuccess() {
  bool local = candidateIsLocal;
  wifiSsid = candidateSsid;
  wifiPassword = candidatePassword;
  lastWifiRequestId = candidateRequestId;
  wifiPhase = WIFI_PHASE_IDLE;
  wifiConnectAttempts = 0;
  lastWifiAttemptMs = 0;
  wifiWasConnected = false;
  setupModeRequested = false;
  prefs.putBool("setup_mode_requested", false);
  setupLastError = "";
  Serial.print("[wifi] Applied Wi-Fi SSID ");
  Serial.print(wifiSsid);
  Serial.println(local ? " (local setup)." : " (backend request).");

  if (local && setupApActive) {
    // Hold the setup AP and its local API open briefly so the app can confirm
    // the successful join before the hotspot disappears.
    setupLastApplyStatus = "applied";
    setupSuccessHoldUntilMs = millis() + SETUP_SUCCESS_HOLD_MS;
    Serial.println("[wifi] Local setup confirmed; holding hotspot for app confirmation.");
    clearWifiCandidateSecrets();
    return;
  }

  if (setupApActive) {
    stopSetupAP();
  }
  clearWifiCandidateSecrets();
}

static void failWifiCandidate() {
  bool local = candidateIsLocal;
  bool connected = WiFi.status() == WL_CONNECTED;
  String failedRequestId = candidateRequestId;
  String failedSsid = candidateSsid;
  String message = wifiFailureText(failedSsid, connected, local);
  setupLastApplyStatus = "";
  setupSuccessHoldUntilMs = 0;

  // If the remote request was already committed to NVS while probing backend
  // reachability, roll NVS and RAM back to the previous working credentials.
  if (candidateNvsCommitted) {
    persistWifiCredentials(previousSsid, previousPassword, previousRequestId);
  }
  wifiSsid = previousSsid;
  wifiPassword = previousPassword;
  lastWifiRequestId = previousRequestId;

  wifiPhase = WIFI_PHASE_IDLE;
  wifiConnectAttempts = 0;
  lastWifiAttemptMs = 0;
  wifiWasConnected = false;
  clearWifiCandidateSecrets();

  // The station may still be associated with the rejected candidate network.
  // Drop that link so the normal retry path reconnects the restored previous
  // credentials (and must not mistake the candidate link for success).
  WiFi.disconnect();

  if (local) {
    setupLastError = message;
    Serial.print("[wifi] Local setup failed: ");
    Serial.println(message);
    if (setupApActive) {
      // A failed local attempt stays in setup mode. Remember the request in
      // NVS so reconnecting the previous network (or a reboot) does not close
      // the recovery hotspot until new credentials succeed.
      setupModeRequested = true;
      prefs.putBool("setup_mode_requested", true);
    }
    if (wifiSsid.length() == 0) {
      WiFi.mode(WIFI_AP);
    } else if (setupApActive) {
      WiFi.mode(WIFI_AP_STA);
    }
  } else {
    pendingWifiAck = true;
    lastPendingAckMs = 0;
    pendingWifiAckRequestId = failedRequestId;
    pendingWifiAckStatus = "failed";
    pendingWifiAckMessage = message;
    Serial.print("[wifi] Remote Wi-Fi update failed: ");
    Serial.println(message);
  }
}

static void handleWifiCandidateProgress() {
  unsigned long now = millis();

  if (WiFi.status() == WL_CONNECTED) {
    if (wifiPhase == WIFI_PHASE_CONNECTING) {
      wifiPhase = WIFI_PHASE_VERIFYING;
      lastCandidateProbeMs = 0;
      Serial.print("[wifi] Associated with ");
      Serial.print(candidateSsid);
      Serial.print(", IP ");
      Serial.println(WiFi.localIP());
    }

    if (wifiPhase == WIFI_PHASE_VERIFYING) {
      if (actionDue(lastCandidateProbeMs, WIFI_VERIFY_RETRY_MS, now)) {
        lastCandidateProbeMs = now;

        // Never persist credentials for a network that cannot reach the
        // backend. A power loss during verification must still boot into the
        // previous working network (or the setup hotspot), never a dead one.
        if (candidateIsLocal || !candidateNvsCommitted) {
          String response;
          int code = httpRequest(false, "/health", "", &response);
          if (code < 200 || code >= 300) {
            Serial.print("[wifi] Backend check on candidate network failed (code ");
            Serial.print(code);
            Serial.println(").");
            return;
          }
          if (candidateIsLocal) {
            persistWifiCredentials(candidateSsid, candidatePassword, "");
            finishWifiCandidateSuccess();
            return;
          }
          // Backend is reachable on the candidate network. Persist before the
          // ACK so a lost ACK or reboot can re-ACK idempotently.
          persistWifiCredentials(candidateSsid, candidatePassword, candidateRequestId);
          candidateNvsCommitted = true;
        }

        if (sendWifiAck(candidateRequestId, "applied", "")) {
          finishWifiCandidateSuccess();
          return;
        }
        Serial.println("[wifi] Apply ACK not confirmed yet; retrying.");
      }
    }
  }

  if (deadlinePassed(candidateDeadlineMs, now)) {
    failWifiCandidate();
  }
}

// ---- remote config poll ----

static void pollWifiConfig() {
  String response;
  int code = httpRequest(false, "/api/devices/" + deviceId + "/wifi-config", "", &response);
  if (!handleHttpCode(code, "wifi-config", &response)) return;

  JsonDocument doc;
  if (deserializeJson(doc, response)) {
    Serial.println("[wifi] Could not parse /wifi-config response.");
    return;
  }
  JsonVariant request = doc["request"];
  if (request.isNull()) return;
  if (!request["requestId"].is<const char*>()) {
    Serial.println("[wifi] Ignoring malformed Wi-Fi config request.");
    return;
  }

  String requestId = request["requestId"].as<const char*>();
  if (requestId.length() == 0) {
    Serial.println("[wifi] Ignoring malformed Wi-Fi config request.");
    return;
  }
  String action = request["action"].is<const char*>()
    ? String(request["action"].as<const char*>())
    : String("configure");

  if (action == "setup") {
    if (requestId != lastWifiRequestId) {
      lastWifiRequestId = requestId;
      prefs.putString("wifi_req_id", requestId);
      setupModeRequested = true;
      prefs.putBool("setup_mode_requested", true);
      setupLastError = "";
      setupLastApplyStatus = "";
      setupSuccessHoldUntilMs = 0;
      startSetupAP();
      Serial.println("[wifi] Setup mode requested by the app.");
    } else if (!setupApActive) {
      setupLastError = "";
      setupLastApplyStatus = "";
      setupSuccessHoldUntilMs = 0;
      startSetupAP();
    }
    sendWifiAck(requestId, "applied", "");
    return;
  }
  if (action != "configure" || !request["ssid"].is<const char*>()) {
    Serial.println("[wifi] Ignoring unsupported Wi-Fi config request.");
    return;
  }

  String rawSsid = request["ssid"].as<const char*>();
  String password = request["password"].is<const char*>() ? String(request["password"].as<const char*>()) : String("");
  String ssid;
  String error;
  if (!validateWifiInput(rawSsid, password, ssid, error)) {
    Serial.println("[wifi] Ignoring invalid Wi-Fi config request.");
    return;
  }

  // Already committed: the earlier ACK may have been lost, so simply re-ACK.
  if (requestId == lastWifiRequestId) {
    sendWifiAck(requestId, "applied", "");
    return;
  }

  if (wifiPhase != WIFI_PHASE_IDLE || localWifiQueued) return;

  if (ssid == wifiSsid && password == wifiPassword) {
    lastWifiRequestId = requestId;
    persistWifiCredentials(ssid, password, requestId);
    // Re-sending the already active network still completes a pending
    // reconfiguration request, so leave setup mode and close the hotspot.
    setupModeRequested = false;
    prefs.putBool("setup_mode_requested", false);
    setupLastError = "";
    if (setupApActive) {
      stopSetupAP();
    }
    sendWifiAck(requestId, "applied", "");
    return;
  }

  beginWifiCandidate(ssid, password, requestId, false);
}

// ---- station connection management ----

void updateWiFi() {
  if (wifiPhase != WIFI_PHASE_IDLE) {
    handleWifiCandidateProgress();
    return;
  }

  if (setupSuccessHoldUntilMs != 0 && deadlinePassed(setupSuccessHoldUntilMs, millis())) {
    setupSuccessHoldUntilMs = 0;
    if (setupApActive) stopSetupAP();
  }

  if (localWifiQueued) {
    String ssid = queuedLocalSsid;
    String password = queuedLocalPassword;
    queuedLocalSsid = "";
    queuedLocalPassword = "";
    localWifiQueued = false;
    setupLastError = "";
    beginWifiCandidate(ssid, password, "", true);
    return;
  }

  // A customer-requested setup mode keeps the hotspot open even while the old
  // network is still connected, until new credentials are applied successfully.
  if (setupModeRequested && !setupApActive) {
    startSetupAP();
  }

  if (WiFi.status() == WL_CONNECTED) {
    if (!wifiWasConnected) {
      wifiWasConnected = true;
      Serial.print("[wifi] Connected, IP ");
      Serial.println(WiFi.localIP());
    }
    wifiConnectAttempts = 0;
    if (setupApActive && !setupModeRequested && setupSuccessHoldUntilMs == 0) {
      stopSetupAP();
    }

    if (pendingWifiAck) {
      unsigned long now = millis();
      if (actionDue(lastPendingAckMs, WIFI_VERIFY_RETRY_MS, now)) {
        lastPendingAckMs = now;
        if (sendWifiAck(pendingWifiAckRequestId, pendingWifiAckStatus, pendingWifiAckMessage)) {
          pendingWifiAck = false;
          pendingWifiAckRequestId = "";
          pendingWifiAckStatus = "";
          pendingWifiAckMessage = "";
          Serial.println("[wifi] Device reported the failed Wi-Fi update to the backend.");
        }
      }
    }
    return;
  }

  wifiWasConnected = false;
  if (wifiSsid.length() == 0) {
    if (!setupApActive) startSetupAP();
    return;
  }

  unsigned long now = millis();
  if (lastWifiAttemptMs != 0 && now - lastWifiAttemptMs < WIFI_RETRY_MS) return;
  lastWifiAttemptMs = now;

  // If the configured network keeps failing (for example the router password
  // changed), expose the local setup hotspot while continuing station retries.
  if (!setupApActive && wifiConnectAttempts >= WIFI_AP_AFTER_FAILURES) {
    startSetupAP();
  }
  wifiConnectAttempts++;

  Serial.print("[wifi] Connecting to ");
  Serial.print(wifiSsid);
  Serial.println("...");
  if (!setupApActive) {
    WiFi.mode(WIFI_STA);
  }
  enableWifiBands();
  WiFi.disconnect();
  WiFi.begin(wifiSsid.c_str(), wifiPassword.length() > 0 ? wifiPassword.c_str() : nullptr);
}

static void addStorageFields(JsonDocument &doc) {
  JsonObject storage = doc["storage"].to<JsonObject>();
  storage["sdReady"] = sdReady;
  uint32_t pending = lastLoggedSequence > lastAckedSequence
    ? lastLoggedSequence - lastAckedSequence
    : 0;
  storage["pendingRecords"] = pending;
  storage["totalRecords"] = totalRecords;
  if (sdReady) {
    uint64_t total = SD.totalBytes();
    uint64_t used = SD.usedBytes();
    uint64_t freeBytes = total > used ? total - used : 0;
    storage["freeBytes"] = freeBytes;
  }
}

static void addChannelFields(JsonDocument &doc, int channel, const ChannelSample &sample) {
  if (channel == 1) {
    doc["measuredRmsVoltage"] = sample.measuredRMS;
    doc["correctedRmsVoltage"] = sample.correctedRMS;
    doc["current"] = sample.primaryCurrent;
  } else {
    doc["measuredRmsVoltage2"] = sample.measuredRMS;
    doc["correctedRmsVoltage2"] = sample.correctedRMS;
    doc["current2"] = sample.primaryCurrent;
  }
}

// ==========================================
// NETWORK: LIVE / HEARTBEAT
// ==========================================

bool latestClockValid = false;
bool latestValid[2] = {false, false};
ChannelSample latestSamples[2];
char latestTimestampIso[24] = "";
bool latestCycleLogged = false;
uint32_t latestCycleSequence = 0;

unsigned long lastLiveMs = 0;
unsigned long lastSyncPollMs = 0;
unsigned long lastHeartbeatMs = 0;

static void sendLive() {
  if (!latestClockValid) return;

  JsonDocument doc;
  if (latestCycleLogged && latestCycleSequence > 0) {
    doc["sequence"] = latestCycleSequence;
  }
  if (lastLoggedSequence > 0) {
    doc["latestSequence"] = lastLoggedSequence;
  }
  doc["timestamp"] = latestTimestampIso;
  if (latestValid[0]) addChannelFields(doc, 1, latestSamples[0]);
  if (latestValid[1]) addChannelFields(doc, 2, latestSamples[1]);
  doc["rtcValid"] = true;
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  addStorageFields(doc);

  String body;
  serializeJson(doc, body);
  String response;
  int code = httpRequest(true, "/api/devices/" + deviceId + "/live", body, &response);
  handleHttpCode(code, "live", &response);
}

static void sendHeartbeat() {
  JsonDocument doc;
  if (lastLoggedSequence > 0) {
    doc["latestSequence"] = lastLoggedSequence;
  }
  doc["rtcValid"] = clockIsValid();
  doc["firmwareVersion"] = FIRMWARE_VERSION;
  addStorageFields(doc);

  String body;
  serializeJson(doc, body);
  String response;
  int code = httpRequest(true, "/api/devices/" + deviceId + "/heartbeat", body, &response);
  handleHttpCode(code, "heartbeat", &response);
}

// ==========================================
// NETWORK: HISTORICAL SYNC
// ==========================================

static void uploadBatch(const String &sessionId, uint32_t fromSeq, int maxRecords) {
  if (!sdReady) return;

  int count = readCsvBatch(fromSeq, maxRecords, batchRows);
  if (count <= 0) {
    Serial.print("[sync] No contiguous local rows starting at sequence ");
    Serial.println((unsigned long)fromSeq);
    return;
  }

  uint32_t lastInBatch = batchRows[count - 1].sequence;
  if (lastInBatch >= lastLoggedSequence) {
    lastInBatch = lastLoggedSequence;
  }

  JsonDocument doc;
  doc["sessionId"] = sessionId;
  if (lastLoggedSequence > 0) {
    doc["latestSequence"] = lastLoggedSequence;
  }
  doc["isFinalBatch"] = batchRows[count - 1].sequence >= lastLoggedSequence;
  JsonArray records = doc["records"].to<JsonArray>();

  for (int i = 0; i < count; i++) {
    const CsvRow &row = batchRows[i];
    JsonObject rec = records.add<JsonObject>();
    rec["sequence"] = row.sequence;
    rec["timestamp"] = row.timestamp;
    if (row.valid1) {
      rec["measuredRmsVoltage"] = row.m1;
      rec["correctedRmsVoltage"] = row.c1;
      rec["current"] = row.i1;
    }
    if (row.valid2) {
      rec["measuredRmsVoltage2"] = row.m2;
      rec["correctedRmsVoltage2"] = row.c2;
      rec["current2"] = row.i2;
    }
  }

  String body;
  serializeJson(doc, body);
  String response;
  int code = httpRequest(true, "/api/devices/" + deviceId + "/sync/batch", body, &response);
  if (handleHttpCode(code, "sync/batch", &response)) {
    Serial.print("[sync] Uploaded batch ");
    Serial.print((unsigned long)batchRows[0].sequence);
    Serial.print("-");
    Serial.print((unsigned long)batchRows[count - 1].sequence);
    Serial.print(" (");
    Serial.print(count);
    Serial.println(" record(s)); awaiting phone ACK.");
  }
}

static void pollSyncRequest() {
  String response;
  int code = httpRequest(false, "/api/devices/" + deviceId + "/sync/request", "", &response);
  if (!handleHttpCode(code, "sync/request", &response)) return;

  JsonDocument doc;
  if (deserializeJson(doc, response)) {
    Serial.println("[sync] Could not parse /sync/request response.");
    return;
  }

  JsonVariant ackVar = doc["ackThroughSequence"];
  if (!ackVar.isNull()) {
    uint32_t ack = ackVar.as<uint32_t>();
    if (ack > lastAckedSequence) {
      lastAckedSequence = ack;
      prefs.putUInt("last_acked_sequence", lastAckedSequence);
      Serial.print("[sync] Persisted phone ACK through sequence ");
      Serial.println((unsigned long)lastAckedSequence);
    }
  }

  if (doc["complete"].isNull() || doc["complete"].as<bool>()) return;

  const char *sessionId = doc["sessionId"].as<const char *>();
  JsonVariant fromVar = doc["fromSequence"];
  if (!sessionId || !sessionId[0] || fromVar.isNull()) return;

  uint32_t fromSeq = fromVar.as<uint32_t>();
  int batchSize = doc["batchSize"].isNull() ? SYNC_DEVICE_BATCH_SIZE : doc["batchSize"].as<int>();
  if (batchSize < 1) batchSize = 1;
  if (batchSize > SYNC_DEVICE_BATCH_SIZE) batchSize = SYNC_DEVICE_BATCH_SIZE;

  uploadBatch(String(sessionId), fromSeq, batchSize);
}

static void networkTick() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (wifiPhase != WIFI_PHASE_IDLE || localWifiQueued) return;
  if (strlen(apiBaseUrl.c_str()) == 0) return;

  unsigned long now = millis();
  if (deadlineActive(netPausedUntil, now)) return;

  if (actionDue(lastSyncPollMs, SYNC_POLL_INTERVAL_MS, now) && !deadlineActive(syncPausedUntil, now)) {
    lastSyncPollMs = now;
    pollSyncRequest();
    return;
  }

  if (actionDue(lastWifiConfigPollMs, WIFI_CONFIG_POLL_MS, now)) {
    lastWifiConfigPollMs = now;
    pollWifiConfig();
    if (wifiPhase != WIFI_PHASE_IDLE) return;
  }

  if (latestClockValid && actionDue(lastLiveMs, LIVE_INTERVAL_MS, now)) {
    lastLiveMs = now;
    sendLive();
    return;
  }

  if (actionDue(lastHeartbeatMs, HEARTBEAT_INTERVAL_MS, now)) {
    lastHeartbeatMs = now;
    sendHeartbeat();
  }
}

// ==========================================
// SETUP
// ==========================================

void setup() {

  Serial.begin(115200);
  delay(1500);

  analogReadResolution(12);

  for (int i = 0; i < NUM_CT; i++) {
    analogSetPinAttenuation(ct[i].pin, ADC_11db);
  }

  Serial.println();
  Serial.println("================================");
  Serial.println(" SCT-013 DUAL CURRENT MONITOR");
  Serial.println(" INDEPENDENT CHANNELS + NETWORK");
  Serial.println(" ESP32 + RTC + SD CARD");
  Serial.println("================================");

  // Each channel calibrates on its own. A channel with
  // calibrateAtStartup = false is skipped and can be calibrated
  // later by serial command, while the other keeps running.
  for (int i = 0; i < NUM_CT; i++) {

    if (ct[i].calibrateAtStartup) {
      calibrateChannel(ct[i]);
      Serial.println();
    } else {
      Serial.print(ct[i].name);
      Serial.println(" startup calibration skipped.");
    }
  }

  Serial.println("Initializing RTC...");
  initializeRTC();

  Serial.println();
  Serial.println("Initializing SD card...");
  initializeSD();

  loadConfig();
  if (apiBaseUrl.startsWith("https://") && strlen(TLS_CA_CERT) == 0) {
    Serial.println("[tls] WARNING: TLS_CA_CERT is not set; HTTPS certificate validation is disabled.");
  }
  loadLogStateFromSD();
  if (lastLoggedSequence + 1 > nextSequence) {
    nextSequence = lastLoggedSequence + 1;
  }

  Serial.print("[sync] next sequence: ");
  Serial.print((unsigned long)nextSequence);
  Serial.print(", last acked: ");
  Serial.println((unsigned long)lastAckedSequence);

  Serial.println();
  Serial.println("Starting current measurement...");
  Serial.println("Send '1' or '2' on Serial to recalibrate CT1 / CT2.");
}

// ==========================================
// MAIN LOOP
// ==========================================

void loop() {

  handleSerialCommands();

  Serial.println("--------------------------------");

  ChannelSample cycle[2];
  bool channelOk[2];
  channelOk[0] = processChannel(ct[0], cycle[0]);
  channelOk[1] = processChannel(ct[1], cycle[1]);

  char isoBuffer[32] = "";
  char dateBuffer[16];
  char timeBuffer[16];
  bool clockOk = getUtcTimestamp(isoBuffer, dateBuffer, timeBuffer);

  Serial.print("  Cycle time: ");
  if (clockOk) {
    Serial.println(isoBuffer);
  } else {
    Serial.println("RTC invalid - history logging paused.");
  }

  if (clockOk) {
    latestClockValid = true;
    strncpy(latestTimestampIso, isoBuffer, sizeof(latestTimestampIso) - 1);
    latestTimestampIso[sizeof(latestTimestampIso) - 1] = '\0';
    latestValid[0] = channelOk[0];
    latestValid[1] = channelOk[1];
    latestSamples[0] = cycle[0];
    latestSamples[1] = cycle[1];
    latestCycleLogged = false;

    if (sdReady && (channelOk[0] || channelOk[1])) {
      if (appendUnifiedRow(
            nextSequence,
            isoBuffer,
            dateBuffer,
            timeBuffer,
            cycle[0],
            channelOk[0],
            cycle[1],
            channelOk[1]
          )) {
        lastLoggedSequence = nextSequence;
        nextSequence++;
        totalRecords++;
        latestCycleLogged = true;
        latestCycleSequence = lastLoggedSequence;
      }
    } else if (!sdReady) {
      Serial.println("  Logging unavailable - SD card not ready.");
    } else {
      Serial.println("  Both CT channels faulted - no history row written.");
    }
  } else {
    latestClockValid = false;
    latestCycleLogged = false;
  }

  Serial.println("--------------------------------");

  maybePersistNextSequence();

  updateWiFi();
  updateSetupServer();
  if (WiFi.status() == WL_CONNECTED) {
    maybeSyncClockWithSNTP();
  }
  networkTick();

  delay(300);
}
