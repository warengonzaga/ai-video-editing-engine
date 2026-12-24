# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Add bounded timeline summary, clip detail, and frame-window inspection with revision-bound pagination (#67).
- Measure loudness, true peak, and loudness range on encoded audio and check optional delivery targets (#68).
- Apply per-clip SDR color grades and reusable presets with portable `.cube` LUTs (#58).
- Propose canvas grid placement and check explicit alignment, spacing, and snap constraints (#84).
- Render approved project-local Three.js scenes in the audiovisual timeline (#74).
- Register self-contained GLB assets, inspect their metadata, and seek embedded model animation at scene source time (#75).
- Preview, edit, and inspect declared camera, light, and object keyframes for individual scene occurrences (#76).

### Fixed

- Include changed timeline settings in edit previews and support exporting an applicable review plan (#59).
- Preserve timed caption layout and word highlighting in range renders (#64).
- Skip inactive audio mix rules in range renders and report range-specific limitations (#65).
- Reuse an intact completed capture after an interruption during final encoding, including when clip playback needs preprocessing (#66).


## [0.2.0] - 2026-11-14

### Added

- Create a namespaced data directory for Studio-owned workflows inside Engine projects (#23).


## [0.1.0] - 2026-11-09

### Added

- add speech bubble caption preset (#10)
- prepare AIVEE CLI and dual-registry releases (#7)
- build generic video editing engine capabilities (#1)
- add the AI video editing engine and project handoff

### Changed

- use build flow action v1.0.2
- fix artifacts and caption preset (#14)
- publish build flow artifacts on all triggers (#13)
- use npm trusted publishing (#12)
- fix Build Flow permissions and setup
- clarify npm token setup (#9)
- use NPM_TOKEN for initial publish (#8)
- optimize README with banner and support status (#3)

### Removed

- move character tools to Studio

