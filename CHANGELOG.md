# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]


## [0.8.2] - 2027-01-01

### Changed

- add minimal AIVEE landing

### Fixed

- align manual with v0.8.1

## [0.8.1] - 2027-01-01

### Changed

- scope Pages permissions at workflow level
- use Build Flow v1.1.0 tag
- add MDD Light documentation site

### Fixed

- restore reusable workflow permissions

## [0.8.0] - 2027-01-01

### Added

- add semantic scene cue anchors
- add deterministic procedural effects (#123)
- add deterministic temporal sampling (#122)
- add opt-in depth-aware post effects
- verify decoded scene subject renders (#120)
- compile deterministic rig motion plans
- add reusable articulated rig contracts
- add camera paths and motion proof (#117)
- add scene contact proof diagnostics
- add constrained articulated reach planning
- add process-local warm frame preview sessions
- add incremental PNG rendering and recovery
- capture reproducible local frame proof (#98)
- inspect visual layout and motion at project frames (#97)

### Changed

- verify spoken semantic cue timing (#125)
- summarize qualified preview and QA tools
- clarify incremental capture support

## [0.7.0] - 2026-12-24

### Added

- add declared scene keyframes (#91)
- support portable GLB model animations (#90)
- add deterministic Three.js scenes (#89)
- add agent-native color grading (#85)
- add bounded inspection queries (#67) (#88)
- add delivered audio quality QA (#68)
- add canvas layout grid helpers and QA

### Changed

- make the README opening clearer (#96)
- scope grid checks to the project canvas (#94)
- distinguish the historical Linux baseline
- preserve clipped pop overshoot (#93)
- clarify scene queries and render limits
- describe the timeline and native 3D release
- stabilize checkpoint fingerprints

### Fixed

- filter inactive audio rules in range renders (#83)
- preserve timed captions in range renders (#82)
- complete timeline edit previews (#80)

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

