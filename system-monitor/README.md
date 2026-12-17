# System Monitor

Windows sidebar and status bar for Orca 1.4.248 or later. Open the activity icon in the right sidebar. The bar summarizes the first NVIDIA GPU, and the tooltip lists all cards. Each sample starts two seconds after the previous update. Disable the plugin to stop monitoring.

## Requirements

- **Windows only.** macOS and Linux are not supported.
- **NVIDIA GPU data** needs an NVIDIA card and a driver that provides `nvidia-smi.exe`. Without one, GPU values show N/A.
- **CPU load** works out of the box on any Windows PC.
- **CPU temperature** is optional. The plugin uses the first of these sources that answers:
  1. **Core Temp**, running in the same Windows session (best accuracy; also gives CPU power).
  2. **HWiNFO**, with Shared Memory Support enabled in its settings and Sensor Status open.
  3. **Windows ACPI thermal zone**, as a built-in estimate. It needs no extra software but may differ from the CPU package temperature.

  Core Temp is recommended, not required. If none of the three answers, the temperature shows N/A and everything else keeps working.

## Installation

1. Download or clone this repository.
2. In Orca, load the plugin from the repository root: `orca plugin dev load system-monitor`.
3. Review Orca's approval prompt and approve it. The plugin runs its own worker process, so Orca asks first.
4. Open the activity icon in the right sidebar.

## Reading the display

LP numbers are zero-based logical processors. The up arrow shows the busiest logical processor's load. VRAM numbers on the bar are in MiB. The tooltip lists loads in LP order when space permits. Missing readings show N/A.

## How it works

The trusted Node worker reads CPU time deltas across logical processors. It runs `nvidia-smi.exe` directly, searching System32, then the NVIDIA Corporation\NVSMI folder under Program Files, then absolute drive paths on PATH, in that order. GPU values come from the driver in MiB. No storage, network or package install is needed.

### Temperature

Every 5 seconds, the worker uses hidden Windows PowerShell to read the hottest valid core from [Core Temp shared memory](https://www.alcpu.com/CoreTemp/developers.html) (CoreTempMappingObjectEx v2). Keep Core Temp running in the same Windows session. No remote monitoring or server is needed.

If Core Temp is unavailable, the worker reads HWiNFO shared memory (SM2) for the CPU package or die temperature. Enable Shared Memory Support in the HWiNFO settings and keep Sensor Status open.

If sharing is unavailable or no supported CPU reading is valid, the worker queries the first ACPI thermal zone through CIM. This estimate may differ from the CPU package temperature.

Each probe times out after 2.5 seconds. If all three fail, the row shows N/A. CPU and GPU sampling run independently.

### Power

CPU package power uses Core Temp v2 power readings, summed across sockets every 5 seconds. Missing or nonpositive CPU readings fall back to the first valid HWiNFO CPU Package Power reading, in watts. ACPI supplies temperature only.

Each NVIDIA card reports `power.draw` in watts alongside its other metrics. The sidebar and tooltip show N/A for missing power. The status bar shows rounded watts when space permits and omits unavailable readings. These sensor values exclude other components and power supply losses.

## Development

Run `orca plugin test .` and `orca plugin check .` in this folder. Development edits can run automatically after approval.
