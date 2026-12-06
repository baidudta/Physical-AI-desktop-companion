#include "pc_companion.h"
#include "pc_camera_probe.h"
#include "pc_chime.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "display_service.h"
#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "driver/uart.h"
#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define WIDTH 320
#define HEIGHT 240
#define PIXELS (WIDTH * HEIGHT)
#define MAX_PAYLOAD 60000
#define PORT UART_NUM_0
#define SAMPLE_RATE 16000
#define BUTTON GPIO_NUM_13
#define BACKLIGHT GPIO_NUM_16
#define MIC_SCK GPIO_NUM_10
#define MIC_WS GPIO_NUM_11
#define MIC_SD GPIO_NUM_12

enum {
    FRAME = 1, RECORD = 2, STOP = 3, HEARTBEAT = 5, PLAY_CHIME = 7, CHECK_CAMERA = 8,
    READY = 16, BUTTON_ACTION = 17, PCM = 18, RECORDING_ENDED = 19, RECORDING_ERROR = 20,
    CHIME_RESULT = 22, CAMERA_RESULT = 23,
};

#define CHIME_CAPABILITY 0x10
#define CAMERA_PROBE_CAPABILITY 0x20

static const char *TAG = "pc_companion";
static display_service_session_handle_t session;
static lv_obj_t *canvas, *waiting;
static uint16_t *pixels;
static uint8_t *payload;
static uint8_t frame_id[4];
static uint8_t recording_id[4];
static int64_t last_host;
static i2s_chan_handle_t mic;
static int64_t recording_end;
static bool displaying;
static bool chime_ready;
static bool camera_probe_ready;

static void send_packet(uint8_t kind, const void *data, uint16_t size)
{
    const uint8_t header[] = { 0xa7, 0x4d, kind, size & 0xff, size >> 8 };
    uart_write_bytes(PORT, header, sizeof(header));
    if (size) uart_write_bytes(PORT, data, size);
}

static void send_chime_result(uint32_t id, uint8_t status)
{
    const uint8_t reply[] = { id, id >> 8, id >> 16, id >> 24, status };
    send_packet(CHIME_RESULT, reply, sizeof(reply));
}

static uint32_t read_u32(const uint8_t *data)
{
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8) | ((uint32_t)data[2] << 16) | ((uint32_t)data[3] << 24);
}

static void write_u32(uint8_t *out, uint32_t value)
{
    for (size_t i = 0; i < 4; i++) out[i] = value >> (8 * i);
}

static void send_camera_result(const pc_camera_result_t *result)
{
    uint8_t reply[21];
    write_u32(reply, result->id);
    reply[4] = result->status;
    reply[5] = result->width;
    reply[6] = result->width >> 8;
    reply[7] = result->height;
    reply[8] = result->height >> 8;
    write_u32(reply + 9, result->format);
    write_u32(reply + 13, result->bytes);
    write_u32(reply + 17, result->error);
    send_packet(CAMERA_RESULT, reply, sizeof(reply));
}

static esp_err_t mount_view(void)
{
    const display_service_session_config_t config = {
        .owner_name = "pc_companion",
        .mode = DISPLAY_SERVICE_MODE_EXCLUSIVE_LVGL,
    };
    ESP_RETURN_ON_ERROR(display_service_open(&config, &session), TAG, "Cannot open display");
    ESP_RETURN_ON_ERROR(display_service_lock(), TAG, "Cannot lock display");
    lv_display_t *display = display_service_session_display(session);
    if (lv_display_get_horizontal_resolution(display) != WIDTH ||
        lv_display_get_vertical_resolution(display) != HEIGHT) {
        display_service_unlock();
        return ESP_ERR_INVALID_SIZE;
    }
    lv_obj_t *screen = lv_obj_create(NULL);
    lv_obj_set_style_bg_color(screen, lv_color_hex(0x0d1724), 0);
    lv_obj_remove_flag(screen, LV_OBJ_FLAG_SCROLLABLE);
    canvas = lv_canvas_create(screen);
    lv_canvas_set_buffer(canvas, pixels, WIDTH, HEIGHT, LV_COLOR_FORMAT_RGB565);
    lv_obj_add_flag(canvas, LV_OBJ_FLAG_HIDDEN);
    waiting = lv_label_create(screen);
    lv_obj_set_style_text_color(waiting, lv_color_hex(0xebf4fe), 0);
    lv_label_set_text(waiting, "ESP-Claw\nWaiting for PC");
    lv_obj_set_style_text_align(waiting, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_center(waiting);
    esp_err_t ret = display_service_session_load_screen_locked(session, screen);
    display_service_unlock();
    return ret;
}

static bool show_frame(const uint8_t *data, size_t size)
{
    if (size < 7 || (size - 4) % 3) return false;
    size_t pixel_count = 0;
    for (size_t i = 4; i < size; i += 3) {
        if (!data[i]) return false;
        pixel_count += data[i];
    }
    if (pixel_count != PIXELS || display_service_lock() != ESP_OK) return false;
    uint16_t *out = pixels;
    for (size_t i = 4; i < size; i += 3) {
        uint16_t color = data[i + 1] | (data[i + 2] << 8);
        for (unsigned remaining = data[i]; remaining; remaining--) *out++ = color;
    }
    memcpy(frame_id, data, sizeof(frame_id));
    lv_obj_remove_flag(canvas, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_flag(waiting, LV_OBJ_FLAG_HIDDEN);
    lv_obj_invalidate(canvas);
    display_service_unlock();
    displaying = true;
    return true;
}

static esp_err_t setup_mic(void)
{
    i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1, I2S_ROLE_MASTER);
    i2s_std_config_t config = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED, .bclk = MIC_SCK, .ws = MIC_WS,
            .dout = I2S_GPIO_UNUSED, .din = MIC_SD,
        },
    };
    esp_err_t ret = i2s_new_channel(&channel, NULL, &mic);
    if (ret != ESP_OK) return ret;
    ret = i2s_channel_init_std_mode(mic, &config);
    if (ret != ESP_OK) {
        i2s_del_channel(mic);
        mic = NULL;
    }
    return ret;
}

static void stop_mic(uint8_t event)
{
    if (!recording_end) return;
    recording_end = 0;
    i2s_channel_disable(mic);
    if (event) send_packet(event, recording_id, sizeof(recording_id));
}

static void cycle_mic(int64_t now)
{
    if (!recording_end) return;
    if (now >= recording_end) { stop_mic(RECORDING_ENDED); return; }
    int32_t samples[160 * 2];
    struct {
        uint8_t id[4];
        int16_t mono[160];
    } packet;
    size_t bytes = 0;
    esp_err_t ret = i2s_channel_read(mic, samples, sizeof(samples), &bytes, 10);
    if (ret != ESP_OK && ret != ESP_ERR_TIMEOUT) { stop_mic(RECORDING_ERROR); return; }
    size_t frames = bytes / (2 * sizeof(*samples));
    for (size_t i = 0; i < frames; i++) {
        // The left 24-bit sample is aligned to the MSB. Boost by 12 dB and saturate.
        int32_t value = samples[2 * i] / (1 << 14);
        packet.mono[i] = value > INT16_MAX ? INT16_MAX : value < INT16_MIN ? INT16_MIN : (int16_t)value;
    }
    if (frames) {
        memcpy(packet.id, recording_id, sizeof(packet.id));
        send_packet(PCM, &packet, sizeof(packet.id) + frames * sizeof(*packet.mono));
    }
}

static void on_packet(uint8_t kind, size_t size)
{
    if (kind == PLAY_CHIME && size == 4 && chime_ready) {
        uint32_t id = read_u32(payload);
        if (!pc_chime_request(id)) send_chime_result(id, CHIME_BUSY);
        return;
    }
    if (kind == CHECK_CAMERA && size == 4 && camera_probe_ready) {
        uint32_t id = read_u32(payload);
        if (!pc_camera_probe_request(id)) {
            const pc_camera_result_t busy = { .id = id, .status = CAMERA_PROBE_BUSY };
            send_camera_result(&busy);
        }
        return;
    }
    int64_t now = esp_timer_get_time();
    if (kind == FRAME && show_frame(payload, size)) last_host = now;
    if (kind == HEARTBEAT && !size && displaying) last_host = now;
    if (kind == STOP && size == sizeof(recording_id) && !memcmp(payload, recording_id, size)) {
        stop_mic(RECORDING_ENDED);
    }
    if (kind == RECORD && size == sizeof(frame_id) && displaying && !memcmp(payload, frame_id, size) && !recording_end) {
        memcpy(recording_id, payload, sizeof(recording_id));
        if (mic && i2s_channel_enable(mic) == ESP_OK) recording_end = now + 9900000;
        else send_packet(RECORDING_ERROR, recording_id, sizeof(recording_id));
    }
}

static void consume(uint8_t byte, int64_t now)
{
    static int64_t last_rx;
    static uint16_t length, offset;
    static uint8_t phase, kind;
    if (now - last_rx > 250000) phase = 0;
    last_rx = now;
    switch (phase) {
        case 0: phase = byte == 0xa7 ? 1 : 0; break;
        case 1: phase = byte == 0x4d ? 2 : byte == 0xa7 ? 1 : 0; break;
        case 2: kind = byte; phase = 3; break;
        case 3: length = byte; phase = 4; break;
        case 4:
            length |= (uint16_t)byte << 8;
            offset = 0;
            phase = length && length <= MAX_PAYLOAD ? 5 : 0;
            if (!length) on_packet(kind, 0);
            break;
        case 5:
            payload[offset++] = byte;
            if (offset == length) { phase = 0; on_packet(kind, length); }
            break;
    }
}

static void cycle_button(int64_t now)
{
    static bool raw, stable, press_valid;
    static int64_t edge, pressed;
    static uint8_t pressed_frame[4];
    bool level = gpio_get_level(BUTTON) == 0;
    if (level != raw) { raw = level; edge = now; }
    if (stable == raw || now - edge < 25000) return;
    stable = raw;
    if (stable) {
        pressed = now;
        press_valid = displaying;
        memcpy(pressed_frame, frame_id, sizeof(pressed_frame));
    } else if (press_valid && displaying && !memcmp(pressed_frame, frame_id, sizeof(frame_id))) {
        uint8_t action[5];
        memcpy(action, pressed_frame, sizeof(pressed_frame));
        action[4] = now - pressed >= 800000 ? 2 : 1;
        send_packet(BUTTON_ACTION, action, sizeof(action));
    }
}

static void companion_task(void *arg)
{
    (void)arg;
    int64_t next_hello = 0;
    uint8_t bytes[1024];
    for (;;) {
        int count = uart_read_bytes(PORT, bytes, sizeof(bytes), pdMS_TO_TICKS(10));
        int64_t now = esp_timer_get_time();
        for (int i = 0; i < count; i++) consume(bytes[i], now);
        if (now >= next_hello) {
            const uint8_t ready[] = { 1, (mic ? 1 : 0) | (displaying ? 2 : 0) |
                (chime_ready ? CHIME_CAPABILITY : 0) | (camera_probe_ready ? CAMERA_PROBE_CAPABILITY : 0) };
            send_packet(READY, ready, sizeof(ready));
            next_hello = now + 1000000;
        }
        if (displaying && now - last_host > 5000000 && display_service_lock() == ESP_OK) {
            lv_obj_add_flag(canvas, LV_OBJ_FLAG_HIDDEN);
            lv_obj_remove_flag(waiting, LV_OBJ_FLAG_HIDDEN);
            display_service_unlock();
            stop_mic(0);
            displaying = false;
        }
        cycle_button(now);
        cycle_mic(now);
        pc_chime_result_t result;
        if (pc_chime_poll(&result)) send_chime_result(result.id, result.status);
        pc_camera_result_t camera_result;
        if (pc_camera_probe_poll(&camera_result)) send_camera_result(&camera_result);
    }
}

esp_err_t pc_companion_start(claw_hw_registry_handle_t registry)
{
    pixels = heap_caps_calloc(PIXELS, sizeof(*pixels), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    payload = heap_caps_malloc(MAX_PAYLOAD, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    ESP_RETURN_ON_FALSE(pixels && payload, ESP_ERR_NO_MEM, TAG, "Need PSRAM for display");
    ESP_RETURN_ON_ERROR(mount_view(), TAG, "Expected landscape panel at 320 by 240");
    ESP_RETURN_ON_ERROR(gpio_set_direction(BACKLIGHT, GPIO_MODE_OUTPUT), TAG, "Cannot configure backlight");
    ESP_RETURN_ON_ERROR(gpio_set_level(BACKLIGHT, 1), TAG, "Cannot enable backlight");
    const gpio_config_t button = { .pin_bit_mask = 1ULL << BUTTON, .mode = GPIO_MODE_INPUT, .pull_up_en = GPIO_PULLUP_ENABLE };
    ESP_RETURN_ON_ERROR(gpio_config(&button), TAG, "Cannot configure button");
    if (setup_mic() != ESP_OK) ESP_LOGW(TAG, "Board microphone disabled");
    chime_ready = pc_chime_start();
    camera_probe_ready = pc_camera_probe_start(registry);
    const uart_config_t serial = {
        .baud_rate = 921600, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT,
    };
    ESP_RETURN_ON_ERROR(uart_param_config(PORT, &serial), TAG, "Cannot configure UART bridge");
    ESP_RETURN_ON_ERROR(uart_set_pin(PORT, GPIO_NUM_43, GPIO_NUM_44, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE),
                        TAG, "Cannot set UART pins");
    ESP_RETURN_ON_ERROR(uart_driver_install(PORT, 4096, 4096, 0, NULL, 0), TAG, "Cannot start UART bridge");
    return xTaskCreate(companion_task, "pc_companion", 8192, NULL, 5, NULL) == pdPASS ? ESP_OK : ESP_ERR_NO_MEM;
}
