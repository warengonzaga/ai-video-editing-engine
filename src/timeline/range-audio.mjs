import { timelineForRender } from './track-state.mjs';

const MAX_SKIPPED_RULES = 32;

/** Prepare a cloned range timeline and explain any audio rules that cannot run in it. */
export function prepareRangeAudioTimeline(sourceTimeline, rangeTimeline, startSeconds, endSeconds) {
  const next = structuredClone(rangeTimeline);
  const renderable = timelineForRender(next);
  const activeTrackIds = new Set(
    renderable.tracks.filter((track) => track.kind === 'audio' && track.clips.length > 0).map((track) => track.id),
  );
  const skippedRules = [];
  const sourceMix = sourceTimeline.audioMix;
  const mix = next.audioMix;

  if (mix && sourceMix) {
    for (const type of ['ducking', 'sidechain']) {
      const kept = [];
      for (const [index, rule] of (sourceMix[type] ?? []).entries()) {
        const inactive = [];
        for (const role of ['source', 'target']) {
          const trackId = rule[`${role}TrackId`];
          if (activeTrackIds.has(trackId)) continue;
          const track = next.tracks.find((candidate) => candidate.id === trackId);
          let reason = 'no-enabled-clips-in-range';
          if (track?.muted === true) reason = 'track-muted';
          else if (
            next.tracks.some((candidate) => candidate.kind === 'audio' && candidate.solo === true) &&
            track?.solo !== true
          ) {
            reason = 'track-excluded-by-solo';
          }
          inactive.push({ role, trackId, reason });
        }
        if (inactive.length === 0) kept.push(rule);
        else
          skippedRules.push({
            type,
            index: index + 1,
            sourceTrackId: rule.sourceTrackId,
            targetTrackId: rule.targetTrackId,
            inactive,
          });
      }
      if (sourceMix[type] !== undefined) mix[type] = kept;
    }
  }

  const hasActiveAudio = activeTrackIds.size > 0;
  const hasMastering = sourceTimeline.audioMastering !== undefined;
  const masteringSkipped = hasMastering && !hasActiveAudio;
  if (masteringSkipped) delete next.audioMastering;

  const activeSidechain = (next.audioMix?.sidechain?.length ?? 0) > 0;
  const limitations = [];
  if (skippedRules.length > 0) limitations.push('inactive-audio-mix-rules-omitted');
  if (masteringSkipped) limitations.push('mastering-skipped-no-active-audio');
  else if (hasMastering) limitations.push('mastering-reanalyzed-on-range');
  if (activeSidechain) limitations.push('sidechain-compressor-context-is-range-local');

  return {
    timeline: next,
    diagnostics: {
      startSeconds,
      endSeconds,
      status: limitations.length > 0 ? 'approximate' : 'exact',
      silentAudioWindow: !hasActiveAudio,
      skippedRules: skippedRules.slice(0, MAX_SKIPPED_RULES),
      skippedRuleCount: skippedRules.length,
      skippedRulesTruncated: skippedRules.length > MAX_SKIPPED_RULES,
      limitations,
    },
  };
}
