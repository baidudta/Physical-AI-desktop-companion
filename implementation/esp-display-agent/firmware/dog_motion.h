#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

/* All calls belong to the companion task. No other module owns these PWM channels. */
esp_err_t dog_motion_init(uint32_t boot_nonce);
void dog_motion_receive(const uint8_t *data, size_t size);
void dog_motion_tick(int64_t now);
void dog_motion_emergency(void);
bool dog_motion_armed(void);
#define DOG_MOTION_STATUS_SIZE 21
void dog_motion_status(uint8_t status[DOG_MOTION_STATUS_SIZE]);
#define DOG_TRAJECTORY_STATUS_SIZE 20
void dog_motion_trajectory_status(uint8_t status[DOG_TRAJECTORY_STATUS_SIZE]);
