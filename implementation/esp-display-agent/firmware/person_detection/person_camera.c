#include "person_model.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/time.h>
#include <unistd.h>

#include "esp_video_device.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "esp_video_ioctl.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#define FRAME_BUFFERS 3
#define MAX_WIDTH 1280
#define MAX_HEIGHT 720
#define CAMERA_SETTLE_US 1500000
#define CAMERA_SETTLE_FRAMES 3
#define CAMERA_CAPTURE_LIMIT_US 8000000

static claw_hw_registry_handle_t registry;
static QueueHandle_t results;
static QueueHandle_t requests;
static TaskHandle_t worker;
// Only the UART companion task reads and writes this flag.
static bool running;

typedef struct {
    uint32_t id;
    bool return_jpeg;
} person_request_t;

static bool find_usb_camera(esp_video_capture_device_info_t *device)
{
    size_t count = 0;
    if (esp_video_get_capture_device_count(&count) != ESP_OK) return false;
    for (size_t i = 0; i < count; i++) {
        if (esp_video_get_capture_device_info(i, device) == ESP_OK &&
            device->source == ESP_VIDEO_DEVICE_SOURCE_USB_UVC) return true;
    }
    return false;
}

static bool configure_jpeg(int fd, struct v4l2_format *format)
{
    struct v4l2_frmsizeenum size = { .pixel_format = V4L2_PIX_FMT_JPEG };
    unsigned best = UINT32_MAX;
    for (size.index = 0; size.index < 64 && ioctl(fd, VIDIOC_ENUM_FRAMESIZES, &size) == 0; size.index++) {
        if (size.type != V4L2_FRMSIZE_TYPE_DISCRETE || !size.discrete.width || !size.discrete.height ||
            size.discrete.width > MAX_WIDTH || size.discrete.height > MAX_HEIGHT) continue;
        const unsigned score = abs((int)size.discrete.width - 320) + abs((int)size.discrete.height - 240);
        if (score >= best) continue;
        best = score;
        format->fmt.pix.width = size.discrete.width;
        format->fmt.pix.height = size.discrete.height;
        format->fmt.pix.pixelformat = V4L2_PIX_FMT_JPEG;
        format->fmt.pix.sizeimage = size.discrete.width * size.discrete.height * 2;
    }
    if (best != UINT32_MAX && ioctl(fd, VIDIOC_S_FMT, format) != 0) return false;
    if (ioctl(fd, VIDIOC_G_FMT, format) != 0) return false;
    return format->fmt.pix.pixelformat == V4L2_PIX_FMT_JPEG &&
           format->fmt.pix.width > 0 && format->fmt.pix.width <= MAX_WIDTH &&
           format->fmt.pix.height > 0 && format->fmt.pix.height <= MAX_HEIGHT;
}

static void prefer_low_frame_rate(int fd, const struct v4l2_format *format)
{
    struct v4l2_frmivalenum interval = {
        .pixel_format = format->fmt.pix.pixelformat, .width = format->fmt.pix.width, .height = format->fmt.pix.height,
    };
    struct v4l2_fract slowest = {0};
    for (interval.index = 0; interval.index < 64 && ioctl(fd, VIDIOC_ENUM_FRAMEINTERVALS, &interval) == 0; interval.index++) {
        if (interval.type != V4L2_FRMIVAL_TYPE_DISCRETE) {
            slowest = interval.stepwise.max;
            break;
        }
        struct v4l2_fract option = interval.discrete;
        if (option.denominator && (!slowest.denominator ||
            (uint64_t)option.numerator * slowest.denominator > (uint64_t)slowest.numerator * option.denominator)) {
            slowest = option;
        }
    }
    if (slowest.numerator && slowest.denominator) {
        struct v4l2_streamparm parameters = { .type = V4L2_BUF_TYPE_VIDEO_CAPTURE };
        parameters.parm.capture.timeperframe = slowest;
        ioctl(fd, VIDIOC_S_PARM, &parameters);
    }
}

static void capture_and_detect(int fd, bool return_jpeg, person_result_t *result)
{
    struct v4l2_format format = { .type = V4L2_BUF_TYPE_VIDEO_CAPTURE };
    result->status = PERSON_CAMERA_FORMAT;
    errno = 0;
    if (!configure_jpeg(fd, &format)) {
        result->error = errno ? errno : ESP_ERR_NOT_SUPPORTED;
        return;
    }
    result->width = format.fmt.pix.width;
    result->height = format.fmt.pix.height;
    prefer_low_frame_rate(fd, &format);

    struct v4l2_requestbuffers request = {
        .count = FRAME_BUFFERS, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP,
    };
    result->status = PERSON_CAMERA_STREAM;
    if (ioctl(fd, VIDIOC_REQBUFS, &request) != 0) goto fail;
    if (!request.count || request.count > FRAME_BUFFERS) {
        result->error = ESP_ERR_INVALID_SIZE;
        return;
    }
    size_t lengths[FRAME_BUFFERS];
    uint32_t offsets[FRAME_BUFFERS];
    for (uint32_t i = 0; i < request.count; i++) {
        struct v4l2_buffer buffer = {
            .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP, .index = i,
        };
        if (ioctl(fd, VIDIOC_QUERYBUF, &buffer) != 0 || ioctl(fd, VIDIOC_QBUF, &buffer) != 0) goto fail;
        lengths[i] = buffer.length;
        offsets[i] = buffer.m.offset;
    }

    int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    if (ioctl(fd, VIDIOC_STREAMON, &type) != 0) goto fail;

    // Keep draining and requeuing buffers while the camera's automatic exposure settles.
    const int64_t started = esp_timer_get_time();
    unsigned warmup_frames = 0;
    struct timeval timeout = { .tv_sec = 2 };
    result->status = PERSON_CAMERA_FRAME;
    if (ioctl(fd, VIDIOC_S_DQBUF_TIMEOUT, &timeout) != 0) goto stop;
    while (esp_timer_get_time() - started < CAMERA_CAPTURE_LIMIT_US) {
        struct v4l2_buffer frame = { .type = type, .memory = V4L2_MEMORY_MMAP };
        if (ioctl(fd, VIDIOC_DQBUF, &frame) != 0) goto stop;
        if (frame.index < request.count && frame.bytesused >= 2 && frame.bytesused <= lengths[frame.index] &&
            (frame.flags & V4L2_BUF_FLAG_DONE) && !(frame.flags & V4L2_BUF_FLAG_ERROR)) {
            uint8_t *data = mmap(NULL, lengths[frame.index], PROT_READ | PROT_WRITE, MAP_SHARED, fd, offsets[frame.index]);
            if (data == MAP_FAILED) goto stop;
            const bool jpeg = data[0] == 0xff && data[1] == 0xd8;
            const bool settled = jpeg && warmup_frames >= CAMERA_SETTLE_FRAMES &&
                                 esp_timer_get_time() - started >= CAMERA_SETTLE_US;
            if (jpeg) warmup_frames++;
            if (settled) {
                person_model_detect_jpeg(data, frame.bytesused, result);
                if (return_jpeg && result->status == PERSON_OK) {
                    if (frame.bytesused > PERSON_MAX_JPEG_BYTES) {
                        result->status = PERSON_JPEG_TOO_LARGE;
                        result->error = ESP_ERR_INVALID_SIZE;
                    } else {
                        result->jpeg = heap_caps_malloc(frame.bytesused, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
                        if (!result->jpeg) {
                            result->status = PERSON_MEMORY;
                            result->error = ESP_ERR_NO_MEM;
                        } else {
                            memcpy(result->jpeg, data, frame.bytesused);
                            result->jpeg_bytes = frame.bytesused;
                        }
                    }
                }
            }
            munmap(data, lengths[frame.index]);
            if (settled) break;
        }
        if (ioctl(fd, VIDIOC_QBUF, &frame) != 0) goto stop;
    }
    if (result->status == PERSON_CAMERA_FRAME) result->error = ESP_ERR_INVALID_RESPONSE;
    if (ioctl(fd, VIDIOC_STREAMOFF, &type) != 0 && result->status == PERSON_OK) {
        result->status = PERSON_CAMERA_CLOSE;
        result->error = errno;
    }
    return;

stop:
    result->error = errno;
    ioctl(fd, VIDIOC_STREAMOFF, &type);
    return;
fail:
    result->error = errno;
}

static void detect_once(bool return_jpeg, person_result_t *result)
{
    esp_video_capture_device_info_t device;
    if (!find_usb_camera(&device)) {
        result->status = PERSON_CAMERA_MISSING;
        result->error = ESP_ERR_NOT_FOUND;
        return;
    }
    char key[CLAW_HW_KEY_SIZE];
    const char *resources[] = { claw_hw_key_device(key, sizeof(key), "camera") };
    const claw_hw_claim_config_t config = {
        .owner = "pc/person_detection", .resources = resources, .resource_count = 1,
    };
    claw_hw_claim_id_t claim = CLAW_HW_CLAIM_INVALID;
    result->error = claw_hw_registry_claim(registry, &config, &claim);
    if (result->error != ESP_OK) {
        result->status = result->error == CLAW_HW_ERR_CONFLICT ? PERSON_BUSY : PERSON_CAMERA_OPEN;
        return;
    }

    const int fd = open(device.path, O_RDWR);
    if (fd < 0) {
        result->status = PERSON_CAMERA_OPEN;
        result->error = errno;
    } else {
        capture_and_detect(fd, return_jpeg, result);
        if (close(fd) != 0 && result->status == PERSON_OK) {
            result->status = PERSON_CAMERA_CLOSE;
            result->error = errno;
        }
    }
    const esp_err_t error = claw_hw_registry_release(registry, claim);
    if (error != ESP_OK && result->status == PERSON_OK) {
        result->status = PERSON_CAMERA_CLOSE;
        result->error = error;
    }
}

static void detection_task(void *arg)
{
    (void)arg;
    for (;;) {
        person_request_t request;
        if (xQueueReceive(requests, &request, portMAX_DELAY) != pdTRUE) continue;
        person_result_t result = { .id = request.id };
        detect_once(request.return_jpeg, &result);
        if (result.status != PERSON_OK) {
            free(result.jpeg);
            result.jpeg = NULL;
            result.jpeg_bytes = 0;
        }
        xQueueSend(results, &result, portMAX_DELAY);
    }
}

bool person_detection_start(claw_hw_registry_handle_t hw_registry)
{
    char key[CLAW_HW_KEY_SIZE];
    if (!claw_hw_key_device(key, sizeof(key), "camera")) return false;
    size_t count = 0;
    claw_hw_entry_t entry;
    esp_err_t error = claw_hw_registry_query(hw_registry, key, &entry, 1, &count);
    if (error == ESP_ERR_NOT_FOUND) {
        const claw_hw_resource_config_t camera = { .resource = key, .policy = CLAW_HW_EXCLUSIVE };
        error = claw_hw_registry_register(hw_registry, &camera, 1);
    }
    if (error != ESP_OK) return false;

    registry = hw_registry;
    requests = xQueueCreate(1, sizeof(person_request_t));
    if (!requests) return false;
    results = xQueueCreate(1, sizeof(person_result_t));
    if (results) {
        if (xTaskCreate(detection_task, "person_detection", 8192, NULL, 3, &worker) == pdPASS) return true;
        vQueueDelete(results);
        results = NULL;
    }
    vQueueDelete(requests);
    requests = NULL;
    return false;
}

bool person_detection_request(uint32_t id, bool return_jpeg)
{
    const person_request_t request = { .id = id, .return_jpeg = return_jpeg };
    if (!worker || running || xQueueSend(requests, &request, 0) != pdTRUE) return false;
    running = true;
    return true;
}

bool person_detection_available(void)
{
    return worker != NULL;
}

bool person_detection_poll(person_result_t *result)
{
    if (!results || xQueueReceive(results, result, 0) != pdTRUE) return false;
    running = false;
    return true;
}
