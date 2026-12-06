#include "dog_motion.h"
#include <math.h>
#include <string.h>
#include "driver/ledc.h"
#include "esp_timer.h"

#define SERVO_COUNT 5
#define PWM_PERIOD_US 20000
#define PWM_MAX 16383
#define LEASE_US 350000
#define POSE_DIRECT_COMMAND 5
#define TRAJECTORY_UPLOAD_COMMAND 6
#define TRAJECTORY_START_COMMAND 7
#define TRAJECTORY_LEASE_COMMAND 8
#define TRAJECTORY_HOLD_COMMAND 9
#define TRAJECTORY_MAX_FRAMES 64

static const int pins[SERVO_COUNT] = {17, 18, 21, 47, 48};
static const float phases[4] = {0, 3.14159265f, 3.14159265f, 0};
static uint32_t nonce;
static bool initialized, calibrated, armed, pose_active, pose_direct;
static uint16_t center[SERVO_COUNT];
static int8_t direction[SERVO_COUNT];
static int16_t pose[SERVO_COUNT];
static float position[SERVO_COUNT], phase;
static uint16_t amplitude;
static int forward, turn;
static int64_t expires, last_tick;
static int16_t trajectory[TRAJECTORY_MAX_FRAMES][4];
static uint8_t trajectory_count, trajectory_index;
static bool trajectory_active;
static uint32_t trajectory_period_us, trajectory_step_us, trajectory_crc;
static uint32_t trajectory_duration_us;
static int64_t trajectory_started, trajectory_elapsed;

static uint32_t read32(const uint8_t *p)
{
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static uint32_t checksum(const uint8_t *data, size_t size)
{
    uint32_t crc = 0xffffffff;
    for (size_t i = 0; i < size; i++) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1)));
    }
    return ~crc;
}

void dog_motion_emergency(void)
{
    armed = false;
    pose_active = false;
    pose_direct = false;
    trajectory_active = false;
    forward = turn = 0;
    if (!initialized) return;
    for (int i = 0; i < SERVO_COUNT; i++) ledc_stop(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_1 + i, 0);
}

bool dog_motion_armed(void) { return armed; }

void dog_motion_status(uint8_t status[DOG_MOTION_STATUS_SIZE])
{
    status[0] = (armed ? 1 : 0) | (pose_active ? 2 : 0);
    for (int i = 0; i < SERVO_COUNT; i++) {
        const uint16_t offset = pose_active ? (uint16_t)pose[i] : 0;
        const uint32_t duty = armed ? ledc_get_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_1 + i) : 0;
        const uint16_t pulse = (duty * PWM_PERIOD_US + PWM_MAX / 2) / PWM_MAX;
        status[1 + 2 * i] = offset & 0xff;
        status[2 + 2 * i] = offset >> 8;
        status[11 + 2 * i] = pulse & 0xff;
        status[12 + 2 * i] = pulse >> 8;
    }
}

void dog_motion_trajectory_status(uint8_t status[DOG_TRAJECTORY_STATUS_SIZE])
{
    const uint64_t elapsed = trajectory_elapsed;
    status[0] = 1; status[1] = trajectory_count;
    status[2] = trajectory_active; status[3] = trajectory_index;
    for (int i = 0; i < 4; i++) {
        status[4 + i] = trajectory_period_us >> (8 * i);
        status[16 + i] = trajectory_crc >> (8 * i);
    }
    for (int i = 0; i < 8; i++) status[8 + i] = elapsed >> (8 * i);
}

esp_err_t dog_motion_init(uint32_t boot_nonce)
{
    nonce = boot_nonce;
    const ledc_timer_config_t timer = {
        .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_TIMER_14_BIT,
        .timer_num = LEDC_TIMER_3, .freq_hz = 50, .clk_cfg = LEDC_AUTO_CLK,
    };
    esp_err_t err = ledc_timer_config(&timer);
    if (err != ESP_OK) return err;
    for (int i = 0; i < SERVO_COUNT; i++) {
        const ledc_channel_config_t channel = {
            .gpio_num = pins[i], .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = LEDC_CHANNEL_1 + i, .timer_sel = LEDC_TIMER_3,
            .duty = 0, .hpoint = 0,
        };
        err = ledc_channel_config(&channel);
        if (err != ESP_OK) {
            for (int j = 0; j < i; j++) ledc_stop(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_1 + j, 0);
            return err;
        }
    }
    initialized = true;
    return ESP_OK;
}

void dog_motion_receive(const uint8_t *data, size_t size)
{
    if (!initialized) return;
    if (size < 9 || read32(data) != nonce || read32(data + size - 4) != checksum(data, size - 4)) {
        dog_motion_emergency();
        return;
    }
    if (armed && esp_timer_get_time() >= expires) dog_motion_emergency();
    switch (data[4]) {
        case 0:
            dog_motion_emergency();
            break;
        case 1: {
            dog_motion_emergency();
            calibrated = false;
            trajectory_count = 0;
            trajectory_elapsed = 0;
            if (size != 26) break;
            const uint16_t travel = data[20] | (uint16_t)data[21] << 8;
            if (travel < 30 || travel > 1000) break;
            for (int i = 0; i < SERVO_COUNT; i++) {
                uint16_t value = data[5 + 2 * i] | (uint16_t)data[6 + 2 * i] << 8;
                int8_t sign = (int8_t)data[15 + i];
                if (value < 1200 || value > 1800 || value < 500 + travel || value + travel > 2500 ||
                    (sign != 1 && sign != -1)) return;
            }
            for (int i = 0; i < SERVO_COUNT; i++) {
                center[i] = data[5 + 2 * i] | (uint16_t)data[6 + 2 * i] << 8;
                direction[i] = (int8_t)data[15 + i];
                position[i] = center[i];
            }
            amplitude = travel;
            calibrated = true;
            break;
        }
        case 2:
            if (size != 9 || !calibrated) { dog_motion_emergency(); break; }
            phase = 0;
            pose_active = false;
            pose_direct = false;
            trajectory_active = false;
            forward = turn = 0;
            armed = true;
            last_tick = esp_timer_get_time();
            expires = last_tick + LEASE_US;
            break;
        case 3: {
            if (size != 11 || !armed) { dog_motion_emergency(); break; }
            const int f = (int8_t)data[5], t = (int8_t)data[6];
            if (f < -100 || f > 100 || t < -100 || t > 100) { dog_motion_emergency(); break; }
            pose_active = false;
            pose_direct = false;
            trajectory_active = false;
            forward = f;
            turn = t;
            expires = esp_timer_get_time() + LEASE_US;
            break;
        }
        case 4:
        case POSE_DIRECT_COMMAND: {
            if (size != 9 + 2 * SERVO_COUNT || !armed) { dog_motion_emergency(); break; }
            for (int i = 0; i < SERVO_COUNT; i++) {
                const int16_t offset = (int16_t)(data[5 + 2 * i] | (uint16_t)data[6 + 2 * i] << 8);
                if (offset < -(int)amplitude || offset > (int)amplitude) {
                    dog_motion_emergency();
                    return;
                }
                pose[i] = offset;
            }
            pose_active = true;
            pose_direct = data[4] == POSE_DIRECT_COMMAND;
            trajectory_active = false;
            expires = esp_timer_get_time() + LEASE_US;
            break;
        }
        case TRAJECTORY_UPLOAD_COMMAND: {
            if (!calibrated || trajectory_active || size < 18) { dog_motion_emergency(); break; }
            const uint32_t period = read32(data + 5), step = read32(data + 9);
            const uint8_t count = data[13];
            if (!count || count > TRAJECTORY_MAX_FRAMES || size != 18 + count * 8 ||
                step < 10000 || step > 50000 || period < 100000 || period > 5000000 ||
                (uint32_t)(count - 1) * step >= period || (uint32_t)count * step < period) {
                dog_motion_emergency(); break;
            }
            for (int frame = 0; frame < count; frame++) for (int leg = 0; leg < 4; leg++) {
                const int offset = 14 + frame * 8 + leg * 2;
                const int16_t value = (int16_t)(data[offset] | (uint16_t)data[offset + 1] << 8);
                if (value < -(int)amplitude || value > (int)amplitude) { dog_motion_emergency(); return; }
            }
            for (int frame = 0; frame < count; frame++) for (int leg = 0; leg < 4; leg++) {
                const int offset = 14 + frame * 8 + leg * 2;
                trajectory[frame][leg] = (int16_t)(data[offset] | (uint16_t)data[offset + 1] << 8);
            }
            trajectory_count = count; trajectory_period_us = period; trajectory_step_us = step;
            trajectory_index = 0; trajectory_elapsed = 0;
            trajectory_crc = checksum(data + 5, size - 9);
            if (armed) expires = esp_timer_get_time() + LEASE_US;
            break;
        }
        case TRAJECTORY_START_COMMAND:
            if ((size != 9 && size != 13) || !armed || !trajectory_count) { dog_motion_emergency(); break; }
            trajectory_duration_us = size == 13 ? read32(data + 5) : 0;
            if (trajectory_duration_us && (trajectory_duration_us < trajectory_period_us || trajectory_duration_us > 30000000)) {
                dog_motion_emergency(); break;
            }
            trajectory_started = esp_timer_get_time(); trajectory_elapsed = 0; trajectory_index = 0;
            trajectory_active = true; pose_active = true; pose_direct = true;
            expires = trajectory_started + LEASE_US;
            break;
        case TRAJECTORY_LEASE_COMMAND:
            if (size != 9 || !armed || !trajectory_count) { dog_motion_emergency(); break; }
            expires = esp_timer_get_time() + LEASE_US;
            break;
        case TRAJECTORY_HOLD_COMMAND:
            if (size != 9 || !armed) { dog_motion_emergency(); break; }
            trajectory_active = false;
            expires = esp_timer_get_time() + LEASE_US;
            break;
        default:
            dog_motion_emergency();
            break;
    }
}

void dog_motion_tick(int64_t now)
{
    if (!armed) return;
    if (now >= expires) { dog_motion_emergency(); return; }
    const int64_t elapsed = now - last_tick;
    if (elapsed < (trajectory_active ? 1000 : 15000)) return;
    last_tick = now;
    if (trajectory_active) {
        trajectory_elapsed = now - trajectory_started;
        // Keep the original global control ticks: at the period boundary the last
        // target remains held until the next 20ms update, rather than looping 25 ticks.
        const bool finished = trajectory_duration_us && trajectory_elapsed >= trajectory_duration_us;
        const uint64_t elapsed_for_sample = finished ? trajectory_duration_us - 1 : (uint64_t)trajectory_elapsed;
        const uint64_t sampled = elapsed_for_sample / trajectory_step_us * trajectory_step_us;
        trajectory_index = (sampled % trajectory_period_us) / trajectory_step_us;
        for (int i = 0; i < 4; i++) pose[i] = trajectory[trajectory_index][i];
        pose[4] = 0;
        if (finished) { trajectory_active = false; trajectory_elapsed = trajectory_duration_us; }
    }
    const float dt = fminf(elapsed / 1000000.0f, 0.1f);
    phase = fmodf(phase + dt * 6.2831853f / 0.9f, 6.2831853f);
    for (int i = 0; i < SERVO_COUNT; i++) {
        float speed = i == 4 ? (forward || turn ? 0.5f : 0) : (forward + (i % 2 == 0 ? turn : -turn)) / 100.0f;
        speed = fmaxf(-1, fminf(1, speed));
        float offset = pose_active ? pose[i] : amplitude * speed * sinf(phase + (i < 4 ? phases[i] : 0));
        float target = center[i] + direction[i] * offset;
        float change = fmaxf(-500 * dt, fminf(500 * dt, target - position[i]));
        position[i] = fmaxf(500, fminf(2500, pose_active && pose_direct ? target : position[i] + change));
        uint32_t duty = (uint32_t)(position[i] * PWM_MAX / PWM_PERIOD_US);
        if (ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_1 + i, duty) != ESP_OK ||
            ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_1 + i) != ESP_OK) {
            dog_motion_emergency();
            return;
        }
    }
}
