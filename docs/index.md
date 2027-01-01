---
navTitle: Start here
order: 0
---
# AIVEE documentation

AIVEE is a local-first video editing engine for code-driven workflows. Agents
and applications use its CLI or JavaScript API to inspect and edit a validated
timeline, preview changes, and render video with the native engine.

## Get started

- [Getting started: install and create a project](getting-started.md)
- [Create and edit a project](usage.md#editing-workflow)
- [Preview and render a timeline](usage.md#editing-workflow)
- [Explore native scenes and animation](usage.md#native-threejs-scenes)
- [Use the command-line and JavaScript interfaces](architecture.md)
- Print the bundled agent manual offline with `aivee guide`.

## Guides

- [Video editing usage](usage.md)
- [Frame proof and render QA](frame-proof.md)
- [Aspect-ratio presets](aspect-ratio-presets.md)
- [Architecture and supported boundaries](architecture.md)
- [Release and contribution workflow](releasing.md)

## Supported boundaries

AIVEE renders project-local Three.js scenes in a compatible Chromium WebGL2
runtime. It offers deterministic, constrained motion planning for declared
rigs; it does not provide general physics, arbitrary skeletal retargeting, or
automatic speech recognition. External services and model fees are not
required by the engine itself.
