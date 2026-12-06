#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "claw_hw_registry.h"

#ifdef __cplusplus
extern "C" {
#endif

#define PERSON_MAX_BOXES 8
#define PERSON_MAX_JPEG_BYTES (128 * 1024)

typedef enum {
    PERSON_OK,
    PERSON_BUSY,
    PERSON_CAMERA_MISSING,
    PERSON_CAMERA_OPEN,
    PERSON_CAMERA_FORMAT,
    PERSON_CAMERA_STREAM,
    PERSON_CAMERA_FRAME,
    PERSON_JPEG_DECODE,
    PERSON_MEMORY,
    PERSON_CAMERA_CLOSE,
    PERSON_JPEG_TOO_LARGE,
} person_status_t;

typedef struct {
    uint16_t left, top, right, bottom;
    uint16_t score_permille;
} person_box_t;

typedef struct {
    uint32_t id;
    person_status_t status;
    int32_t error;
    uint16_t width, height;
    uint32_t inference_ms;
    uint8_t count;
    person_box_t boxes[PERSON_MAX_BOXES];
    uint8_t *jpeg;
    uint32_t jpeg_bytes;
} person_result_t;

bool person_detection_start(claw_hw_registry_handle_t registry);
bool person_detection_available(void);
bool person_detection_request(uint32_t id, bool return_jpeg);
bool person_detection_poll(person_result_t *result);

#ifdef __cplusplus
}
#endif
