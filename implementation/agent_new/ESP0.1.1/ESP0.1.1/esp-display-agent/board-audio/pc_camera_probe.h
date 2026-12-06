#pragma once

#include <stdbool.h>
#include <stdint.h>
#include "claw_hw_registry.h"

enum {
    CAMERA_PROBE_OK = 0,
    CAMERA_PROBE_NOT_FOUND,
    CAMERA_PROBE_BUSY,
    CAMERA_PROBE_OPEN_FAILED,
    CAMERA_PROBE_CAPTURE_FAILED,
    CAMERA_PROBE_CLOSE_FAILED,
    CAMERA_PROBE_FORMAT_FAILED,
    CAMERA_PROBE_BUFFER_FAILED,
    CAMERA_PROBE_STREAM_FAILED,
};

typedef struct {
    uint32_t id;
    uint16_t width;
    uint16_t height;
    uint32_t format;
    uint32_t bytes;
    esp_err_t error;
    uint8_t status;
} pc_camera_result_t;

bool pc_camera_probe_start(claw_hw_registry_handle_t registry);
bool pc_camera_probe_request(uint32_t id);
bool pc_camera_probe_poll(pc_camera_result_t *result);
