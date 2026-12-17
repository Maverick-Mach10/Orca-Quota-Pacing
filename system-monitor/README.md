# System Monitor

## Requirements

- **Windows only.** The worker uses Windows PowerShell and Windows APIs. macOS and Linux are not supported.
- **NVIDIA GPU data** needs an NVIDIA card and driver that provide `nvidia-smi.exe`. Without one, GPU values show N/A.
- **CPU load** works out of the box on any Windows PC.
- **CPU temperature** is optional and uses the first source that answers:
  1. **Core Temp** running in the same Windows session (best accuracy; also gives CPU power).
  2. **HWiNFO** with *Shared Memory Support* enabled in its settings and *Sensor Status* open.
  3. **Windows ACPI thermal zone** as a built-in estimate. It needs no extra software but can differ from the real CPU package temperature.

  So Core Temp is recommended, not required. If none of the three answers, temperature shows N/A and everything else keeps working.

Windows sidebar and status bar for Orca 1.4.248 or later. Open the activity icon in the right sidebar. The bar summarizes the first NVIDIA GPU and the tooltip lists all cards. Each sample starts two seconds after the previous update. Disable the plugin to stop monitoring.

The trusted Node worker reads CPU time deltas across logical processors and directly executes nvidia-smi.exe from System32, NVIDIA Corporation\NVSMI under Program Files, or absolute drive paths on PATH, in that order. GPU values come from the driver in MiB. Missing readings show N/A. No storage, network or package install is needed.

Run orca plugin test . and orca plugin check . in this folder. Use orca plugin dev load . and review Orca's approval prompt. Development edits can run automatically after approval.


LP numbers are zero-based logical processors. The up arrow shows the busiest logical processor's load. VRAM numbers on the bar are MiB. The tooltip lists loads in LP order when space permits.

Every 5 seconds the worker uses hidden Windows PowerShell to read the hottest valid core from [Core Temp shared memory](https://www.alcpu.com/CoreTemp/developers.html) (CoreTempMappingObjectEx v2). Keep Core Temp running in the same Windows session. No remote monitoring or server is needed. If unavailable, the worker reads HWiNFO shared memory (SM2) for CPU package or die temperature. Enable Shared Memory Support in HWiNFO settings and keep Sensor Status open. If sharing is unavailable or no supported CPU reading is valid, the worker queries the first ACPI thermal zone via CIM. This estimate may differ from CPU package temperature. Each probe times out after 2.5 seconds. If all three fail, the row shows N/A. CPU and GPU sampling runs independently.


CPU package power uses Core Temp v2 power readings summed across sockets every five seconds. Missing or nonpositive CPU readings fall back to the first valid HWiNFO CPU Package Power reading in watts. ACPI supplies temperature only. Each NVIDIA card reports power.draw in watts alongside its other metrics. The sidebar and tooltip show N/A for missing power. The status bar shows rounded watts when space permits and omits unavailable readings. These sensor values exclude other components and power supply losses.
