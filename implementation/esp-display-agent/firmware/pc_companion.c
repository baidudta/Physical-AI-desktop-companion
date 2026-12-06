#include "pc_companion.h"
#include "dog_motion.h"
#include "pc_chime.h"
#ifdef PC_PERSON_DETECTION
#include "person_detection.h"
#endif

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "display_service.h"
#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "driver/uart.h"
#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "esp_random.h"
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
    FRAME = 1, RECORD = 2, STOP = 3, HEARTBEAT = 5, DOG = 6, DOG_STATUS_REQUEST = 7,
    READY = 16, BUTTON_ACTION = 17, PCM = 18, RECORDING_ENDED = 19, RECORDING_ERROR = 20, DOG_STATUS = 22,
    DOG_TRAJECTORY_REQUEST = 8, DOG_TRAJECTORY_STATUS = 23,
    PERSON_REQUEST = 9, PHOTO_REQUEST = 10, PERSON_RESULT = 24, PERSON_AVAILABLE = 25,
    PHOTO_AVAILABLE = 26, PHOTO_CHUNK = 27,
    PLAY_CHIME = 11, CHIME_AVAILABLE = 28, CHIME_RESULT = 29,
    SPEECH_BEGIN = 12, SPEECH_CHUNK = 13, SPEECH_END = 14, SPEECH_AVAILABLE = 30, SPEECH_RESULT = 31,
};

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
static uint32_t boot_nonce;
static bool motor_ready;
static bool chime_ready;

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

#ifdef PC_PERSON_DETECTION
static person_result_t photo;
static uint32_t photo_offset;

static void put_u16(uint8_t *destination, uint16_t value)
{
    destination[0] = value;
    destination[1] = value >> 8;
}

static void put_u32(uint8_t *destination, uint32_t value)
{
    put_u16(destination, value);
    put_u16(destination + 2, value >> 16);
}

static void send_person_result(const person_result_t *result)
{
    enum { HEADER_SIZE = 18, BOX_SIZE = 10 };
    uint8_t message[HEADER_SIZE + PERSON_MAX_BOXES * BOX_SIZE];
    const uint8_t count = result->status == PERSON_OK ? result->count : 0;
    put_u32(message, result->id);
    message[4] = result->status;
    put_u32(message + 5, result->error);
    put_u16(message + 9, result->width);
    put_u16(message + 11, result->height);
    put_u32(message + 13, result->inference_ms);
    message[17] = count;
    for (uint8_t i = 0; i < count; i++) {
        const person_box_t *box = &result->boxes[i];
        uint8_t *item = message + HEADER_SIZE + i * BOX_SIZE;
        put_u16(item, box->left);
        put_u16(item + 2, box->top);
        put_u16(item + 4, box->right);
        put_u16(item + 6, box->bottom);
        put_u16(item + 8, box->score_permille);
    }
    send_packet(PERSON_RESULT, message, HEADER_SIZE + count * BOX_SIZE);
}

static void send_photo_chunk(void)
{
    enum { HEADER_SIZE = 12, CHUNK_BYTES = 768 };
    if (!photo.jpeg) return;
    uint8_t message[HEADER_SIZE + CHUNK_BYTES];
    const uint32_t remaining = photo.jpeg_bytes - photo_offset;
    const uint32_t count = remaining < CHUNK_BYTES ? remaining : CHUNK_BYTES;
    put_u32(message, photo.id);
    put_u32(message + 4, photo_offset);
    put_u32(message + 8, photo.jpeg_bytes);
    memcpy(message + HEADER_SIZE, photo.jpeg + photo_offset, count);
    send_packet(PHOTO_CHUNK, message, HEADER_SIZE + count);
    photo_offset += count;
    if (photo_offset == photo.jpeg_bytes) {
        free(photo.jpeg);
        photo.jpeg = NULL;
    }
}
#endif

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
    int64_t now = esp_timer_get_time();
    if (chime_ready && size >= 4 && (kind == SPEECH_BEGIN || kind == SPEECH_CHUNK || kind == SPEECH_END)) {
        const uint32_t id = (uint32_t)payload[0] | (uint32_t)payload[1] << 8 |
                            (uint32_t)payload[2] << 16 | (uint32_t)payload[3] << 24;
        bool ok = false;
        if (kind == SPEECH_END && size == 4) ok = pc_speech_end(id);
        if (size >= 8) {
            const uint32_t value = (uint32_t)payload[4] | (uint32_t)payload[5] << 8 |
                                   (uint32_t)payload[6] << 16 | (uint32_t)payload[7] << 24;
            if (kind == SPEECH_BEGIN && size == 8) ok = pc_speech_begin(id, value);
            if (kind == SPEECH_CHUNK && size > 8) ok = pc_speech_chunk(id, value, payload + 8, size - 8);
        }
        if (!ok || kind != SPEECH_END) {
            const uint8_t reply[] = { id, id >> 8, id >> 16, id >> 24, ok ? 10 : CHIME_FAILED };
            send_packet(SPEECH_RESULT, reply, sizeof(reply));
        }
    }
    if (kind == PLAY_CHIME && size == 4 && chime_ready) {
        const uint32_t id = (uint32_t)payload[0] | (uint32_t)payload[1] << 8 |
                            (uint32_t)payload[2] << 16 | (uint32_t)payload[3] << 24;
        if (!pc_chime_request(id)) send_chime_result(id, CHIME_BUSY);
    }
    if (kind == DOG) {
        if (gpio_get_level(BUTTON) == 0) dog_motion_emergency();
        else dog_motion_receive(payload, size);
    }
    if (kind == DOG_STATUS_REQUEST && !size && motor_ready) {
        uint8_t status[DOG_MOTION_STATUS_SIZE];
        dog_motion_status(status);
        send_packet(DOG_STATUS, status, sizeof(status));
    }
    if (kind == DOG_TRAJECTORY_REQUEST && !size && motor_ready) {
        uint8_t status[DOG_TRAJECTORY_STATUS_SIZE];
        dog_motion_trajectory_status(status);
        send_packet(DOG_TRAJECTORY_STATUS, status, sizeof(status));
    }
#ifdef PC_PERSON_DETECTION
    if ((kind == PERSON_REQUEST || kind == PHOTO_REQUEST) && size == 4 && person_detection_available()) {
        const uint32_t id = (uint32_t)payload[0] | (uint32_t)payload[1] << 8 |
                            (uint32_t)payload[2] << 16 | (uint32_t)payload[3] << 24;
        if (photo.jpeg || !person_detection_request(id, kind == PHOTO_REQUEST)) {
            const person_result_t busy = { .id = id, .status = PERSON_BUSY };
            send_person_result(&busy);
        }
    }
#endif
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
        dog_motion_emergency();
        send_packet(21, NULL, 0);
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
            const uint8_t ready[] = { 2, (mic ? 1 : 0) | (displaying ? 2 : 0) |
                (motor_ready ? (4 | 16 | 32 | 64 | 128) : 0) | (dog_motion_armed() ? 8 : 0),
                boot_nonce, boot_nonce >> 8, boot_nonce >> 16, boot_nonce >> 24 };
            send_packet(READY, ready, sizeof(ready));
            if (chime_ready) {
                const uint8_t version = 1;
                send_packet(CHIME_AVAILABLE, &version, sizeof(version));
                send_packet(SPEECH_AVAILABLE, &version, sizeof(version));
            }
#ifdef PC_PERSON_DETECTION
            if (person_detection_available()) {
                const uint8_t version = 1;
                send_packet(PERSON_AVAILABLE, &version, sizeof(version));
                send_packet(PHOTO_AVAILABLE, &version, sizeof(version));
            }
#endif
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
        pc_chime_result_t chime;
        if (pc_chime_poll(&chime)) {
            if (chime.speech) {
                const uint8_t reply[] = { chime.id, chime.id >> 8, chime.id >> 16, chime.id >> 24, chime.status };
                send_packet(SPEECH_RESULT, reply, sizeof(reply));
            } else send_chime_result(chime.id, chime.status);
        }
        dog_motion_tick(esp_timer_get_time());
#ifdef PC_PERSON_DETECTION
        person_result_t detection;
        if (person_detection_poll(&detection)) {
            send_person_result(&detection);
            if (detection.jpeg) {
                photo = detection;
                photo_offset = 0;
            }
        }
        send_photo_chunk();
#endif
    }
}

esp_err_t pc_companion_start(void)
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
    boot_nonce = esp_random();
    motor_ready = dog_motion_init(boot_nonce) == ESP_OK;
    chime_ready = pc_chime_start();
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
