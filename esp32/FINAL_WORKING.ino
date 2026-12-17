#include <Arduino.h>
#include <math.h>
#include <Wire.h>
#include <SPI.h>
#include <SD.h>
#include <RTClib.h>

// ==========================================
// CT CHANNEL CONFIGURATION
// Each channel is fully independent:
//  - own pin, burden resistor, calibration factor
//  - own no-load calibration (startup or by serial command)
//  - own fault detection (unplugged sensor does not stop the other)
//  - own CSV log file
// ==========================================

#define NUM_CT 2

struct CTChannel {
  const char *name;
  int pin;
  float burden;               // ohms
  float calibrationFactor;
  bool calibrateAtStartup;    // set false to skip startup calibration for this CT
  const char *logFile;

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
// ==========================================

void initializeRTC() {

  Wire.begin(RTC_SDA, RTC_SCL);

  if (rtc.begin()) {

    rtcReady = true;
    Serial.println("RTC detected successfully.");

    if (rtc.lostPower()) {
      rtc.adjust(DateTime(F(__DATE__), F(__TIME__)));
      Serial.println("RTC time adjusted to compile time.");
    }

  } else {

    rtcReady = false;
    Serial.println("ERROR: RTC not detected.");
  }
}

// ==========================================
// INITIALIZE SD CARD (one CSV file per CT)
// ==========================================

void createLogFileIfNeeded(const char *path) {

  if (SD.exists(path)) return;

  File file = SD.open(path, FILE_WRITE);

  if (file) {
    file.println("Date,Time,Measured_RMS_V,Corrected_RMS_V,Current_A");
    file.flush();
    file.close();

    Serial.print("CSV file created: ");
    Serial.println(path);
  } else {
    Serial.print("ERROR: Could not create ");
    Serial.println(path);
  }
}

void initializeSD() {

  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);

  SPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);

  if (SD.begin(SD_CS, SPI, 4000000)) {

    sdReady = true;
    Serial.println("SD card initialized successfully.");

    for (int i = 0; i < NUM_CT; i++) {
      createLogFileIfNeeded(ct[i].logFile);
    }

  } else {

    sdReady = false;
    Serial.println("ERROR: SD card initialization failed.");
  }
}

// ==========================================
// GET RTC TIMESTAMP
// ==========================================

void getTimestamp(char *dateBuffer, char *timeBuffer) {

  strcpy(dateBuffer, "RTC_ERROR");
  strcpy(timeBuffer, "RTC_ERROR");

  if (!rtcReady) return;

  DateTime now = rtc.now();

  snprintf(dateBuffer, 16, "%04d-%02d-%02d",
           now.year(), now.month(), now.day());

  snprintf(timeBuffer, 16, "%02d:%02d:%02d",
           now.hour(), now.minute(), now.second());
}

// ==========================================
// SAVE ONE CHANNEL'S DATA TO ITS OWN FILE
// ==========================================

void saveToSD(
  const CTChannel &c,
  const char *date,
  const char *time,
  double measuredRMS,
  double correctedRMS,
  double current
) {

  if (!sdReady || !rtcReady) return;

  File file = SD.open(c.logFile, FILE_APPEND);

  if (!file) {
    Serial.print("ERROR: Cannot open ");
    Serial.println(c.logFile);
    return;
  }

  file.print(date);
  file.print(",");
  file.print(time);
  file.print(",");
  file.print(measuredRMS, 5);
  file.print(",");
  file.print(correctedRMS, 5);
  file.print(",");
  file.println(current, 2);

  file.flush();
  file.close();
}

// ==========================================
// PROCESS ONE CHANNEL (measure, print, log)
// A problem on one channel never blocks the other.
// ==========================================

void processChannel(CTChannel &c) {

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
    return;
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

  // Timestamp taken right after this channel's measurement
  char dateBuffer[16];
  char timeBuffer[16];
  getTimestamp(dateBuffer, timeBuffer);

  Serial.print("  Time: ");
  Serial.print(dateBuffer);
  Serial.print(" ");
  Serial.println(timeBuffer);

  Serial.print("  Measured AC RMS: ");
  Serial.print(measuredRMS, 5);
  Serial.println(" V");

  Serial.print("  Corrected AC RMS: ");
  Serial.print(voltageRMS, 5);
  Serial.println(" V");

  Serial.print("  Current: ");
  Serial.print(primaryCurrent, 2);
  Serial.println(" A RMS");

  if (rtcReady && sdReady) {
    saveToSD(c, dateBuffer, timeBuffer, measuredRMS, voltageRMS, primaryCurrent);
  } else {
    Serial.println("  Logging unavailable - check RTC/SD.");
  }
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
  Serial.println(" INDEPENDENT CHANNELS");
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

  for (int i = 0; i < NUM_CT; i++) {
    processChannel(ct[i]);
  }

  Serial.println("--------------------------------");

  delay(300);
}