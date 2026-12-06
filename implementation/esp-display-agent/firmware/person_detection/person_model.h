#pragma once

#include "person_detection.h"

#ifdef __cplusplus
extern "C" {
#endif

void person_model_detect_jpeg(uint8_t *data, size_t size, person_result_t *result);

#ifdef __cplusplus
}
#endif
