#pragma once
// Fill only after verifying the board schematic, wiring and servo data.
// pin = GPIO number, dir = +1 or -1, center/lo/hi = pulse widths (us).
// us_per_deg = measured pulse-width change per degree near neutral (positive).
struct Cal { int pin, dir, center, lo, hi; float us_per_deg; };
static const Cal LEGS[4] = {
  {-1, 0, 0, 0, 0, 0}, // FL: front left
  {-1, 0, 0, 0, 0, 0}, // FR: front right
  {-1, 0, 0, 0, 0, 0}, // RL: rear left
  {-1, 0, 0, 0, 0, 0}, // RR: rear right
};
static const bool ALLOW_WALK = false;  // Only after each leg passes supported tests.
