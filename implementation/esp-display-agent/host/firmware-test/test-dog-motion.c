#include <assert.h>
#include <stdio.h>
#include "../../firmware/dog_motion.c"

static int64_t mock_time = 100000;
static uint32_t duties[8];
int64_t esp_timer_get_time(void) { return mock_time; }
esp_err_t ledc_timer_config(const ledc_timer_config_t *config) { return ESP_OK; }
esp_err_t ledc_channel_config(const ledc_channel_config_t *config) { duties[config->channel] = config->duty; return ESP_OK; }
esp_err_t ledc_stop(int mode, int channel, int idle) { duties[channel] = 0; return ESP_OK; }
uint32_t ledc_get_duty(int mode, int channel) { return duties[channel]; }
esp_err_t ledc_set_duty(int mode, int channel, uint32_t duty) { duties[channel] = duty; return ESP_OK; }
esp_err_t ledc_update_duty(int mode, int channel) { return ESP_OK; }

static void put32(uint8_t *p, uint32_t value) {
    for (int i = 0; i < 4; i++) p[i] = value >> (8 * i);
}
static void command(uint8_t op, const uint8_t *params, size_t count) {
    uint8_t packet[600] = {0};
    put32(packet, 42); packet[4] = op;
    if (count) memcpy(packet + 5, params, count);
    put32(packet + 5 + count, checksum(packet, 5 + count));
    dog_motion_receive(packet, 9 + count);
}
static void configure(void) {
    uint8_t params[17] = {0};
    for (int i = 0; i < 5; i++) { params[2 * i] = 1500 & 255; params[2 * i + 1] = 1500 >> 8; params[10 + i] = 1; }
    params[15] = 360 & 255; params[16] = 360 >> 8;
    command(1, params, sizeof(params)); command(2, NULL, 0);
    assert(dog_motion_armed());
}
static void send_pose(uint8_t op, int offset) {
    uint8_t params[10] = {0};
    for (int i = 0; i < 4; i++) { params[2 * i] = offset & 255; params[2 * i + 1] = ((uint16_t)offset) >> 8; }
    command(op, params, sizeof(params));
}
static void advance(int64_t us) { mock_time += us; dog_motion_tick(mock_time); }
static void assert_off(void) {
    assert(!dog_motion_armed());
    for (int i = 1; i <= 5; i++) assert(duties[i] == 0);
}
int main(void) {
    assert(dog_motion_init(42) == ESP_OK); assert_off();
    configure(); send_pose(4, 300); advance(20000);
    assert(position[0] == 1510); // Legacy calibration retains its explicit ramp.
    send_pose(5, 300); advance(20000);
    assert(position[0] == 1800 && position[4] == 1500);
    send_pose(5, -300); advance(20000); assert(position[0] == 1200);
    send_pose(4, 300); advance(20000); assert(position[0] == 1210);
    send_pose(5, 361); assert_off(); // Configured travel is still enforced.
    configure(); send_pose(5, 300); advance(20000);
    advance(350000); assert_off(); // No heartbeat: turn PWM off.
    configure(); send_pose(5, 200); advance(20000);
    dog_motion_emergency(); assert_off();
    configure(); send_pose(5, 200); advance(20000);
    command(0, NULL, 0); assert_off();
    configure(); send_pose(5, 100); advance(20000);
    uint8_t corrupt[9] = {0}; dog_motion_receive(corrupt, sizeof(corrupt)); assert_off();
    configure(); send_pose(4, 300); advance(20000); assert(position[0] == 1510);
    command(0, NULL, 0); assert_off();
    // Load the table with outputs disabled; no ARM or movement is needed to deploy.
    uint8_t table[209] = {0};
    put32(table, 490194); put32(table + 4, 20000); table[8] = 25;
    for (int frame = 0; frame < 25; frame++) for (int leg = 0; leg < 4; leg++) {
        const int offset = 9 + frame * 8 + leg * 2, value = frame * 10 + leg;
        table[offset] = value & 255; table[offset + 1] = value >> 8;
    }
    command(6, table, sizeof(table)); assert_off();
    uint8_t table_status[DOG_TRAJECTORY_STATUS_SIZE];
    dog_motion_trajectory_status(table_status);
    assert(table_status[0] == 1 && table_status[1] == 25 && table_status[2] == 0);
    assert(read32(table_status + 16) == checksum(table, sizeof(table)));
    command(2, NULL, 0); command(7, NULL, 0);
    advance(1000); assert(trajectory_index == 0 && pose[0] == 0 && pose[4] == 0);
    advance(19000); assert(trajectory_index == 1 && position[0] == 1510);
    advance(200000); command(8, NULL, 0);
    advance(260000); assert(trajectory_index == 24 && position[0] == 1740);
    advance(10194); assert(trajectory_index == 24); // Hold through the fractional boundary.
    advance(9806); assert(trajectory_index == 0); // First next update is at 500ms.
    command(8, NULL, 0); advance(100000); assert(trajectory_index == 5);
    command(9, NULL, 0); assert(!trajectory_active);
    advance(20000); assert(position[0] == 1550);
    command(0, NULL, 0); assert_off();
    configure(); command(6, table, sizeof(table));
    uint8_t duration[4]; put32(duration, 490194); command(7, duration, sizeof(duration));
    for (int i = 0; i < 9; i++) { advance(50000); command(8, NULL, 0); }
    advance(40194); assert(!trajectory_active && trajectory_index == 24 && pose[0] == 240);
    command(8, NULL, 0); advance(20000); assert(position[0] == 1740);
    advance(350000); assert_off();
    configure(); table[9] = 361 & 255; table[10] = 361 >> 8;
    command(6, table, sizeof(table)); assert_off();
    configure(); table[8] = 24; command(6, table, sizeof(table)); assert_off();
    puts("PASS direct target, legacy ramps, travel bounds, lease, emergency, STOP, CRC/nonce rejection");
    puts("PASS unarmed table deployment, table CRC, 490194us phase, 50Hz hold, finite cycle, pause, trajectory lease and invalid upload rejection");
}
