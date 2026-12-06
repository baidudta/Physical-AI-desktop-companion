// Host-only safety tests: substitutes LEDC and clock; never opens hardware.
#include <assert.h>
#include <stdio.h>
#include "../../firmware/dog_motion.c"
static int64_t clock_us;
static int writes, stops, fail_output;
static uint32_t duty_by_channel[6];
int64_t esp_timer_get_time(void) { return clock_us; }
esp_err_t ledc_timer_config(const ledc_timer_config_t *c) { assert(c->freq_hz == 50); return ESP_OK; }
esp_err_t ledc_channel_config(const ledc_channel_config_t *c) { assert(c->duty == 0); return ESP_OK; }
esp_err_t ledc_stop(int m, int c, int idle) { assert(idle == 0); stops++; return ESP_OK; }
esp_err_t ledc_set_duty(int m, int c, uint32_t duty) {
    assert(duty >= 500 * PWM_MAX / PWM_PERIOD_US && duty <= 2500 * PWM_MAX / PWM_PERIOD_US);
    duty_by_channel[c] = duty;
    writes++; return fail_output ? -1 : ESP_OK;
}
uint32_t ledc_get_duty(int m, int c) { return duty_by_channel[c]; }
esp_err_t ledc_update_duty(int m, int c) { return ESP_OK; }
static void put32(uint8_t *p, uint32_t v) { for (int i = 0; i < 4; i++) p[i] = v >> (8 * i); }
static void send(uint8_t *p, size_t n) {
    put32(p, 0x12345678); put32(p + n - 4, checksum(p, n - 4)); dog_motion_receive(p, n);
}
static void op(uint8_t operation) { uint8_t p[9] = {0}; p[4] = operation; send(p, sizeof(p)); }
static void configure_travel(uint16_t travel) {
    uint8_t p[26] = {0}; p[4] = 1;
    for (int i = 0; i < 5; i++) { p[5 + 2 * i] = 1500 & 255; p[6 + 2 * i] = 1500 >> 8; p[15 + i] = 1; }
    p[20] = travel & 255; p[21] = travel >> 8; send(p, sizeof(p));
}
static void configure(void) { configure_travel(100); }
static void set_pose(int16_t first, int16_t second) {
    uint8_t p[19] = {0};
    p[4] = 4;
    p[5] = first & 255; p[6] = (uint16_t)first >> 8;
    p[7] = second & 255; p[8] = (uint16_t)second >> 8;
    send(p, sizeof(p));
}
int main(void) {
    assert(checksum((const uint8_t *)"123456789", 9) == 0xcbf43926);
    assert(dog_motion_init(0x12345678) == ESP_OK);
    dog_motion_tick(100000); assert(writes == 0 && !dog_motion_armed());
    op(2); assert(!dog_motion_armed()); // No calibration: cannot arm.
    configure(); op(2); assert(dog_motion_armed());
    uint8_t move[11] = {0}; move[4] = 3; move[5] = 35; send(move, sizeof(move));
    clock_us = 20000; dog_motion_tick(clock_us); assert(writes == 5);
    clock_us = 350001; dog_motion_tick(clock_us); assert(!dog_motion_armed() && stops >= 5);
    op(2); assert(dog_motion_armed());
    clock_us += 350001; send(move, sizeof(move)); assert(!dog_motion_armed()); // Late move cannot renew expired lease.
    op(2); move[5] = 127; send(move, sizeof(move)); assert(!dog_motion_armed());
    op(2); move[5] = 35; send(move, sizeof(move));
    move[0] ^= 1; dog_motion_receive(move, sizeof(move)); assert(!dog_motion_armed()); // Wrong nonce / corrupted packet.
    op(2); move[0] ^= 1; move[5] ^= 1; dog_motion_receive(move, sizeof(move)); assert(!dog_motion_armed());
    op(2); dog_motion_emergency(); assert(!dog_motion_armed());
    op(2); fail_output = 1; clock_us += 20000; dog_motion_tick(clock_us); assert(!dog_motion_armed());
    fail_output = 0;
    configure(); op(2); set_pose(90, -90);
    for (int i = 0; i < 10; i++) { clock_us += 20000; dog_motion_tick(clock_us); }
    assert(dog_motion_armed() && position[0] == 1590 && position[1] == 1410 && position[4] == 1500);
    uint8_t status[DOG_MOTION_STATUS_SIZE];
    dog_motion_status(status);
    assert(status[0] == 3 && status[1] == 90 && status[2] == 0);
    const unsigned pulse = status[11] | (unsigned)status[12] << 8;
    assert(pulse >= 1588 && pulse <= 1590);
    set_pose(101, 0); assert(!dog_motion_armed());
    op(2); set_pose(-101, 0); assert(!dog_motion_armed());
    op(2); set_pose(90, -90); clock_us += LEASE_US; dog_motion_tick(clock_us); assert(!dog_motion_armed());
    configure(); uint8_t bad[26] = {0}; bad[4] = 1; send(bad, sizeof(bad)); op(2); assert(!dog_motion_armed());
    configure_travel(1000); op(2); set_pose(1000, -1000);
    for (int i = 0; i < 110; i++) {
        if (i % 5 == 0) set_pose(1000, -1000);
        clock_us += 20000; dog_motion_tick(clock_us);
    }
    assert(dog_motion_armed() && position[0] == 2500 && position[1] == 500 && position[4] == 1500);
    dog_motion_status(status);
    assert((status[11] | (unsigned)status[12] << 8) >= 2498);
    assert((status[13] | (unsigned)status[14] << 8) <= 500);
    set_pose(1001, 0); assert(!dog_motion_armed());
    configure_travel(1001); op(2); assert(!dog_motion_armed());
    configure_travel(1000); op(2);
    set_pose(-1001, 0); assert(!dog_motion_armed());
    puts("dog_motion: boot lock, calibration, bounds, CRC, watchdog, late command, emergency and output failure passed");
}
