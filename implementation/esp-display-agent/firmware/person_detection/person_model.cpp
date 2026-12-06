#include "person_model.h"

#include <algorithm>
#include <climits>
#include <cstdlib>

#include "esp_heap_caps.h"
#include "esp_jpeg_dec.h"
#include "esp_timer.h"
#include "pedestrian_detect.hpp"

void person_model_detect_jpeg(uint8_t *data, size_t size, person_result_t *result)
{
    result->status = PERSON_JPEG_DECODE;
    result->error = ESP_ERR_INVALID_SIZE;
    if (size > INT_MAX) return;

    jpeg_dec_config_t config = DEFAULT_JPEG_DEC_CONFIG();
    config.output_type = JPEG_PIXEL_FORMAT_RGB565_LE;
    jpeg_dec_handle_t decoder = nullptr;
    jpeg_error_t error = jpeg_dec_open(&config, &decoder);
    if (error != JPEG_ERR_OK) {
        result->error = error;
        return;
    }

    jpeg_dec_io_t io = {};
    jpeg_dec_header_info_t header = {};
    io.inbuf = data;
    io.inbuf_len = static_cast<int>(size);
    error = jpeg_dec_parse_header(decoder, &io, &header);
    if (error != JPEG_ERR_OK || header.width != result->width || header.height != result->height) {
        result->error = error != JPEG_ERR_OK ? static_cast<int32_t>(error) : ESP_ERR_INVALID_SIZE;
        jpeg_dec_close(decoder);
        return;
    }

    int decoded_size = 0;
    error = jpeg_dec_get_outbuf_len(decoder, &decoded_size);
    const size_t expected_size = static_cast<size_t>(result->width) * result->height * 2;
    if (error != JPEG_ERR_OK || decoded_size <= 0 ||
        static_cast<size_t>(decoded_size) != expected_size) {
        result->error = error != JPEG_ERR_OK ? static_cast<int32_t>(error) : ESP_ERR_INVALID_SIZE;
        jpeg_dec_close(decoder);
        return;
    }
    io.outbuf = static_cast<uint8_t *>(heap_caps_aligned_alloc(
        16, decoded_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!io.outbuf) {
        result->status = PERSON_MEMORY;
        result->error = ESP_ERR_NO_MEM;
        jpeg_dec_close(decoder);
        return;
    }

    error = jpeg_dec_process(decoder, &io);
    jpeg_dec_close(decoder);
    if (error != JPEG_ERR_OK) {
        result->error = error;
        free(io.outbuf);
        return;
    }

    // Keep the model resident and initialize it only on a successful camera capture.
    static PedestrianDetect detector;
    const dl::image::img_t image = {
        .data = io.outbuf, .width = result->width, .height = result->height,
        .pix_type = dl::image::DL_IMAGE_PIX_TYPE_RGB565LE,
    };
    const int64_t started = esp_timer_get_time();
    const auto &detections = detector.run(image);
    result->inference_ms = (esp_timer_get_time() - started + 500) / 1000;
    for (const auto &detection : detections) {
        if (detection.box.size() < 4 || !(detection.score >= 0.0f && detection.score <= 1.0f)) continue;
        const int right_edge = result->width - 1;
        const int bottom_edge = result->height - 1;
        const int left = std::clamp(detection.box[0], 0, right_edge);
        const int top = std::clamp(detection.box[1], 0, bottom_edge);
        const int right = std::clamp(detection.box[2], 0, right_edge);
        const int bottom = std::clamp(detection.box[3], 0, bottom_edge);
        if (left >= right || top >= bottom) continue;

        result->boxes[result->count++] = {
            static_cast<uint16_t>(left), static_cast<uint16_t>(top),
            static_cast<uint16_t>(right), static_cast<uint16_t>(bottom),
            static_cast<uint16_t>(detection.score * 1000.0f + 0.5f),
        };
        if (result->count == PERSON_MAX_BOXES) break;
    }
    free(io.outbuf);
    result->status = PERSON_OK;
    result->error = ESP_OK;
}
