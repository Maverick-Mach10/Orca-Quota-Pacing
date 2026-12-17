# System Monitor

A Windows sidebar panel and status bar for Orca 1.4.248 or later. It shows live CPU and NVIDIA GPU utilization, temperature, power and video memory. Open the activity icon in the right sidebar to see it. Disable the plugin to stop monitoring.

## Requirements

- **Windows only.** The worker uses Windows PowerShell and Windows APIs. macOS and Linux are not supported.
- **NVIDIA GPU data** needs an NVIDIA card and a driver that provides `nvidia-smi.exe`. Without one, GPU values show N/A.
- **CPU load** works out of the box on any Windows PC.
- **CPU temperature** is optional. The worker uses the first of these sources that answers:
  1. **Core Temp**, running in the same Windows session. This gives the best accuracy and also reports CPU power.
  2. **HWiNFO**, with *Shared Memory Support* enabled in its settings and *Sensor Status* open.
  3. **The Windows ACPI thermal zone**, as a built-in estimate. It needs no extra software, but it can differ from the real CPU package temperature.

  Core Temp is recommended but not required. If none of the three answers, the temperature shows N/A and everything else keeps working.

## What you see

- The status bar summarizes the first NVIDIA GPU. The tooltip lists all cards.
- Each sample starts two seconds after the previous update.
- LP numbers are zero-based logical processors. The up arrow shows the load of the busiest logical processor. The tooltip lists loads in LP order when space permits.
- VRAM numbers on the bar are in MiB.
- Missing readings show N/A. The status bar shows rounded watts when space permits and omits unavailable readings.

## How it works

The trusted Node worker reads CPU time deltas across logical processors. It runs `nvidia-smi.exe` directly, looking in this order: System32, the `NVIDIA Corporation\NVSMI` folder under Program Files, then absolute drive paths on `PATH`. GPU values come from the driver. No storage, network access or package installation is needed.

**Temperature.** Every 5 seconds, the worker uses hidden Windows PowerShell to read the hottest valid core from [Core Temp shared memory](https://www.alcpu.com/CoreTemp/developers.html) (CoreTempMappingObjectEx v2). If that is unavailable, it reads HWiNFO shared memory (SM2) for the CPU package or die temperature. If sharing is unavailable or no supported CPU reading is valid, it queries the first ACPI thermal zone through CIM. Each probe times out after 2.5 seconds. CPU and GPU sampling run independently.

**Power.** CPU package power uses Core Temp v2 power readings, summed across sockets every 5 seconds. If a CPU reading is missing or not positive, the worker falls back to the first valid HWiNFO CPU Package Power reading, in watts. ACPI supplies temperature only. Each NVIDIA card reports `power.draw` in watts alongside its other metrics. The sidebar and tooltip show N/A for missing power. These readings exclude other components and power supply losses.

## Development

Run `orca plugin test .` and `orca plugin check .` in this folder. Use `orca plugin dev load .` and review Orca's approval prompt. After approval, development edits can run automatically.
