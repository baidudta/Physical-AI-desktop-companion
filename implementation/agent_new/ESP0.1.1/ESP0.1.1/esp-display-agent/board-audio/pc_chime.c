#include "pc_chime.h"

#include <stddef.h>

#include "audio_hub.h"
#include "audio_mixer.h"
#include "esp_board_manager.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#define CHIME_SAMPLE_RATE 16000
#define CHIME_BLOCK_FRAMES 128

extern const int16_t pc_chime_pcm_start[];
extern const int16_t pc_chime_pcm_end[];

static QueueHandle_t results;
static TaskHandle_t player_task;
static bool playing;

static uint8_t feed_chime(audio_mixer_track_handle_t track)
{
    uint32_t rate;
    uint8_t channels, bits;
    if (audio_mixer_track_info(track, &rate, &channels, &bits) != ESP_OK ||
        !rate || (channels != 1 && channels != 2) || bits != 16) {
        return CHIME_FAILED;
    }

    size_t samples = ((uintptr_t)pc_chime_pcm_end - (uintptr_t)pc_chime_pcm_start) / sizeof(int16_t);
    uint32_t phase = 0;
    int16_t block[CHIME_BLOCK_FRAMES * 2];
    for (size_t position = 0; position < samples;) {
        size_t used = 0;
        for (size_t frame = 0; frame < CHIME_BLOCK_FRAMES && position < samples; frame++) {
            int16_t sample = pc_chime_pcm_start[position];
            block[used++] = sample;
            if (channels == 2) block[used++] = sample;
            phase += CHIME_SAMPLE_RATE;
            position += phase / rate;
            phase %= rate;
        }
        size_t bytes = used * sizeof(block[0]);
        if (audio_mixer_track_write(track, block, bytes) != bytes) return CHIME_FAILED;
    }
    return audio_mixer_track_flush(track) == ESP_OK ? CHIME_PLAYED : CHIME_FAILED;
}

static uint8_t play_chime(void)
{
    audio_mixer_handle_t mixer = NULL;
    bool temporary_mixer = audio_hub_get_mixer(&mixer) != ESP_OK;
    if (temporary_mixer) {
        // The shared hub can fail to start if the board has a speaker but no capture device.
        void *output = NULL;
        if (esp_board_manager_get_device_handle("audio_dac", &output) != ESP_OK || output == NULL) {
            if (esp_board_manager_init_device_by_name("audio_dac") != ESP_OK) return CHIME_NO_USB_AUDIO;
        }
        const audio_mixer_config_t config = {
            .sample_rate = CHIME_SAMPLE_RATE, .channels = 1, .bits = 16,
            .frame_ms = 20, .system_full_gain = 1.0f, .output_volume = 55,
        };
        if (audio_mixer_start(&config, &mixer) != ESP_OK) return CHIME_NO_USB_AUDIO;
    }
    audio_mixer_track_handle_t track;
    uint8_t status = CHIME_FAILED;
    if (audio_mixer_open_track(mixer, AUDIO_MIXER_TRACK_SYSTEM, "pc_completion_chime", &track) == ESP_OK) {
        status = feed_chime(track);
        audio_mixer_close_track(track);
    }
    if (temporary_mixer) audio_mixer_stop(mixer);
    return status;
}

static void chime_worker(void *arg)
{
    (void)arg;
    for (;;) {
        pc_chime_result_t result;
        xTaskNotifyWait(0, 0, &result.id, portMAX_DELAY);
        result.status = play_chime();
        xQueueSend(results, &result, portMAX_DELAY);
    }
}

bool pc_chime_start(void)
{
    results = xQueueCreate(1, sizeof(pc_chime_result_t));
    if (results == NULL) return false;
    if (xTaskCreate(chime_worker, "pc_chime", 4096, NULL, 4, &player_task) == pdPASS) return true;
    vQueueDelete(results);
    results = NULL;
    return false;
}

bool pc_chime_request(uint32_t id)
{
    if (player_task == NULL || playing || xTaskNotify(player_task, id, eSetValueWithoutOverwrite) != pdPASS) return false;
    playing = true;
    return true;
}

bool pc_chime_poll(pc_chime_result_t *result)
{
    if (results == NULL || xQueueReceive(results, result, 0) != pdTRUE) return false;
    playing = false;
    return true;
}
