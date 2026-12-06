-- Runs once for boot_completed on the ESP, whether or not the PC bridge is running.
local storage = require("storage")
local root = storage.get_root_dir()
local file = storage.join_path(root, "bootfx/finish.wav")
local output, player
local completed = 0
local ok, err = pcall(function()
    local audio = require("audio")
    output = assert(audio.open_output())
    assert(output:set_volume(55))
    player = assert(audio.player({ output = output }))
    for pass = 1, 10 do
        assert(player:play(file, { wait = true }))
        local state = assert(player:poll())
        assert(state.state ~= "error", "WAV playback failed")
        completed = pass
        print(string.format("[boot-audio] %d/10", pass))
    end
end)
if player then pcall(function() player:close() end) end
if output then pcall(function() output:close() end) end
-- One small receipt per boot so the result can be checked without a PC audio device.
local receipt = ok and "ok 10/10" or ("failed " .. completed .. "/10: " .. tostring(err):sub(1, 190))
pcall(storage.write_file, storage.join_path(root, "bootfx/result.txt"), receipt)
if not ok then error("board speaker: " .. tostring(err)) end
