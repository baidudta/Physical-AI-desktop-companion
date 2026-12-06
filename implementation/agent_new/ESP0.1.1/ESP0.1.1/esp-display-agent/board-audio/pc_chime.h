#pragma once

#include <stdbool.h>
#include <stdint.h>

enum {
    CHIME_PLAYED = 0,
    CHIME_NO_USB_AUDIO = 1,
    CHIME_BUSY = 2,
    CHIME_FAILED = 3,
};

typedef struct {
    uint32_t id;
    uint8_t status;
} pc_chime_result_t;

bool pc_chime_start(void);
bool pc_chime_request(uint32_t id);
bool pc_chime_poll(pc_chime_result_t *result);
