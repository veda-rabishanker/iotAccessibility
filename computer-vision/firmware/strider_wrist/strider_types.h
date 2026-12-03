// Types shared by the sketch. In a header so the Arduino build's generated function
// prototypes (placed above the first function) can see them.
#pragma once
#include <Arduino.h>

struct Step {
  uint16_t ms;
  uint8_t level;  // 0 = pause
};

struct Pattern {
  const char *name;
  uint8_t priority;  // A new cue interrupts the one playing only if its priority is >= that one's.
  const char *meaning;
  Step steps[12];
  uint8_t count;
};

struct SavedNetwork {
  String ssid;
  String password;
};
