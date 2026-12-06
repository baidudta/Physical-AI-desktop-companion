idf_component_register(
    SRCS "person_camera.c" "person_model.cpp"
    INCLUDE_DIRS "."
    REQUIRES claw_hw_registry
    PRIV_REQUIRES esp_video esp_timer freertos heap
)
