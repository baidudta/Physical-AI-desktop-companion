#include "pc_camera_probe.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

#include "esp_video_device.h"
#include "esp_video_ioctl.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

#define FRAME_BUFFERS 3

static claw_hw_registry_handle_t hw_registry;
static QueueHandle_t results;
static TaskHandle_t worker;
static bool running;

static esp_err_t register_camera(claw_hw_registry_handle_t registry)
{
    char key[CLAW_HW_KEY_SIZE];
    if (!claw_hw_key_device(key, sizeof(key), "camera")) return ESP_ERR_INVALID_ARG;
    size_t count = 0;
    claw_hw_entry_t entry;
    esp_err_t error = claw_hw_registry_query(registry, key, &entry, 1, &count);
    if (error == ESP_ERR_NOT_FOUND) {
        const claw_hw_resource_config_t config = { .resource = key, .policy = CLAW_HW_EXCLUSIVE };
        return claw_hw_registry_register(registry, &config, 1);
    }
    return error;
}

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

static void prefer_jpeg(int fd, struct v4l2_format *format)
{
    struct v4l2_frmsizeenum size = { .pixel_format = V4L2_PIX_FMT_JPEG };
    unsigned best = UINT32_MAX;
    for (size.index = 0; size.index < 64 && ioctl(fd, VIDIOC_ENUM_FRAMESIZES, &size) == 0; size.index++) {
        if (size.type != V4L2_FRMSIZE_TYPE_DISCRETE || size.discrete.width > 1280 || size.discrete.height > 720) continue;
        const unsigned score = abs((int)size.discrete.width - 320) + abs((int)size.discrete.height - 240);
        if (score >= best) continue;
        best = score;
        format->fmt.pix.width = size.discrete.width;
        format->fmt.pix.height = size.discrete.height;
        format->fmt.pix.pixelformat = V4L2_PIX_FMT_JPEG;
        format->fmt.pix.sizeimage = size.discrete.width * size.discrete.height * 2;
    }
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
            (uint64_t)option.numerator * slowest.denominator > (uint64_t)slowest.numerator * option.denominator)) slowest = option;
    }
    if (slowest.numerator && slowest.denominator) {
        struct v4l2_streamparm parameters = { .type = V4L2_BUF_TYPE_VIDEO_CAPTURE };
        parameters.parm.capture.timeperframe = slowest;
        ioctl(fd, VIDIOC_S_PARM, &parameters);
    }
}

static void acquire_frame(int fd, pc_camera_result_t *result)
{
    struct v4l2_format format = { .type = V4L2_BUF_TYPE_VIDEO_CAPTURE };
    result->status = CAMERA_PROBE_FORMAT_FAILED;
    if (ioctl(fd, VIDIOC_G_FMT, &format) != 0) goto fail;
    prefer_jpeg(fd, &format);
    if (ioctl(fd, VIDIOC_S_FMT, &format) != 0) goto fail;
    prefer_low_frame_rate(fd, &format);

    struct v4l2_requestbuffers request = {
        .count = FRAME_BUFFERS, .type = V4L2_BUF_TYPE_VIDEO_CAPTURE, .memory = V4L2_MEMORY_MMAP,
    };
    result->status = CAMERA_PROBE_BUFFER_FAILED;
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
    result->status = CAMERA_PROBE_STREAM_FAILED;
    if (ioctl(fd, VIDIOC_STREAMON, &type) != 0) goto fail;

    struct timeval timeout = { .tv_sec = 2 };
    result->status = CAMERA_PROBE_CAPTURE_FAILED;
    if (ioctl(fd, VIDIOC_S_DQBUF_TIMEOUT, &timeout) != 0) goto stop;
    for (int attempt = 0; attempt < 3; attempt++) {
        struct v4l2_buffer frame = { .type = type, .memory = V4L2_MEMORY_MMAP };
        if (ioctl(fd, VIDIOC_DQBUF, &frame) != 0) goto stop;
        if (frame.bytesused && frame.index < request.count && frame.bytesused <= lengths[frame.index] &&
            (frame.flags & V4L2_BUF_FLAG_DONE) && !(frame.flags & V4L2_BUF_FLAG_ERROR)) {
            bool valid = true;
            if (format.fmt.pix.pixelformat == V4L2_PIX_FMT_JPEG) {
                uint8_t *data = mmap(NULL, lengths[frame.index], PROT_READ | PROT_WRITE, MAP_SHARED, fd, offsets[frame.index]);
                if (data == MAP_FAILED) goto stop;
                valid = frame.bytesused >= 2 && data[0] == 0xff && data[1] == 0xd8;
                munmap(data, lengths[frame.index]);
            }
            if (valid && format.fmt.pix.width && format.fmt.pix.height &&
                format.fmt.pix.width <= UINT16_MAX && format.fmt.pix.height <= UINT16_MAX) {
                result->width = format.fmt.pix.width;
                result->height = format.fmt.pix.height;
                result->format = format.fmt.pix.pixelformat;
                result->bytes = frame.bytesused;
                result->status = CAMERA_PROBE_OK;
                break;
            }
        }
        if (ioctl(fd, VIDIOC_QBUF, &frame) != 0) goto stop;
    }
    result->error = result->status == CAMERA_PROBE_OK ? ESP_OK : ESP_ERR_INVALID_RESPONSE;
    if (ioctl(fd, VIDIOC_STREAMOFF, &type) != 0 && result->status == CAMERA_PROBE_OK) {
        result->status = CAMERA_PROBE_CLOSE_FAILED;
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

static void capture_one(pc_camera_result_t *result)
{
    esp_video_capture_device_info_t device;
    if (!find_usb_camera(&device)) {
        result->status = CAMERA_PROBE_NOT_FOUND;
        result->error = ESP_ERR_NOT_FOUND;
        return;
    }
    char key[CLAW_HW_KEY_SIZE];
    const char *resources[] = { claw_hw_key_device(key, sizeof(key), "camera") };
    const claw_hw_claim_config_t config = {
        .owner = "pc_camera_probe", .resources = resources, .resource_count = 1,
    };
    claw_hw_claim_id_t claim = CLAW_HW_CLAIM_INVALID;
    result->error = claw_hw_registry_claim(hw_registry, &config, &claim);
    if (result->error != ESP_OK) {
        result->status = result->error == CLAW_HW_ERR_CONFLICT ? CAMERA_PROBE_BUSY : CAMERA_PROBE_OPEN_FAILED;
        return;
    }

    const int fd = open(device.path, O_RDWR);
    if (fd < 0) {
        result->status = CAMERA_PROBE_OPEN_FAILED;
        result->error = errno;
        claw_hw_registry_release(hw_registry, claim);
        return;
    }
    acquire_frame(fd, result);
    if (close(fd) != 0 && result->status == CAMERA_PROBE_OK) {
        result->status = CAMERA_PROBE_CLOSE_FAILED;
        result->error = errno;
    }
    claw_hw_registry_release(hw_registry, claim);
}

static void camera_worker(void *arg)
{
    (void)arg;
    for (;;) {
        pc_camera_result_t result = {0};
        xTaskNotifyWait(0, 0, &result.id, portMAX_DELAY);
        capture_one(&result);
        xQueueSend(results, &result, portMAX_DELAY);
    }
}

bool pc_camera_probe_start(claw_hw_registry_handle_t registry)
{
    if (register_camera(registry) != ESP_OK) return false;
    hw_registry = registry;
    results = xQueueCreate(1, sizeof(pc_camera_result_t));
    if (results == NULL) return false;
    if (xTaskCreate(camera_worker, "pc_camera_probe", 4608, NULL, 4, &worker) == pdPASS) return true;
    vQueueDelete(results);
    results = NULL;
    return false;
}

bool pc_camera_probe_request(uint32_t id)
{
    if (worker == NULL || running || xTaskNotify(worker, id, eSetValueWithoutOverwrite) != pdPASS) return false;
    running = true;
    return true;
}

bool pc_camera_probe_poll(pc_camera_result_t *result)
{
    if (results == NULL || xQueueReceive(results, result, 0) != pdTRUE) return false;
    running = false;
    return true;
}
