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


## [0.6.0] - 2026-12-23

### Added

- record narrow matched mute task (#43)
- portable project save and open (.aivee)
- add bundled AIVEE usage manual (#47)
- compose editable templates (#44)

### Changed

- accept canonical evidence newline
- lint benchmark documentation
- preserve composed audio mixes (#78)
- preserve resolved composition inputs (#77)
- clarify template history behavior
- compare complete nested instance render output
- write synthetic timeline before template export
- export render fixture before runtime state
- clarify agent access and provenance
- show code edits and rendered previews
- enforce Markdown lint checks
- foreground free AI editing value
- clarify external service costs
- clarify AI-first editing workflow
- record native macOS verification (#54)

### Fixed

- isolate history for template instances
- reject unresolved native composition sources
- upgrade HyperFrames and preserve renders
- update guide version in wrapped sentence
- align guide version and block npm credentials

## [0.5.0] - 2026-12-22

### Added

- add executable project templates

## [0.4.0] - 2026-12-22

### Added

- add AIVEE command and tracks icon (#37)
- add masked blur and pixelation effects (#35)

### Changed

- fix masked rendering and show the AIVEE mark (#38)

## [0.3.0] - 2026-11-27

### Added

- add SFX cue mixing (#33)
- trim audio-only sources with join fades (#30)
- add region flicker and safe-zone checks (#28)
- add keyword emphasis and keep hyphens intact (#26)

## [0.2.0] - 2026-11-14

### Added

- return Studio data namespace from projects (#23)
- add workspace setup commands

## [0.1.1] - 2026-11-11

### Changed

- bump build-flow-action to v1.0.3 (#19)
- run development on Bun and Biome (#18)
- pad sidechain inputs so ducked music is not truncated (#17)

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

