#pragma once
// Host-only test surrogate, not a real board pin map.
#define GPIO_NUM_MAX 64
#define GPIO_IS_VALID_OUTPUT_GPIO(x) ((x)>=0 && (x)<64)
